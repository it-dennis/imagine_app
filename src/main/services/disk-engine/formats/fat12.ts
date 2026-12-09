import type { DiskFile, DiskFormat, System } from '../../../../shared/types'
import type { DiskFormatPlugin, DiskInfo, FileRef, FormatOpts, SourceFile, WriteTarget } from '../types'
import { isFatPath } from '../../../../shared/fat-names'

export interface Fat12Geometry {
  bytesPerSector: number
  sectorsPerCluster: number
  reservedSectors: number
  fatCount: number
  rootEntries: number
  totalSectors: number
  mediaDescriptor: number
  sectorsPerFat: number
  sectorsPerTrack: number
  heads: number
  /** DOS 4 and later keep serial number and volume name in the boot sector too; the Atari ST does not. */
  extendedBootRecord?: boolean
  /** Atari ST: boot sector bytes 8-10 are a serial number TOS uses to notice that the disk was swapped. */
  atariSerial?: boolean
}

interface Layout extends Fat12Geometry {
  rootDirOffset: number
  rootDirBytes: number
  dataOffset: number
  clusterBytes: number
  totalClusters: number
}

const FREE = 0x000
const EOF_MIN = 0xff8
const BAD = 0xff7
const ATTR_DIR = 0x10
const ATTR_VOLUME = 0x08
const ATTR_ARCHIVE = 0x20
const ATTR_LFN = 0x0f

function isEndOfChain(v: number): boolean {
  return v >= EOF_MIN
}

function layoutFromGeometry(geo: Fat12Geometry): Layout {
  const rootDirBytes = geo.rootEntries * 32
  const rootDirOffset = (geo.reservedSectors + geo.fatCount * geo.sectorsPerFat) * geo.bytesPerSector
  const dataOffset = rootDirOffset + rootDirBytes
  const clusterBytes = geo.sectorsPerCluster * geo.bytesPerSector
  const dataSectors =
    geo.totalSectors - geo.reservedSectors - geo.fatCount * geo.sectorsPerFat - Math.ceil(rootDirBytes / geo.bytesPerSector)
  const totalClusters = Math.floor(dataSectors / geo.sectorsPerCluster)
  return { ...geo, rootDirOffset, rootDirBytes, dataOffset, clusterBytes, totalClusters }
}

function readGeometry(buf: Buffer): Fat12Geometry {
  const bytesPerSector = buf.readUInt16LE(11)
  const sectorsPerCluster = buf.readUInt8(13)
  const reservedSectors = buf.readUInt16LE(14)
  const fatCount = buf.readUInt8(16)
  const rootEntries = buf.readUInt16LE(17)
  let totalSectors = buf.readUInt16LE(19)
  if (totalSectors === 0) totalSectors = buf.readUInt32LE(32)
  return {
    bytesPerSector,
    sectorsPerCluster,
    reservedSectors,
    fatCount,
    rootEntries,
    totalSectors,
    mediaDescriptor: buf.readUInt8(21),
    sectorsPerFat: buf.readUInt16LE(22),
    sectorsPerTrack: buf.readUInt16LE(24),
    heads: buf.readUInt16LE(26),
  }
}

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0

/** Reads the boot sector and refuses anything that is not a complete FAT12 image, so no later access runs off the buffer. */
function readLayout(buf: Buffer): Layout {
  if (buf.length < 512) throw new Error('This is not a disk image: the file is too small to hold a boot sector.')
  const geo = readGeometry(buf)
  if (
    !isPowerOfTwo(geo.bytesPerSector) || geo.bytesPerSector < 128 || geo.bytesPerSector > 4096 ||
    !isPowerOfTwo(geo.sectorsPerCluster) || geo.sectorsPerCluster > 128 ||
    geo.reservedSectors < 1 || geo.fatCount < 1 || geo.fatCount > 2 ||
    geo.rootEntries < 1 || geo.sectorsPerFat < 1 || geo.totalSectors < 1
  ) {
    throw new Error('The boot sector does not describe a valid FAT disk (the image is damaged or has another format).')
  }
  const layout = layoutFromGeometry(geo)
  if (layout.totalClusters < 1 || layout.totalClusters > 4084) {
    throw new Error('The boot sector does not describe a FAT12 disk (the image is damaged or has another format).')
  }
  if (buf.length < geo.totalSectors * geo.bytesPerSector) {
    throw new Error(`The image is incomplete: its boot sector announces ${geo.totalSectors * geo.bytesPerSector} bytes, the file has ${buf.length}.`)
  }
  return layout
}

