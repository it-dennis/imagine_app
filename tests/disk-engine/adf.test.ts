import { describe, it, expect } from 'vitest'
import { getPlugin } from '../../src/main/services/disk-engine'
import { bootBlockChecksum, hashOf } from '../../src/main/services/disk-engine/formats/adf'
import { replaceFileEntry } from '../../src/main/services/disk-engine'

const adf = getPlugin('adf')
const BS = 512
const payload = (n: number, seed: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff))

/**
 * A strict checker written from the AmigaDOS block specification (offsets as literals, no code shared with the
 * plugin): every reachable block must carry a zero-sum checksum, point back to its parent, and the allocation
 * bitmap must match the set of reachable blocks exactly.
 */
function fsck(img: Buffer): string[] {
  const problems: string[] = []
  const total = img.length / BS
  const root = total / 2
  const L = (b: number, off: number) => img.readUInt32BE(b * BS + off)
  const S = (b: number, off: number) => img.readInt32BE(b * BS + off)
  const sum = (b: number) => {
    let s = 0
    for (let i = 0; i < 128; i++) s = (s + S(b, i * 4)) | 0
    return s
  }
  const used = new Set<number>([0, 1, root])
  const ffs = (img[3] & 1) === 1
  const bm = L(root, 316)
  used.add(bm)

  if (bootBlockChecksum(img.subarray(0, 1024)) !== img.readUInt32BE(4)) problems.push('boot block checksum')
  if (S(root, 312) !== -1) problems.push('bitmap flag not valid')
  if (sum(root) !== 0) problems.push('root checksum')
  if (sum(bm) !== 0) problems.push('bitmap checksum')

  const walkFile = (h: number, parent: number, path: string) => {
    if (sum(h) !== 0) problems.push(`${path}: header checksum`)
    if (S(h, 0) !== 2 || S(h, 508) !== -3) problems.push(`${path}: header type`)
    if (L(h, 4) !== h) problems.push(`${path}: header_key`)
    if (L(h, 500) !== parent) problems.push(`${path}: parent`)
    const size = L(h, 324)
    const per = ffs ? 512 : 488
    let ext = h
    let n = 0
    let prev = 0
    const blocks: number[] = []
    while (ext !== 0) {
      if (ext !== h) {
        used.add(ext)
        if (sum(ext) !== 0) problems.push(`${path}: ext checksum`)
        if (S(ext, 0) !== 16 || L(ext, 4) !== ext || L(ext, 500) !== h) problems.push(`${path}: ext header`)
      }
      const count = S(ext, 8)
      for (let i = 0; i < count; i++) blocks.push(L(ext, 24 + (71 - i) * 4))
      ext = L(ext, 504)
    }
    if (blocks.length !== Math.ceil(size / per)) problems.push(`${path}: ${blocks.length} data blocks for ${size} bytes`)
    if (L(h, 16) !== (blocks[0] ?? 0)) problems.push(`${path}: first_data`)
    blocks.forEach((d, i) => {
      used.add(d)
      n++
      if (!ffs) {
        if (sum(d) !== 0) problems.push(`${path}: data checksum`)
        if (S(d, 0) !== 8 || L(d, 4) !== h || S(d, 8) !== i + 1) problems.push(`${path}: OFS data header`)
        if (L(d, 16) !== (blocks[i + 1] ?? 0)) problems.push(`${path}: next_data`)
        prev = d
      }
    })
    void prev
    void n
  }

  const walkDir = (dir: number, path: string, depth: number) => {
    if (depth > 8) return
    for (let b = 0; b < 72; b++) {
      let e = L(dir, 24 + b * 4)
      while (e !== 0) {
        used.add(e)
        const len = img[e * BS + 432]
        const name = img.toString('latin1', e * BS + 433, e * BS + 433 + len)
        const full = `${path}/${name}`
        const hash = (() => {
          let h = name.length
          for (const c of name.toUpperCase()) h = (h * 13 + c.charCodeAt(0)) & 0x7ff
          return h % 72
        })()
        if (hash !== b) problems.push(`${full}: in wrong hash bucket`)
        if (S(e, 508) === 2) {
          if (sum(e) !== 0) problems.push(`${full}: dir checksum`)
          if (L(e, 4) !== e || L(e, 500) !== dir) problems.push(`${full}: dir key/parent`)
          walkDir(e, full, depth + 1)
        } else walkFile(e, dir, full)
        e = L(e, 496)
      }
    }
  }
  walkDir(root, '', 0)

  for (let b = 2; b < total; b++) {
    const rel = b - 2
    const free = ((L(bm, 4 + Math.floor(rel / 32) * 4) >>> rel % 32) & 1) === 1
    if (used.has(b) === free) problems.push(`block ${b}: ${used.has(b) ? 'used but marked free' : 'free but marked used'}`)
  }
  // bits beyond the last block must not be set
  for (let rel = total - 2; rel < 127 * 32; rel++) {
    if (((L(bm, 4 + Math.floor(rel / 32) * 4) >>> rel % 32) & 1) === 1) {
      problems.push('bitmap has bits set beyond the disk')
      break
    }
  }
  return problems
}

