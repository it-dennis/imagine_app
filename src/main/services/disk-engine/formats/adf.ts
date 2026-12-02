import type { DiskFile } from '../../../../shared/types'
import type { DiskFormatPlugin, DiskInfo, FileRef, FormatOpts, SourceFile, WriteTarget } from '../types'

// Amiga OFS/FFS floppy filesystem (880K). Block layout follows the AmigaDOS documentation (see the offsets below),
// including sub-directories, case-preserving names, the parent pointer and a bootable boot block.
// Verified against the byte offsets of the specification in tests/disk-engine/adf.test.ts and cross-checked in both
// directions with amitools (DOS\0 to DOS\3); not yet tried on a real Amiga or in an emulator.
// Directory-cache and long-name disks (DOS\4 and up) are not written to.

const BLOCK_SIZE = 512
const LONGS = BLOCK_SIZE / 4
const TOTAL_BLOCKS = 1760

const T_HEADER = 2
const T_DATA = 8
const T_LIST = 16
const ST_ROOT = 1
const ST_USERDIR = 2
const ST_FILE = -3

// Byte offsets inside a block (BSIZE = 512).
const OFF_HIGH_SEQ = 8
const OFF_DATA_SIZE = 12
const OFF_FIRST_DATA = 16
const OFF_CHECKSUM_LONG = 5
const OFF_TABLE = 24
const OFF_BM_FLAG = 312
const OFF_BM_PAGES = 316
const OFF_ACCESS = 320
const OFF_BYTE_SIZE = 324
const OFF_DAYS = 420 // days, mins, ticks of the last change (files, directories, root)
const OFF_NAME = 432 // length byte followed by up to 30 characters
const OFF_VOL_DAYS = 472 // root: last change of the volume
const OFF_CREATE_DAYS = 484 // root: creation date
const OFF_HASH_CHAIN = 496
const OFF_PARENT = 500
const OFF_EXTENSION = 504
const OFF_SEC_TYPE = 508

const MAX_NAME = 30

interface AdfContext {
  totalBlocks: number
  rootBlock: number
  bitmapBlock: number
  ffs: boolean
}

const blockOffset = (n: number): number => n * BLOCK_SIZE

function readContext(buf: Buffer): AdfContext {
  if (buf.length % BLOCK_SIZE !== 0 || buf.length < 4 * BLOCK_SIZE || buf.toString('latin1', 0, 3) !== 'DOS') {
    throw new Error('Not an AmigaDOS (OFS/FFS) disk image.')
  }
  const totalBlocks = buf.length / BLOCK_SIZE
  const rootBlock = Math.floor(totalBlocks / 2)
  const ffs = (buf[3] & 1) !== 0
  const bitmapBlock = buf.readUInt32BE(blockOffset(rootBlock) + OFF_BM_PAGES)
  return { totalBlocks, rootBlock, bitmapBlock, ffs }
}

/** Writing without updating the directory cache (or long-name blocks) would leave the disk inconsistent. */
function assertWritable(buf: Buffer): void {
  if ((buf[3] & 7) >= 4) {
    throw new Error('This disk uses a directory cache or long file names (DOS\\4 or higher). Imagine can only read it.')
  }
}

function checksum(buf: Buffer, block: number, skipLongIndex: number): number {
  const base = blockOffset(block)
  let sum = 0
  for (let i = 0; i < LONGS; i++) {
    if (i === skipLongIndex) continue
    sum = (sum + buf.readInt32BE(base + i * 4)) | 0
  }
  return -sum | 0
}

function writeChecksum(buf: Buffer, block: number, skipLongIndex: number = OFF_CHECKSUM_LONG): void {
  buf.writeInt32BE(checksum(buf, block, skipLongIndex), blockOffset(block) + skipLongIndex * 4)
}

/** DOS\2 and up compare names "internationally": accented Latin-1 letters have an upper case too. */
const isIntl = (buf: Buffer): boolean => (buf[3] & 7) >= 2

/**
 * AmigaDOS upper case, one byte per character. Not String#toUpperCase: that turns "ß" into "SS" and also changes
 * umlauts on non-international disks, where only a-z have an upper case.
 */
function amigaUpper(name: string, intl: boolean): string {
  return Array.from(name, (ch) => {
    const c = ch.charCodeAt(0)
    const lower = (c >= 0x61 && c <= 0x7a) || (intl && c >= 0xe0 && c <= 0xfe && c !== 0xf7)
    return lower ? String.fromCharCode(c - 0x20) : ch
  }).join('')
}