function clusterOffset(layout: Layout, cluster: number): number {
  return layout.dataOffset + (cluster - 2) * layout.clusterBytes
}

function readFatEntry(buf: Buffer, layout: Layout, cluster: number): number {
  const fatOffset = layout.reservedSectors * layout.bytesPerSector
  const byteOffset = fatOffset + Math.floor(cluster * 1.5)
  if (cluster % 2 === 0) return (buf[byteOffset] | (buf[byteOffset + 1] << 8)) & 0x0fff
  return (buf[byteOffset] >> 4) | (buf[byteOffset + 1] << 4)
}

function writeFatEntry(buf: Buffer, layout: Layout, cluster: number, value: number): void {
  for (let copy = 0; copy < layout.fatCount; copy++) {
    const fatOffset = (layout.reservedSectors + copy * layout.sectorsPerFat) * layout.bytesPerSector
    const byteOffset = fatOffset + Math.floor(cluster * 1.5)
    if (cluster % 2 === 0) {
      buf[byteOffset] = value & 0xff
      buf[byteOffset + 1] = (buf[byteOffset + 1] & 0xf0) | ((value >> 8) & 0x0f)
    } else {
      buf[byteOffset] = (buf[byteOffset] & 0x0f) | ((value & 0x0f) << 4)
      buf[byteOffset + 1] = (value >> 4) & 0xff
    }
  }
}

/** Upper case for ASCII only; other bytes of foreign disks (code page names) stay as they are. */
const asciiUpper = (s: string): string => s.replace(/[a-z]/g, (c) => c.toUpperCase())

function nameToShortEntry(name: string): Buffer {
  const buf = Buffer.alloc(11, 0x20)
  const upper = asciiUpper(name)
  const dot = upper.lastIndexOf('.')
  buf.write(dot === -1 ? upper : upper.slice(0, dot), 0, 8, 'latin1')
  if (dot !== -1) buf.write(upper.slice(dot + 1), 8, 3, 'latin1')
  return buf
}

function shortEntryToName(raw: Buffer): string {
  const bytes = Buffer.from(raw)
  if (bytes[0] === 0x05) bytes[0] = 0xe5 // 0xE5 as a first character is stored as 0x05
  const base = bytes.toString('latin1', 0, 8).replace(/ +$/, '')
  const ext = bytes.toString('latin1', 8, 11).replace(/ +$/, '')
  return ext ? `${base}.${ext}` : base
}

interface Entry {
  absOffset: number
  /** Slots of the long file name belonging to this entry; they go away together with it. */
  lfnOffsets: number[]
  name: string
  attr: number
  cluster: number
  size: number
}

const isDirectory = (e: Entry): boolean => (e.attr & ATTR_DIR) !== 0

/** The clusters of a chain in order; stops at the end mark, at bad values and at loops. */
function chain(buf: Buffer, layout: Layout, start: number): number[] {
  const result: number[] = []
  const visited = new Set<number>()
  let cluster = start
  while (cluster >= 2 && cluster < layout.totalClusters + 2 && !visited.has(cluster)) {
    visited.add(cluster)
    result.push(cluster)
    cluster = readFatEntry(buf, layout, cluster)
  }
  return result
}

/** Offsets of all 32-byte slots of a directory. Cluster 0 stands for the root directory. */
function directorySlots(buf: Buffer, layout: Layout, dirCluster: number): number[] {
  const slots: number[] = []
  if (dirCluster === 0) {
    for (let o = layout.rootDirOffset; o < layout.rootDirOffset + layout.rootDirBytes; o += 32) slots.push(o)
  } else {
    for (const c of chain(buf, layout, dirCluster)) {
      const base = clusterOffset(layout, c)
      for (let o = base; o < base + layout.clusterBytes; o += 32) slots.push(o)
    }
  }
  return slots
}

function directoryEntries(buf: Buffer, layout: Layout, dirCluster: number): Entry[] {
  const entries: Entry[] = []
  let lfn: number[] = []
  for (const o of directorySlots(buf, layout, dirCluster)) {
    const first = buf[o]
    if (first === 0x00) break
    const attr = buf[o + 11]
    if (first !== 0xe5 && attr === ATTR_LFN) {
      lfn.push(o)
      continue
    }
    const own = lfn
    lfn = []
    if (first === 0xe5 || attr & ATTR_VOLUME) continue
    const name = shortEntryToName(buf.subarray(o, o + 11))
    if (name === '.' || name === '..') continue
    entries.push({ absOffset: o, lfnOffsets: own, name, attr, cluster: buf.readUInt16LE(o + 26), size: buf.readUInt32LE(o + 28) })
  }
  return entries
}

