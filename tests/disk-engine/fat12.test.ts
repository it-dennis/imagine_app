import { describe, it, expect } from 'vitest'
import { getPlugin } from '../../src/main/services/disk-engine'
import { isFatPath, toFatName } from '../../src/shared/fat-names'
import type { DiskFormat } from '../../src/shared/types'

const payload = (n: number, seed: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff))

/**
 * A strict FAT12 checker written from the specification, sharing no code with the plugin: both FATs equal, every
 * chain as long as the size says, no cluster used twice or lost, "." and ".." correct, no duplicate names.
 */
function check(disk: Buffer): string[] {
  const problems: string[] = []
  const bps = disk.readUInt16LE(11)
  const spc = disk[13]
  const reserved = disk.readUInt16LE(14)
  const fats = disk[16]
  const rootEntries = disk.readUInt16LE(17)
  const total = disk.readUInt16LE(19)
  const spf = disk.readUInt16LE(22)
  const rootStart = (reserved + fats * spf) * bps
  const dataStart = rootStart + rootEntries * 32
  const cluster = spc * bps
  const count = Math.floor((total - dataStart / bps) / spc)
  const fat = disk.subarray(reserved * bps, (reserved + spf) * bps)
  for (let i = 1; i < fats; i++) {
    if (!disk.subarray((reserved + i * spf) * bps, (reserved + (i + 1) * spf) * bps).equals(fat)) problems.push('FAT copies differ')
  }
  const next = (c: number) => {
    const o = Math.floor((c * 3) / 2)
    const pair = fat[o] | (fat[o + 1] << 8)
    return c & 1 ? pair >> 4 : pair & 0xfff
  }
  const used = new Set<number>()
  const walk = (start: number, who: string): number[] => {
    const result: number[] = []
    for (let c = start; c < 0xff8; c = next(c)) {
      if (c < 2 || c >= count + 2) { problems.push(`${who}: bad cluster ${c}`); break }
      if (used.has(c)) { problems.push(`${who}: cluster ${c} used twice`); break }
      used.add(c)
      result.push(c)
    }
    return result
  }
  const directory = (data: Buffer, self: number, parent: number, path: string) => {
    const names = new Set<string>()
    let ended = false
    for (let o = 0; o < data.length; o += 32) {
      if (data[o] === 0) { ended = true; continue }
      if (ended) { if (data[o] !== 0xe5) problems.push(`${path}: entry after the end mark`); continue }
      const attr = data[o + 11]
      if (data[o] === 0xe5 || attr & 0x08) continue
      const name = data.toString('latin1', o, o + 11)
      const first = data.readUInt16LE(o + 26)
      const size = data.readUInt32LE(o + 28)
      if (name === '.          ') { if (first !== self) problems.push(`${path}: "." is wrong`); continue }
      if (name === '..         ') { if (first !== parent) problems.push(`${path}: ".." is wrong`); continue }
      if (names.has(name)) problems.push(`${path}: duplicate ${name}`)
      names.add(name)
      if (data.readUInt16LE(o + 24) === 0) problems.push(`${path}/${name}: no date`)
      if (attr & 0x10) {
        const clusters = walk(first, name)
        const content = Buffer.concat(clusters.map((c) => disk.subarray(dataStart + (c - 2) * cluster, dataStart + (c - 1) * cluster)))
        if (content.toString('latin1', 0, 11) !== '.          ' || content.toString('latin1', 32, 43) !== '..         ') problems.push(`${name}: no dot entries`)
        directory(content, first, self, `${path}/${name.trim()}`)
      } else {
        const length = first === 0 ? 0 : walk(first, name).length
        if (length !== Math.ceil(size / cluster)) problems.push(`${name}: ${length} clusters for ${size} bytes`)
      }
    }
  }
  directory(disk.subarray(rootStart, dataStart), 0, 0, '')
  for (let c = 2; c < count + 2; c++) if (next(c) !== 0 && !used.has(c)) problems.push(`lost cluster ${c}`)
  return problems
}

describe('8.3 names', () => {
  it('accepts paths of short names and rejects the rest', () => {
    for (const ok of ['A', 'readme.txt', 'AUTO/START.PRG', 'a/b/c.d']) expect(isFatPath(ok), ok).toBe(true)
    for (const bad of ['', 'toolongname', 'a.text', 'my file', 'ß.txt', 'a.b.c', '.x', 'a/..', 'a*', 'a.', 'name./x']) expect(isFatPath(bad), bad).toBe(false)
  })
  it('suggests a short name for a file from the computer', () => {
    expect(toFatName('readme.txt')).toBe('README.TXT')
    expect(toFatName('My Notes 2026.text')).toBe('MYNOTES2.TEX')
    expect(toFatName('äöü')).toBe('FILE')
  })
})

describe('listed names', () => {
  // saving relies on this: an accepted name shows up as exactly that name in upper case
  it.each(['a', 'a.b', 'x_1.t-t', '{y}.~', 'dir/sub/file.ext', 'e5#.$%&'])('"%s" is listed as typed', async (name) => {
    const st = getPlugin('st')
    const disk = await st.writeFile(await st.format({ label: 'N' }), { name, data: Buffer.from('x') }, { name, type: 'FILE' })
    expect((await st.listFiles(disk)).filter((f) => f.type === 'FILE').map((f) => f.path)).toEqual([name.toUpperCase()])
  })

  it('gives every Atari disk its own serial number', async () => {
    const st = getPlugin('st')
    const serials = new Set<number>()
    for (let i = 0; i < 4; i++) serials.add((await st.format({ label: 'S' })).readUIntLE(8, 3))
    expect(serials.size).toBeGreaterThan(1)
  })
})