/** Name hash of the hash table: length, then *13 + uppercase character, masked to 11 bits, modulo 72. */
export function hashOf(name: string, intl = false): number {
  const upper = amigaUpper(name, intl)
  let hash = upper.length
  for (let i = 0; i < upper.length; i++) hash = (hash * 13 + upper.charCodeAt(i)) & 0x7ff
  return hash % 72
}

const sameName = (a: string, b: string, intl: boolean): boolean => amigaUpper(a, intl) === amigaUpper(b, intl)

/** Days, minutes and ticks (1/50 s) since 1978-01-01, in local time. */
function amigaDate(now: Date = new Date()): [number, number, number] {
  const local = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds())
  const sinceEpoch = local - Date.UTC(1978, 0, 1)
  const days = Math.floor(sinceEpoch / 86_400_000)
  const minutes = now.getHours() * 60 + now.getMinutes()
  return [days, minutes, now.getSeconds() * 50]
}

function stampDate(buf: Buffer, block: number, offset: number): void {
  const [days, mins, ticks] = amigaDate()
  const base = blockOffset(block) + offset
  buf.writeInt32BE(days, base)
  buf.writeInt32BE(mins, base + 4)
  buf.writeInt32BE(ticks, base + 8)
}

function bitIndex(block: number): { longIndex: number; bit: number } {
  const rel = block - 2
  return { longIndex: Math.floor(rel / 32), bit: rel % 32 }
}

function isBlockFree(buf: Buffer, bitmapBlock: number, block: number): boolean {
  const { longIndex, bit } = bitIndex(block)
  const word = buf.readUInt32BE(blockOffset(bitmapBlock) + 4 + longIndex * 4)
  return ((word >>> bit) & 1) === 1
}

function setBlockUsed(buf: Buffer, bitmapBlock: number, block: number, used: boolean): void {
  const { longIndex, bit } = bitIndex(block)
  const off = blockOffset(bitmapBlock) + 4 + longIndex * 4
  let word = buf.readUInt32BE(off)
  word = used ? word & ~(1 << bit) : word | (1 << bit)
  buf.writeUInt32BE(word >>> 0, off)
}

/** Takes `count` free blocks, starting next to the root block like AmigaDOS does, and marks them used. */
function allocateBlocks(buf: Buffer, ctx: AdfContext, count: number): number[] {
  const result: number[] = []
  const take = (b: number): void => {
    if (b < 2 || b >= ctx.totalBlocks || b === ctx.rootBlock || b === ctx.bitmapBlock) return
    if (result.length < count && isBlockFree(buf, ctx.bitmapBlock, b)) {
      setBlockUsed(buf, ctx.bitmapBlock, b, true)
      result.push(b)
    }
  }
  for (let d = 1; result.length < count && d < ctx.totalBlocks; d++) {
    take(ctx.rootBlock + d)
    take(ctx.rootBlock - d)
  }
  if (result.length < count) throw new Error('Disk is full.')
  result.sort((a, b) => a - b)
  return result
}

function validateName(name: string): void {
  if (name.length === 0 || name.length > MAX_NAME) throw new Error(`Amiga names need 1 to ${MAX_NAME} characters ("${name}").`)
  if (/[/:\x00-\x1f\x7f]/.test(name) || /[^\x00-\xff]/.test(name)) throw new Error(`"${name}" contains characters AmigaDOS does not allow.`)
}

function writeName(buf: Buffer, block: number, name: string): void {
  const base = blockOffset(block) + OFF_NAME
  buf.fill(0, base, base + 32)
  buf[base] = name.length
  buf.write(name, base + 1, 'latin1')
}

const readName = (buf: Buffer, block: number): string => {
  const base = blockOffset(block) + OFF_NAME
  return buf.toString('latin1', base + 1, base + 1 + Math.min(buf[base], MAX_NAME))
}

interface AdfEntry {
  block: number
  name: string
  isDir: boolean
  size: number
}