const findEntry = (buf: Buffer, layout: Layout, dirCluster: number, name: string): Entry | undefined =>
  directoryEntries(buf, layout, dirCluster).find((e) => asciiUpper(e.name) === asciiUpper(name))

const splitPath = (path: string): string[] => path.trim().split('/').filter((p) => p.length > 0)

function resolveEntry(buf: Buffer, layout: Layout, path: string): { entry: Entry; dirCluster: number } {
  const segments = splitPath(path)
  const name = segments.pop()
  let dirCluster = 0
  for (const segment of segments) {
    const folder = findEntry(buf, layout, dirCluster, segment)
    if (!folder || !isDirectory(folder) || folder.cluster < 2) throw new Error(`File "${path}" not found.`)
    dirCluster = folder.cluster
  }
  const entry = name ? findEntry(buf, layout, dirCluster, name) : undefined
  if (!entry) throw new Error(`File "${path}" not found.`)
  return { entry, dirCluster }
}

/** DOS time and date words for the directory entry (local time, 2 s resolution). */
function stampDate(buf: Buffer, entryOffset: number, now: Date = new Date()): void {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  buf.writeUInt16LE(time, entryOffset + 22)
  buf.writeUInt16LE(date, entryOffset + 24)
}

function fillEntry(buf: Buffer, offset: number, rawName: Buffer, attr: number, cluster: number, size: number): void {
  buf.fill(0, offset, offset + 32)
  rawName.copy(buf, offset)
  buf[offset + 11] = attr
  stampDate(buf, offset)
  buf.writeUInt16LE(cluster, offset + 26)
  buf.writeUInt32LE(size, offset + 28)
}

function readVolumeLabel(buf: Buffer, layout: Layout): string {
  for (let eOff = layout.rootDirOffset; eOff < layout.rootDirOffset + layout.rootDirBytes; eOff += 32) {
    if (buf[eOff] === 0x00) break
    if (buf[eOff] === 0xe5) continue
    // long-name slots carry the volume bit too
    if (buf[eOff + 11] !== ATTR_LFN && buf[eOff + 11] & ATTR_VOLUME) return buf.toString('latin1', eOff, eOff + 11).replace(/ +$/, '')
  }
  return ''
}

/** Takes `count` free clusters and links them into one chain. */
function allocateChain(buf: Buffer, layout: Layout, count: number): number[] {
  const result: number[] = []
  for (let c = 2; c < layout.totalClusters + 2 && result.length < count; c++) {
    if (readFatEntry(buf, layout, c) === FREE) result.push(c)
  }
  if (result.length < count) throw new Error('Disk is full.')
  result.forEach((c, i) => writeFatEntry(buf, layout, c, i === result.length - 1 ? 0xfff : result[i + 1]))
  return result
}

function freeClusterChain(buf: Buffer, layout: Layout, startCluster: number): void {
  for (const c of chain(buf, layout, startCluster)) writeFatEntry(buf, layout, c, FREE)
}

/** A free slot in the directory. Sub-directories grow by a cluster when full; the root directory cannot. */
function freeSlot(buf: Buffer, layout: Layout, dirCluster: number): number {
  const slots = directorySlots(buf, layout, dirCluster)
  const index = slots.findIndex((o) => buf[o] === 0x00 || buf[o] === 0xe5)
  if (index >= 0) {
    // Taking over the end mark: whatever follows must read as unused.
    if (buf[slots[index]] === 0x00 && index + 1 < slots.length) buf[slots[index + 1]] = 0x00
    return slots[index]
  }
  if (dirCluster === 0) throw new Error('Root directory is full.')
  const last = chain(buf, layout, dirCluster).pop()!
  const [added] = allocateChain(buf, layout, 1)
  const base = clusterOffset(layout, added)
  buf.fill(0, base, base + layout.clusterBytes)
  writeFatEntry(buf, layout, last, added)
  return base
}

function createDirectory(buf: Buffer, layout: Layout, parent: number, name: string): number {
  const slot = freeSlot(buf, layout, parent)
  const [cluster] = allocateChain(buf, layout, 1)
  const base = clusterOffset(layout, cluster)
  buf.fill(0, base, base + layout.clusterBytes)
  // "." points to the folder itself, ".." to its parent (0 for the root directory)
  fillEntry(buf, base, Buffer.from('.          ', 'ascii'), ATTR_DIR, cluster, 0)
  fillEntry(buf, base + 32, Buffer.from('..         ', 'ascii'), ATTR_DIR, parent, 0)
  fillEntry(buf, slot, nameToShortEntry(name), ATTR_DIR, cluster, 0)
  return cluster
}