const toOfs = (img: Buffer): Buffer => {
  const copy = Buffer.from(img)
  copy[3] = 0
  copy.writeUInt32BE(bootBlockChecksum(copy.subarray(0, 1024)), 4)
  return copy
}

describe('ADF format', () => {
  it('writes a bootable, spec-conformant blank disk', async () => {
    const disk = await adf.format({ label: 'Work' })
    expect(disk.length).toBe(901120)
    expect(disk.toString('latin1', 0, 3)).toBe('DOS')
    expect(disk[3]).toBe(1)
    expect(disk.readUInt32BE(8)).toBe(880)
    // 0xC0200F19 is the well-known checksum of the standard OFS boot block (DOS\0, root 880); the FFS flag byte adds 1
    expect(toOfs(disk).readUInt32BE(4)).toBe(0xc0200f19)
    expect(disk.readUInt32BE(4)).toBe(0xc0200f18)
    expect(disk.subarray(12 + 26, 12 + 38).toString('latin1')).toBe('dos.library\0')
    expect(fsck(disk)).toEqual([])
    expect((await adf.parse(disk)).label).toBe('Work')
  })

  it('hashes names like AmigaDOS (case-insensitive)', () => {
    expect(hashOf('Startup-Sequence')).toBe(hashOf('STARTUP-SEQUENCE'))
    expect(hashOf('A')).toBeLessThan(72)
  })
})