describe('volume name', () => {
  it('is in the boot sector of DOS disks as fsck.fat expects, not on the Atari ST', async () => {
    const dos = await getPlugin('img').format({ label: 'my disk' })
    expect([dos[38], dos.toString('ascii', 43, 54), dos.toString('ascii', 54, 62)]).toEqual([0x29, 'MY DISK    ', 'FAT12   '])
    expect((await getPlugin('img').parse(dos)).label).toBe('MY DISK')
    expect((await getPlugin('st').format({ label: 'my disk' }))[38]).toBe(0)
  })
})

// msa is a compressed wrapper: its checker input is the unpacked image, so only st and img are checked directly.
describe.each<DiskFormat>(['st', 'img', 'msa'])('%s folders', (format) => {
  const plugin = getPlugin(format)
  const blank = () => plugin.format({ label: 'FOLDERS' })
  const add = (disk: Buffer, name: string, data: Buffer) => plugin.writeFile(disk, { name, data }, { name, type: 'FILE' })
  const ok = (disk: Buffer) => { if (format !== 'msa') expect(check(disk)).toEqual([]) }

  it('creates folders on demand and reads by path, ignoring case', async () => {
    let disk = await add(await blank(), 'auto/sub/start.prg', payload(5000, 1))
    disk = await add(disk, 'AUTO/OTHER.TXT', payload(0, 2))
    ok(disk)
    expect((await plugin.listFiles(disk)).map((f) => `${f.path}:${f.type}`)).toEqual([
      'AUTO:DIR', 'AUTO/SUB:DIR', 'AUTO/SUB/START.PRG:FILE', 'AUTO/OTHER.TXT:FILE',
    ])
    expect((await plugin.readFile(disk, 'Auto/Sub/Start.Prg')).equals(payload(5000, 1))).toBe(true)
    expect((await plugin.parse(disk)).label).toBe('FOLDERS')
  })

  it('grows a folder beyond one cluster', async () => {
    let disk = await blank()
    for (let i = 0; i < 80; i++) disk = await add(disk, `MANY/F${i}.DAT`, payload(10, i))
    ok(disk)
    expect(await plugin.listFiles(disk)).toHaveLength(81)
    expect((await plugin.readFile(disk, 'MANY/F79.DAT')).equals(payload(10, 79))).toBe(true)
  })

  it('deletes by path only, refuses filled folders and returns all space', async () => {
    const empty = await blank()
    let disk = await add(await add(empty, 'SAME.TXT', payload(100, 1)), 'DIR/SAME.TXT', payload(100, 2))
    await expect(plugin.deleteFile(disk, 'DIR')).rejects.toThrow(/not empty/)
    disk = await plugin.deleteFile(disk, 'SAME.TXT')
    expect((await plugin.readFile(disk, 'DIR/SAME.TXT')).equals(payload(100, 2))).toBe(true)
    disk = await plugin.deleteFile(await plugin.deleteFile(disk, 'DIR/SAME.TXT'), 'DIR')
    ok(disk)
    expect(await plugin.listFiles(disk)).toEqual([])
    expect((await plugin.parse(disk)).freeBytes).toBe((await plugin.parse(empty)).freeBytes)
  })

  it('replaces in a folder, growing and shrinking', async () => {
    let disk = await add(await add(await blank(), 'D/A.BIN', payload(3000, 1)), 'D/B.BIN', payload(100, 2))
    for (const [size, seed] of [[20_000, 3], [1, 4], [0, 5], [700, 6]]) {
      disk = await plugin.replaceFile!(disk, { name: 'A.BIN', path: 'D/A.BIN' }, payload(size, seed))
      ok(disk)
      expect((await plugin.readFile(disk, 'D/A.BIN')).equals(payload(size, seed))).toBe(true)
    }
    expect((await plugin.readFile(disk, 'D/B.BIN')).equals(payload(100, 2))).toBe(true)
  })

  it('rejects duplicates, bad names and files used as folders', async () => {
    const disk = await add(await blank(), 'FILE.TXT', payload(1, 1))
    await expect(add(disk, 'file.txt', payload(1, 1))).rejects.toThrow(/already exists/)
    await expect(add(disk, 'averylongname.txt', payload(1, 1))).rejects.toThrow(/not a valid name/)
    await expect(add(disk, 'FILE.TXT/X', payload(1, 1))).rejects.toThrow(/not a folder/)
  })

  it('leaves the image alone when something does not fit', async () => {
    const disk = await add(await blank(), 'A.BIN', payload(10, 1))
    const copy = Buffer.from(disk)
    await expect(add(disk, 'NEW/BIG.BIN', payload(2_000_000, 1))).rejects.toThrow(/full/)
    await expect(plugin.replaceFile!(disk, { name: 'A.BIN', path: 'A.BIN' }, payload(2_000_000, 1))).rejects.toThrow(/full/)
    expect(disk.equals(copy)).toBe(true)
  })
})