function readDirectoryEntries(buf: Buffer, dirBlock: number): AdfEntry[] {
  const entries: AdfEntry[] = []
  const htBase = blockOffset(dirBlock) + OFF_TABLE
  for (let b = 0; b < 72; b++) {
    let block = buf.readUInt32BE(htBase + b * 4)
    let guard = 0
    while (block !== 0 && guard++ < 10_000) {
      const base = blockOffset(block)
      entries.push({
        block,
        name: readName(buf, block),
        isDir: buf.readInt32BE(base + OFF_SEC_TYPE) === ST_USERDIR,
        size: buf.readUInt32BE(base + OFF_BYTE_SIZE),
      })
      block = buf.readUInt32BE(base + OFF_HASH_CHAIN)
    }
  }
  return entries
}

const findEntry = (buf: Buffer, dirBlock: number, name: string): AdfEntry | undefined =>
  readDirectoryEntries(buf, dirBlock).find((e) => sameName(e.name, name, isIntl(buf)))

/** Inserts the entry at the head of its hash chain (the parent pointer must already be set). */
function addEntryToDirectory(buf: Buffer, dirBlock: number, entryBlock: number, name: string): void {
  const htOffset = blockOffset(dirBlock) + OFF_TABLE + hashOf(name, isIntl(buf)) * 4
  buf.writeUInt32BE(buf.readUInt32BE(htOffset), blockOffset(entryBlock) + OFF_HASH_CHAIN)
  buf.writeUInt32BE(entryBlock, htOffset)
  stampDate(buf, dirBlock, dirBlock === readRoot(buf) ? OFF_VOL_DAYS : OFF_DAYS)
  writeChecksum(buf, dirBlock)
}

const readRoot = (buf: Buffer): number => Math.floor(buf.length / BLOCK_SIZE / 2)

function removeEntryFromDirectory(buf: Buffer, dirBlock: number, entry: AdfEntry): void {
  const headOff = blockOffset(dirBlock) + OFF_TABLE + hashOf(entry.name, isIntl(buf)) * 4
  let prevOff = headOff
  let block = buf.readUInt32BE(headOff)
  let guard = 0
  while (block !== 0 && guard++ < 10_000) {
    const next = buf.readUInt32BE(blockOffset(block) + OFF_HASH_CHAIN)
    if (block === entry.block) {
      buf.writeUInt32BE(next, prevOff)
      writeChecksum(buf, dirBlock)
      return
    }
    prevOff = blockOffset(block) + OFF_HASH_CHAIN
    block = next
  }
  throw new Error(`Directory entry "${entry.name}" is not linked in its directory.`)
}

/** Data block numbers of a file in order, plus the extension blocks that list them. */
function fileBlocks(buf: Buffer, headerBlock: number): { data: number[]; extensions: number[] } {
  const data: number[] = []
  const extensions: number[] = []
  let block = headerBlock
  let guard = 0
  while (block !== 0 && guard++ < 10_000) {
    const base = blockOffset(block)
    if (block !== headerBlock) extensions.push(block)
    const count = buf.readInt32BE(base + OFF_HIGH_SEQ)
    for (let i = 0; i < count && i < 72; i++) data.push(buf.readUInt32BE(base + OFF_TABLE + (71 - i) * 4))
    block = buf.readUInt32BE(base + OFF_EXTENSION)
  }
  return { data, extensions }
}

function readFileData(buf: Buffer, headerBlock: number, ffs: boolean, totalSize: number): Buffer {
  const chunks = fileBlocks(buf, headerBlock).data.map((dBlock) => {
    const base = blockOffset(dBlock)
    if (ffs) return buf.subarray(base, base + BLOCK_SIZE)
    const dataSize = buf.readInt32BE(base + OFF_DATA_SIZE)
    return buf.subarray(base + 24, base + 24 + Math.max(0, Math.min(dataSize, BLOCK_SIZE - 24)))
  })
  return Buffer.concat(chunks).subarray(0, totalSize)
}

/** Releases a file's data and extension blocks; the main header is released too unless `keepHeader`. */
function freeFileBlocks(buf: Buffer, ctx: AdfContext, headerBlock: number, keepHeader: boolean): void {
  const { data, extensions } = fileBlocks(buf, headerBlock)
  for (const b of [...data, ...extensions]) setBlockUsed(buf, ctx.bitmapBlock, b, false)
  if (!keepHeader) setBlockUsed(buf, ctx.bitmapBlock, headerBlock, false)
}

/**
 * Fills a file header (already allocated and linked) with `data`: allocates data and extension blocks, writes them,
 * and sets the size. Leaves name, parent, hash chain and protection bits of the header alone.
 */