describe.each([
  ['FFS', (d: Buffer) => d],
  ['OFS', toOfs],
])('ADF %s files and folders', (_label, variant) => {
  const fresh = async () => variant(await adf.format({ label: 'T' }))

  it('stores size at byte 324 and parent pointers, keeps the name case', async () => {
    let disk = await fresh()
    disk = await adf.writeFile(disk, { name: 'Hello.txt', data: payload(1000, 1) }, { name: 'Hello.txt', type: 'FILE' })
    expect(fsck(disk)).toEqual([])
    const files = await adf.listFiles(disk)
    expect(files).toEqual([{ name: 'Hello.txt', type: 'FILE', sizeBytes: 1000, blocks: _label === 'FFS' ? 2 : 3, path: 'Hello.txt' }])
    expect((await adf.readFile(disk, 'hello.TXT')).equals(payload(1000, 1))).toBe(true)
  })

  it('creates folders on demand and reads files back by path', async () => {
    let disk = await fresh()
    disk = await adf.writeFile(disk, { name: 'S/Startup-Sequence', data: Buffer.from('echo hi\n') }, { name: 'S/Startup-Sequence', type: 'FILE' })
    disk = await adf.writeFile(disk, { name: 'src/deep/er/main.bas', data: payload(3000, 2) }, { name: 'src/deep/er/main.bas', type: 'FILE' })
    disk = await adf.writeFile(disk, { name: 'S/Other', data: payload(10, 3) }, { name: 'S/Other', type: 'FILE' })
    expect(fsck(disk)).toEqual([])
    const paths = (await adf.listFiles(disk)).map((f) => f.path).sort()
    expect(paths).toEqual(['S', 'S/Other', 'S/Startup-Sequence', 'src', 'src/deep', 'src/deep/er', 'src/deep/er/main.bas'])
    expect((await adf.readFile(disk, 's/startup-sequence')).toString()).toBe('echo hi\n')
    expect((await adf.readFile(disk, 'src/deep/er/main.bas')).equals(payload(3000, 2))).toBe(true)
  })

  it('rejects duplicates, bad names and folders used as files', async () => {
    let disk = await fresh()
    disk = await adf.writeFile(disk, { name: 'A/B', data: payload(5, 1) }, { name: 'A/B', type: 'FILE' })
    await expect(adf.writeFile(disk, { name: 'a/b', data: Buffer.alloc(1) }, { name: 'a/b', type: 'FILE' })).rejects.toThrow(/already exists/)
    await expect(adf.writeFile(disk, { name: 'A/B/C', data: Buffer.alloc(1) }, { name: 'A/B/C', type: 'FILE' })).rejects.toThrow(/not a folder/)
    await expect(adf.writeFile(disk, { name: 'x'.repeat(31), data: Buffer.alloc(1) }, { name: 'x'.repeat(31), type: 'FILE' })).rejects.toThrow(/1 to 30/)
    await expect(adf.writeFile(disk, { name: 'A', data: Buffer.alloc(1) }, { name: 'A', type: 'FILE' })).rejects.toThrow(/already exists/)
    await expect(adf.readFile(disk, 'A')).rejects.toThrow(/directory/)
  })

  it('deletes by path, refuses non-empty folders and returns every block', async () => {
    const blank = await fresh()
    const baseline = (await adf.parse(blank)).freeBytes
    let disk = await adf.writeFile(blank, { name: 'D/one', data: payload(100_000, 4) }, { name: 'D/one', type: 'FILE' })
    disk = await adf.writeFile(disk, { name: 'D/two', data: payload(10, 5) }, { name: 'D/two', type: 'FILE' })
    disk = await adf.writeFile(disk, { name: 'two', data: payload(10, 6) }, { name: 'two', type: 'FILE' })
    expect(fsck(disk)).toEqual([])
    await expect(adf.deleteFile(disk, 'D')).rejects.toThrow(/not empty/)
    disk = await adf.deleteFile(disk, 'D/one') // only the one inside D, not the root "two"
    expect((await adf.listFiles(disk)).map((f) => f.path).sort()).toEqual(['D', 'D/two', 'two'])
    disk = await adf.deleteFile(disk, 'D/two')
    disk = await adf.deleteFile(disk, 'D')
    disk = await adf.deleteFile(disk, 'two')
    expect(fsck(disk)).toEqual([])
    expect((await adf.parse(disk)).freeBytes).toBe(baseline)
    expect((await adf.listFiles(disk)).length).toBe(0)
  })

  it('handles files that need extension blocks (>72 data blocks)', async () => {
    let disk = await fresh()
    const big = payload(100_000, 7)
    disk = await adf.writeFile(disk, { name: 'big.bin', data: big }, { name: 'big.bin', type: 'FILE' })
    expect(fsck(disk)).toEqual([])
    expect((await adf.readFile(disk, 'big.bin')).equals(big)).toBe(true)
  })

  it('writes and reads empty files', async () => {
    let disk = await fresh()
    disk = await adf.writeFile(disk, { name: 'empty', data: Buffer.alloc(0) }, { name: 'empty', type: 'FILE' })
    expect(fsck(disk)).toEqual([])
    expect((await adf.readFile(disk, 'empty')).length).toBe(0)
  })

  it('reports a full disk and leaves the original image untouched', async () => {
    const disk = await fresh()
    const snapshot = Buffer.from(disk)
    await expect(adf.writeFile(disk, { name: 'huge', data: Buffer.alloc(900_000) }, { name: 'huge', type: 'FILE' })).rejects.toThrow(/full/)
    expect(disk.equals(snapshot)).toBe(true)
  })

  it('replaces a file in place: same header block, same listing order, other files untouched', async () => {
    let disk = await fresh()
    for (const n of ['S/a', 'S/b', 'c', 'd']) disk = await adf.writeFile(disk, { name: n, data: payload(300, n.charCodeAt(0)) }, { name: n, type: 'FILE' })
    const before = await adf.listFiles(disk)
    const ref = before.find((f) => f.path === 'S/b')!
    const next = payload(5000, 9)
    const { buffer: updated, file } = await replaceFileEntry(adf, disk, ref, next)
    expect(fsck(updated)).toEqual([])
    expect((await adf.listFiles(updated)).map((f) => f.path)).toEqual(before.map((f) => f.path))
    expect(file.sizeBytes).toBe(5000)
    expect((await adf.readFile(updated, 'S/b')).equals(next)).toBe(true)
    expect((await adf.readFile(updated, 'S/a')).equals(payload(300, 'S'.charCodeAt(0)))).toBe(true)
    // shrinking and growing past the extension limit both work
    const shrunk = await replaceFileEntry(adf, updated, file, Buffer.from('tiny'))
    expect(fsck(shrunk.buffer)).toEqual([])
    const grown = await replaceFileEntry(adf, shrunk.buffer, shrunk.file, payload(120_000, 1))
    expect(fsck(grown.buffer)).toEqual([])
    expect((await adf.readFile(grown.buffer, 'S/b')).equals(payload(120_000, 1))).toBe(true)
  })

  it('does not change the image when a replacement does not fit', async () => {
    let disk = await fresh()
    disk = await adf.writeFile(disk, { name: 'f', data: payload(10, 1) }, { name: 'f', type: 'FILE' })
    const snapshot = Buffer.from(disk)
    await expect(adf.replaceFile!(disk, { name: 'f', path: 'f' }, Buffer.alloc(900_000))).rejects.toThrow(/full/)
    expect(disk.equals(snapshot)).toBe(true)
  })
})