/** Writes `data` into new clusters and returns the first one (0 for an empty file). */
function storeData(buf: Buffer, layout: Layout, data: Buffer): number {
  if (data.length === 0) return 0
  const clusters = allocateChain(buf, layout, Math.ceil(data.length / layout.clusterBytes))
  clusters.forEach((c, i) => {
    const off = clusterOffset(layout, c)
    buf.fill(0, off, off + layout.clusterBytes)
    data.subarray(i * layout.clusterBytes, (i + 1) * layout.clusterBytes).copy(buf, off)
  })
  return clusters[0]
}

async function parse(buffer: Buffer): Promise<DiskInfo> {
  const layout = readLayout(buffer)
  let freeClusters = 0
  for (let c = 2; c < layout.totalClusters + 2; c++) {
    if (readFatEntry(buffer, layout, c) === FREE) freeClusters++
  }
  return {
    label: readVolumeLabel(buffer, layout),
    id: '',
    capacityBytes: layout.totalSectors * layout.bytesPerSector,
    freeBytes: freeClusters * layout.clusterBytes,
  }
}

async function listFiles(buffer: Buffer): Promise<DiskFile[]> {
  const layout = readLayout(buffer)
  const out: DiskFile[] = []
  const seen = new Set<number>() // a damaged disk can link a folder into itself
  const walk = (dirCluster: number, prefix: string, depth: number) => {
    if (depth > 32) return
    for (const e of directoryEntries(buffer, layout, dirCluster)) {
      const path = prefix ? `${prefix}/${e.name}` : e.name
      const isDir = isDirectory(e)
      out.push({
        name: e.name,
        type: isDir ? 'DIR' : 'FILE',
        sizeBytes: isDir ? 0 : e.size,
        blocks: isDir ? 0 : Math.ceil(e.size / layout.clusterBytes),
        path,
      })
      if (isDir && e.cluster >= 2 && !seen.has(e.cluster)) {
        seen.add(e.cluster)
        walk(e.cluster, path, depth + 1)
      }
    }
  }
  walk(0, '', 0)
  return out
}

async function readFile(buffer: Buffer, path: string): Promise<Buffer> {
  const layout = readLayout(buffer)
  const { entry } = resolveEntry(buffer, layout, path)
  if (isDirectory(entry)) throw new Error(`"${path}" is a folder.`)
  const chunks = chain(buffer, layout, entry.cluster).map((c) => {
    const off = clusterOffset(layout, c)
    return buffer.subarray(off, off + layout.clusterBytes)
  })
  return Buffer.concat(chunks).subarray(0, entry.size)
}

/** `target.name` may be a path like "AUTO/START.PRG"; missing folders are created. */
async function writeFile(buffer: Buffer, file: SourceFile, target: WriteTarget): Promise<Buffer> {
  const buf = Buffer.from(buffer)
  const layout = readLayout(buf)
  if (!isFatPath(target.name)) {
    throw new Error(`"${target.name}" is not a valid name for this disk: up to 8 characters, a dot and up to 3, no spaces or umlauts. Folders are separated by "/".`)
  }
  const segments = splitPath(target.name)
  const name = segments.pop()!

  let dirCluster = 0
  for (const segment of segments) {
    const found = findEntry(buf, layout, dirCluster, segment)
    if (found && !isDirectory(found)) throw new Error(`"${segment}" is a file, not a folder.`)
    dirCluster = found ? found.cluster : createDirectory(buf, layout, dirCluster, segment)
  }
  if (findEntry(buf, layout, dirCluster, name)) throw new Error(`"${target.name}" already exists.`)

  const slot = freeSlot(buf, layout, dirCluster)
  fillEntry(buf, slot, nameToShortEntry(name), ATTR_ARCHIVE, storeData(buf, layout, file.data), file.data.length)
  return buf
}

/** Deletes a file or an empty folder, addressed by its full path. */
async function deleteFile(buffer: Buffer, path: string): Promise<Buffer> {
  const buf = Buffer.from(buffer)
  const layout = readLayout(buf)
  const { entry } = resolveEntry(buf, layout, path)
  if (isDirectory(entry) && directoryEntries(buf, layout, entry.cluster).length > 0) {
    throw new Error(`Folder "${path}" is not empty.`)
  }
  if (entry.cluster >= 2) freeClusterChain(buf, layout, entry.cluster)
  for (const o of [...entry.lfnOffsets, entry.absOffset]) buf[o] = 0xe5
  return buf
}