function storeFileData(buf: Buffer, ctx: AdfContext, header: number, data: Buffer): void {
  const dataUnit = ctx.ffs ? BLOCK_SIZE : BLOCK_SIZE - 24
  const dataBlockCount = Math.ceil(data.length / dataUnit)
  const extensionCount = Math.max(1, Math.ceil(dataBlockCount / 72)) - 1
  const blocks = allocateBlocks(buf, ctx, extensionCount + dataBlockCount)
  const extensions = blocks.slice(0, extensionCount)
  // Allocation sorted the blocks, so data blocks stay in disk order for fast sequential reads.
  const dataBlocks = blocks.slice(extensionCount)

  dataBlocks.forEach((blockNum, i) => {
    const base = blockOffset(blockNum)
    const chunk = data.subarray(i * dataUnit, i * dataUnit + dataUnit)
    buf.fill(0, base, base + BLOCK_SIZE)
    if (ctx.ffs) {
      chunk.copy(buf, base)
    } else {
      buf.writeInt32BE(T_DATA, base)
      buf.writeUInt32BE(header, base + 4)
      buf.writeInt32BE(i + 1, base + OFF_HIGH_SEQ)
      buf.writeInt32BE(chunk.length, base + OFF_DATA_SIZE)
      buf.writeUInt32BE(i === dataBlocks.length - 1 ? 0 : dataBlocks[i + 1], base + OFF_FIRST_DATA)
      chunk.copy(buf, base + 24)
      writeChecksum(buf, blockNum)
    }
  })

  const headers = [header, ...extensions]
  headers.forEach((hBlock, hi) => {
    const base = blockOffset(hBlock)
    const isMain = hi === 0
    buf.fill(0, base + OFF_TABLE, base + OFF_TABLE + 72 * 4)
    const sliceStart = hi * 72
    const sliceCount = Math.max(0, Math.min(sliceStart + 72, dataBlocks.length) - sliceStart)
    buf.writeInt32BE(sliceCount, base + OFF_HIGH_SEQ)
    for (let i = 0; i < sliceCount; i++) buf.writeUInt32BE(dataBlocks[sliceStart + i], base + OFF_TABLE + (71 - i) * 4)
    if (isMain) {
      buf.writeUInt32BE(dataBlocks[0] ?? 0, base + OFF_FIRST_DATA)
      buf.writeUInt32BE(data.length, base + OFF_BYTE_SIZE)
      stampDate(buf, hBlock, OFF_DAYS)
    } else {
      buf.writeInt32BE(T_LIST, base)
      buf.writeUInt32BE(hBlock, base + 4)
      buf.writeUInt32BE(header, base + OFF_PARENT)
      buf.writeInt32BE(ST_FILE, base + OFF_SEC_TYPE)
    }
    buf.writeUInt32BE(hi < headers.length - 1 ? headers[hi + 1] : 0, base + OFF_EXTENSION)
    writeChecksum(buf, hBlock)
  })
}

/** Finds the directory a path's parent segments lead to; creates missing directories when asked. */
function resolveDirectory(buf: Buffer, ctx: AdfContext, segments: string[], create: boolean): number {
  let dirBlock = ctx.rootBlock
  for (const segment of segments) {
    const found = findEntry(buf, dirBlock, segment)
    if (found) {
      if (!found.isDir) throw new Error(`"${segment}" is a file, not a folder.`)
      dirBlock = found.block
    } else if (create) {
      dirBlock = createDirectory(buf, ctx, dirBlock, segment)
    } else {
      throw new Error(`Folder "${segment}" not found.`)
    }
  }
  return dirBlock
}

function createDirectory(buf: Buffer, ctx: AdfContext, parent: number, name: string): number {
  validateName(name)
  const [block] = allocateBlocks(buf, ctx, 1)
  const base = blockOffset(block)
  buf.fill(0, base, base + BLOCK_SIZE)
  buf.writeInt32BE(T_HEADER, base)
  buf.writeUInt32BE(block, base + 4)
  buf.writeUInt32BE(parent, base + OFF_PARENT)
  buf.writeInt32BE(ST_USERDIR, base + OFF_SEC_TYPE)
  writeName(buf, block, name)
  stampDate(buf, block, OFF_DAYS)
  writeChecksum(buf, block)
  addEntryToDirectory(buf, parent, block, name)
  return block
}

/** The bitmap block carries a checksum too; every operation that allocates or frees blocks must reseal it. */
const sealBitmap = (buf: Buffer, ctx: AdfContext): void => writeChecksum(buf, ctx.bitmapBlock, 0)