describe('ADF names and disk types', () => {
  const typed = async (dosType: number) => {
    const disk = Buffer.from(await adf.format({ label: 'Types' }))
    disk[3] = dosType
    return disk
  }
  const usedSlots = (disk: Buffer) =>
    Array.from({ length: 72 }, (_, i) => i).filter((i) => disk.readUInt32BE(880 * 512 + 24 + i * 4) !== 0)

  // Slots as amitools 0.10.0 fills them: an independent reference, not computed by our code.
  it.each([
    [1, 'ärger', 1],
    [1, 'Ärger', 33],
    [1, 'Grüße', 62],
    [3, 'ärger', 33],
    [3, 'Grüße', 46],
  ])('DOS\\%i puts "%s" into hash slot %i', async (dosType, name, slot) => {
    const disk = await adf.writeFile(await typed(dosType), { name, data: Buffer.from('x') }, { name, type: 'FILE' })
    expect(usedSlots(disk)).toEqual([slot])
    expect((await adf.readFile(disk, name)).toString()).toBe('x')
  })

  it('treats ä and Ä as different names only on non-international disks', async () => {
    const add = (disk: Buffer, name: string) => adf.writeFile(disk, { name, data: Buffer.from(name) }, { name, type: 'FILE' })
    await expect(add(await add(await typed(1), 'ä'), 'Ä')).resolves.toBeDefined()
    await expect(add(await add(await typed(3), 'ä'), 'Ä')).rejects.toThrow(/already exists/)
  })

  it('refuses to change directory-cache disks', async () => {
    const file = { name: 'a', data: Buffer.from('x') }
    const plain = await adf.writeFile(await typed(1), file, { name: 'a', type: 'FILE' })
    const cached = Buffer.from(plain)
    cached[3] = 5
    await expect(adf.writeFile(cached, { ...file, name: 'b' }, { name: 'b', type: 'FILE' })).rejects.toThrow(/only read/)
    await expect(adf.deleteFile(cached, 'a')).rejects.toThrow(/only read/)
    await expect(adf.replaceFile!(cached, { name: 'a', path: 'a' }, Buffer.from('y'))).rejects.toThrow(/only read/)
    expect((await adf.readFile(cached, 'a')).toString()).toBe('x')
  })
})

describe('ADF input checks', () => {
  it('refuses images that are not AmigaDOS disks', async () => {
    await expect(adf.parse(Buffer.alloc(901120))).rejects.toThrow(/AmigaDOS/)
    await expect(adf.listFiles(Buffer.alloc(100))).rejects.toThrow(/AmigaDOS/)
  })
})