/** Replaces the contents of a file; its directory entry (name, long name, attributes) stays where it is. */
async function replaceFile(buffer: Buffer, ref: FileRef, data: Buffer): Promise<Buffer> {
  const buf = Buffer.from(buffer)
  const layout = readLayout(buf)
  const path = ref.path ?? ref.name
  const { entry } = resolveEntry(buf, layout, path)
  if (isDirectory(entry)) throw new Error(`"${path}" is a folder.`)
  if (entry.cluster >= 2) freeClusterChain(buf, layout, entry.cluster)
  buf.writeUInt16LE(storeData(buf, layout, data), entry.absOffset + 26)
  buf.writeUInt32LE(data.length, entry.absOffset + 28)
  buf[entry.absOffset + 11] |= ATTR_ARCHIVE
  stampDate(buf, entry.absOffset)
  return buf
}

async function format(geo: Fat12Geometry, opts: FormatOpts): Promise<Buffer> {
  const buf = Buffer.alloc(geo.totalSectors * geo.bytesPerSector, 0x00)
  buf[0] = 0xeb
  buf[1] = 0x3c
  buf[2] = 0x90
  buf.write('IMAGINE ', 3, 'ascii')
  if (geo.atariSerial) buf.writeUIntLE(Math.floor(Math.random() * 0x100_0000), 8, 3)
  buf.writeUInt16LE(geo.bytesPerSector, 11)
  buf.writeUInt8(geo.sectorsPerCluster, 13)
  buf.writeUInt16LE(geo.reservedSectors, 14)
  buf.writeUInt8(geo.fatCount, 16)
  buf.writeUInt16LE(geo.rootEntries, 17)
  buf.writeUInt16LE(geo.totalSectors < 0x10000 ? geo.totalSectors : 0, 19)
  buf.writeUInt8(geo.mediaDescriptor, 21)
  buf.writeUInt16LE(geo.sectorsPerFat, 22)
  buf.writeUInt16LE(geo.sectorsPerTrack, 24)
  buf.writeUInt16LE(geo.heads, 26)
  buf[510] = 0x55
  buf[511] = 0xaa

  const label = asciiUpper(opts.label ?? '').replace(/[^ -~]/g, '_').slice(0, 11).padEnd(11, ' ')
  if (geo.extendedBootRecord) {
    buf[38] = 0x29
    buf.writeUInt32LE(Math.floor(Math.random() * 0x1_0000_0000), 39) // volume serial number
    buf.write(opts.label ? label : 'NO NAME    ', 43, 'ascii')
    buf.write('FAT12   ', 54, 'ascii')
  }

  const layout = layoutFromGeometry(geo)
  for (let copy = 0; copy < geo.fatCount; copy++) {
    const fatOffset = (geo.reservedSectors + copy * geo.sectorsPerFat) * geo.bytesPerSector
    buf[fatOffset] = geo.mediaDescriptor
    buf[fatOffset + 1] = 0xff
    buf[fatOffset + 2] = 0xff
  }

  if (opts.label) {
    buf.write(label, layout.rootDirOffset, 'ascii')
    buf[layout.rootDirOffset + 11] = ATTR_VOLUME
  }

  return buf
}

export function createFat12Plugin(id: DiskFormat, systems: System[], geometry: Fat12Geometry): DiskFormatPlugin {
  return {
    id,
    systems,
    capabilities: { read: true, write: true, format: true },
    parse,
    listFiles,
    readFile,
    writeFile,
    deleteFile,
    replaceFile,
    format: (opts) => format(geometry, opts),
  }
}

export const stPlugin = createFat12Plugin('st', ['atariST'], {
  bytesPerSector: 512,
  sectorsPerCluster: 2,
  reservedSectors: 1,
  fatCount: 2,
  rootEntries: 112,
  totalSectors: 1440,
  mediaDescriptor: 0xf9,
  sectorsPerFat: 5,
  sectorsPerTrack: 9,
  heads: 2,
  atariSerial: true,
})

export const imgPlugin = createFat12Plugin('img', ['dos'], {
  bytesPerSector: 512,
  sectorsPerCluster: 1,
  reservedSectors: 1,
  fatCount: 2,
  rootEntries: 224,
  totalSectors: 2880,
  mediaDescriptor: 0xf0,
  sectorsPerFat: 9,
  sectorsPerTrack: 18,
  heads: 2,
  extendedBootRecord: true,
})