const splitPath = (path: string): string[] => path.split('/').filter((s) => s.length > 0)

async function parse(buffer: Buffer): Promise<DiskInfo> {
  const ctx = readContext(buffer)
  let freeBlocks = 0
  for (let b = 2; b < ctx.totalBlocks; b++) {
    if (b === ctx.rootBlock || b === ctx.bitmapBlock) continue
    if (isBlockFree(buffer, ctx.bitmapBlock, b)) freeBlocks++
  }
  return {
    label: readName(buffer, ctx.rootBlock),
    id: ctx.ffs ? 'FFS' : 'OFS',
    capacityBytes: ctx.totalBlocks * BLOCK_SIZE,
    freeBytes: freeBlocks * BLOCK_SIZE,
  }
}

async function listFiles(buffer: Buffer): Promise<DiskFile[]> {
  const ctx = readContext(buffer)
  const out: DiskFile[] = []
  const walk = (dirBlock: number, prefix: string, depth: number) => {
    if (depth > 32) return
    for (const e of readDirectoryEntries(buffer, dirBlock)) {
      const path = prefix ? `${prefix}/${e.name}` : e.name
      out.push({
        name: e.name,
        type: e.isDir ? 'DIR' : 'FILE',
        sizeBytes: e.isDir ? 0 : e.size,
        blocks: e.isDir ? 0 : fileBlocks(buffer, e.block).data.length,
        path,
      })
      if (e.isDir) walk(e.block, path, depth + 1)
    }
  }
  walk(ctx.rootBlock, '', 0)
  return out
}

/** `target.name` may be a path like "S/Startup-Sequence"; missing folders are created. */
async function writeFile(buffer: Buffer, file: SourceFile, target: WriteTarget): Promise<Buffer> {
  const buf = Buffer.from(buffer)
  const ctx = readContext(buf)
  assertWritable(buf)
  const segments = splitPath(target.name)
  const name = segments.pop()
  if (!name) throw new Error('A file name is required.')
  validateName(name)

  const dirBlock = resolveDirectory(buf, ctx, segments, true)
  if (findEntry(buf, dirBlock, name)) throw new Error(`"${target.name}" already exists.`)

  const [header] = allocateBlocks(buf, ctx, 1)
  const base = blockOffset(header)
  buf.fill(0, base, base + BLOCK_SIZE)
  buf.writeInt32BE(T_HEADER, base)
  buf.writeUInt32BE(header, base + 4)
  buf.writeUInt32BE(dirBlock, base + OFF_PARENT)
  buf.writeInt32BE(ST_FILE, base + OFF_SEC_TYPE)
  buf.writeUInt32BE(0, base + OFF_ACCESS)
  writeName(buf, header, name)
  storeFileData(buf, ctx, header, file.data)
  addEntryToDirectory(buf, dirBlock, header, name)
  sealBitmap(buf, ctx)
  return buf
}

function resolveEntry(buffer: Buffer, ctx: AdfContext, path: string): { entry: AdfEntry; parent: number } {
  const segments = splitPath(path.trim())
  const name = segments.pop()
  if (!name) throw new Error(`File "${path}" not found.`)
  const parent = resolveDirectory(buffer, ctx, segments, false)
  const entry = findEntry(buffer, parent, name)
  if (!entry) throw new Error(`File "${path}" not found.`)
  return { entry, parent }
}

/** Deletes a file or an empty folder, addressed by its full path ("S/Startup-Sequence"). */
async function deleteFile(buffer: Buffer, path: string): Promise<Buffer> {
  const buf = Buffer.from(buffer)
  const ctx = readContext(buf)
  assertWritable(buf)
  const { entry, parent } = resolveEntry(buf, ctx, path)
  if (entry.isDir) {
    if (readDirectoryEntries(buf, entry.block).length > 0) throw new Error(`Folder "${path}" is not empty.`)
    setBlockUsed(buf, ctx.bitmapBlock, entry.block, false)
  } else {
    freeFileBlocks(buf, ctx, entry.block, false)
  }
  removeEntryFromDirectory(buf, parent, entry)
  sealBitmap(buf, ctx)
  return buf
}

async function readFile(buffer: Buffer, path: string): Promise<Buffer> {
  const ctx = readContext(buffer)
  const { entry } = resolveEntry(buffer, ctx, path)
  if (entry.isDir) throw new Error(`"${path}" is a directory.`)
  return readFileData(buffer, entry.block, ctx.ffs, entry.size)
}

/** Replaces the contents of a file in place: same header block, same directory position, new data blocks. */
async function replaceFile(buffer: Buffer, ref: FileRef, data: Buffer): Promise<Buffer> {
  const buf = Buffer.from(buffer)
  const ctx = readContext(buf)
  assertWritable(buf)
  const { entry } = resolveEntry(buf, ctx, ref.path ?? ref.name)
  if (entry.isDir) throw new Error(`"${ref.path ?? ref.name}" is a directory.`)
  freeFileBlocks(buf, ctx, entry.block, true)
  storeFileData(buf, ctx, entry.block, data)
  sealBitmap(buf, ctx)
  return buf
}

/**
 * The standard AmigaDOS boot block code: finds dos.library and returns its init, so the disk boots into AmigaDOS
 * and runs S/Startup-Sequence. The checksum makes the sum of all longwords (with end-around carry) come out as -1.
 */
const BOOT_CODE = Buffer.from([
  0x43, 0xfa, 0x00, 0x18, 0x4e, 0xae, 0xff, 0xa0, 0x4a, 0x80, 0x67, 0x0a, 0x20, 0x40, 0x20, 0x68, 0x00, 0x16, 0x70, 0x00,
  0x4e, 0x75, 0x70, 0xff, 0x60, 0xfa, 0x64, 0x6f, 0x73, 0x2e, 0x6c, 0x69, 0x62, 0x72, 0x61, 0x72, 0x79, 0x00,
])

export function bootBlockChecksum(boot: Buffer): number {
  let sum = 0
  for (let i = 0; i < boot.length; i += 4) {
    if (i === 4) continue
    sum += boot.readUInt32BE(i)
    if (sum > 0xffffffff) sum = (sum & 0xffffffff) + 1
  }
  return ~sum >>> 0
}

function installBootBlock(buf: Buffer, ffs: boolean, rootBlock: number): void {
  buf.fill(0, 0, 2 * BLOCK_SIZE)
  buf.write('DOS', 0, 'ascii')
  buf[3] = ffs ? 1 : 0
  buf.writeUInt32BE(rootBlock, 8)
  BOOT_CODE.copy(buf, 12)
  buf.writeUInt32BE(bootBlockChecksum(buf.subarray(0, 2 * BLOCK_SIZE)), 4)
}

async function format(ffs: boolean, opts: FormatOpts): Promise<Buffer> {
  const buf = Buffer.alloc(TOTAL_BLOCKS * BLOCK_SIZE, 0)
  const rootBlock = TOTAL_BLOCKS / 2
  const bitmapBlock = rootBlock + 1
  const label = (opts.label || 'UNTITLED').slice(0, MAX_NAME)
  validateName(label)

  installBootBlock(buf, ffs, rootBlock)

  const rBase = blockOffset(rootBlock)
  buf.writeInt32BE(T_HEADER, rBase)
  buf.writeInt32BE(72, rBase + OFF_DATA_SIZE)
  buf.writeInt32BE(-1, rBase + OFF_BM_FLAG)
  buf.writeUInt32BE(bitmapBlock, rBase + OFF_BM_PAGES)
  writeName(buf, rootBlock, label)
  buf.writeInt32BE(ST_ROOT, rBase + OFF_SEC_TYPE)
  stampDate(buf, rootBlock, OFF_DAYS)
  stampDate(buf, rootBlock, OFF_VOL_DAYS)
  stampDate(buf, rootBlock, OFF_CREATE_DAYS)

  // Only the bits of real blocks are set; blocks 2.. are free except the root and the bitmap block.
  for (let b = 2; b < TOTAL_BLOCKS; b++) setBlockUsed(buf, bitmapBlock, b, false)
  setBlockUsed(buf, bitmapBlock, rootBlock, true)
  setBlockUsed(buf, bitmapBlock, bitmapBlock, true)
  writeChecksum(buf, bitmapBlock, 0)
  writeChecksum(buf, rootBlock)
  return buf
}

export const adfPlugin: DiskFormatPlugin = {
  id: 'adf',
  systems: ['amiga'],
  capabilities: { read: true, write: true, format: true },
  parse,
  listFiles,
  readFile,
  writeFile,
  deleteFile,
  replaceFile,
  format: (opts) => format(true, opts),
}
