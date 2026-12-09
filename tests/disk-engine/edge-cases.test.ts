import { describe, it, expect } from 'vitest'
import { getPlugin } from '../../src/main/services/disk-engine'
import type { DiskFormat } from '../../src/shared/types'

const FORMATS: DiskFormat[] = ['d64', 'd71', 'd81', 'st', 'msa', 'adf', 'img']

function payload(size: number, seed = 1): Buffer {
  const buf = Buffer.alloc(size)
  let x = seed
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    buf[i] = x >> 16
  }
  return buf
}

describe.each(FORMATS)('%s damaged images', (format) => {
  const plugin = getPlugin(format)

  async function blank() {
    return plugin.format({ label: 'EDGE' })
  }

  const damaged: [string, () => Promise<Buffer>][] = [
    ['empty', async () => Buffer.alloc(0)],
    ['one byte', async () => Buffer.from([0x42])],
    ['512 zero bytes', async () => Buffer.alloc(512)],
    ['random garbage', async () => payload(5000, 3)],
    ['truncated to half', async () => { const d = await blank(); return d.subarray(0, d.length >> 1) }],
    ['truncated by one byte', async () => { const d = await blank(); return d.subarray(0, d.length - 1) }],
    ['first sector only', async () => { const d = await blank(); return d.subarray(0, 512) }],
    ['all zero, right size', async () => Buffer.alloc((await blank()).length)],
    ['all 0xFF, right size', async () => Buffer.alloc((await blank()).length, 0xff)],
  ]

  it.each(damaged)('%s: parse/list either work or throw a clear Error, never hang or crash', async (_n, make) => {
    const bad = await make()
    for (const op of [
      () => plugin.parse(bad),
      () => plugin.listFiles(bad),
      () => plugin.readFile(bad, 'X'),
      () => plugin.deleteFile(bad, 'X'),
      () => plugin.writeFile(bad, { name: 'X', data: Buffer.from('hi') }, { name: 'X', type: 'PRG' }),
    ]) {
      try {
        await op()
      } catch (e) {
        expect(e).toBeInstanceOf(Error)
        expect((e as Error).message.length).toBeGreaterThan(0)
        expect(e).not.toBeInstanceOf(RangeError) // raw Buffer out-of-range is not a user-facing message
        expect(e).not.toBeInstanceOf(TypeError)
      }
    }
  })

  it('refuses an empty image and a truncated one instead of showing an empty disk', async () => {
    await expect(plugin.parse(Buffer.alloc(0))).rejects.toThrow()
    await expect(plugin.listFiles(Buffer.alloc(0))).rejects.toThrow()
    const full = await blank()
    const cut = full.subarray(0, full.length - 1000)
    await expect(plugin.parse(cut)).rejects.toThrow()
    await expect(plugin.writeFile(cut, { name: 'X', data: Buffer.from('hi') }, { name: 'X', type: 'PRG' })).rejects.toThrow()
  })

  it('a failed write leaves the input buffer untouched', async () => {
    const disk = await blank()
    const copy = Buffer.from(disk)
    const { capacityBytes } = await plugin.parse(disk)
    await expect(
      plugin.writeFile(disk, { name: 'HUGE', data: payload(capacityBytes + 1) }, { name: 'HUGE', type: 'PRG' }),
    ).rejects.toThrow()
    expect(disk.equals(copy)).toBe(true)
  })
})

describe.each(FORMATS)('%s name handling', (format) => {
  const plugin = getPlugin(format)
  const write = (d: Buffer, name: string, data: Buffer) =>
    plugin.writeFile(d, { name, data }, { name, type: 'PRG' })

  it('reading or deleting a missing file throws', async () => {
    const disk = await plugin.format({ label: 'EDGE' })
    await expect(plugin.readFile(disk, 'NOPE')).rejects.toThrow()
    await expect(plugin.deleteFile(disk, 'NOPE')).rejects.toThrow()
  })

  it('writing the same name twice never corrupts the disk', async () => {
    let disk = await plugin.format({ label: 'EDGE' })
    const one = payload(300, 1)
    const two = payload(700, 2)
    disk = await write(disk, 'SAME', one)
    let second: Buffer | undefined
    try {
      second = await write(disk, 'SAME', two)
    } catch (e) {
      expect(e).toBeInstanceOf(Error) // refusing a duplicate is fine
    }
    const after = second ?? disk
    const list = await plugin.listFiles(after)
    const same = list.filter((f) => f.name.toUpperCase() === 'SAME')
    expect(same.length).toBeGreaterThanOrEqual(1)
    expect(same.length).toBeLessThanOrEqual(2)
    // Whatever happened, the first file must still be intact and the listing readable.
    for (const f of list) await plugin.readFile(after, f.path ?? f.name)
    if (!second) expect((await plugin.readFile(after, 'SAME')).equals(one)).toBe(true)
  })

  it('zero-byte files survive a roundtrip', async () => {
    let disk = await plugin.format({ label: 'EDGE' })
    disk = await write(disk, 'EMPTY', Buffer.alloc(0))
    expect((await plugin.readFile(disk, 'EMPTY')).length).toBe(0)
    disk = await plugin.deleteFile(disk, 'EMPTY')
    expect(await plugin.listFiles(disk)).toHaveLength(0)
  })

  it('case-insensitive names and odd characters do not break listing', async () => {
    let disk = await plugin.format({ label: 'EdGe' })
    for (const name of ['lower', 'ÄÖÜ', 'A B', 'x'.repeat(40), 'dot.name.ext']) {
      try {
        disk = await write(disk, name, payload(50, name.length))
      } catch (e) {
        expect(e).toBeInstanceOf(Error)
      }
    }
    const list = await plugin.listFiles(disk)
    for (const f of list) await plugin.readFile(disk, f.path ?? f.name)
  })

  it('fills the disk with many small files until it is full, then reports it', async () => {
    let disk = await plugin.format({ label: 'EDGE' })
    let written = 0
    let failure: unknown
    for (let i = 0; i < 400 && !failure; i++) {
      try {
        disk = await write(disk, `F${i}`, payload(100, i))
        written++
      } catch (e) {
        failure = e
      }
    }
    expect(written).toBeGreaterThan(10)
    if (failure) expect(failure).toBeInstanceOf(Error)
    const list = await plugin.listFiles(disk)
    expect(list.length).toBe(written)
    for (const f of list) expect((await plugin.readFile(disk, f.path ?? f.name)).length).toBe(100)
  })
})

describe('iso9660 damaged images', () => {
  const plugin = getPlugin('iso')

  it('refuses empty, tiny and signature-less files with a clear message', async () => {
    for (const bad of [Buffer.alloc(0), Buffer.from('nope'), Buffer.alloc(40_000), payload(40_000, 5)]) {
      await expect(plugin.parse(bad)).rejects.toThrow(/ISO|empty/i)
      await expect(plugin.listFiles(bad)).rejects.toThrow(/ISO|empty/i)
      await expect(plugin.readFile(bad, 'X')).rejects.toThrow(/ISO|empty/i)
    }
  })

  it('survives a folder that links back to its parent, and a cut-off image', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('fs/promises')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { buildIso9660 } = await import('../../src/main/services/disk-engine/iso-writer')
    const dir = await mkdtemp(join(tmpdir(), 'imagine-iso-edge-'))
    try {
      await mkdir(join(dir, 'sub'))
      await writeFile(join(dir, 'sub', 'a.txt'), 'a')
      await writeFile(join(dir, 'b.txt'), 'b'.repeat(5000))
      const iso = await buildIso9660(dir, 'LOOP')
      const pvd = 16 * 2048
      const rootExtent = iso.readUInt32LE(pvd + 156 + 2)
      // find the SUB record in the root directory and point it at the root itself
      let p = rootExtent * 2048
      while (iso[p] !== 0) {
        if (iso.toString('ascii', p + 33, p + 33 + iso[p + 32]).toUpperCase() === 'SUB') iso.writeUInt32LE(rootExtent, p + 2)
        p += iso[p]
      }
      const files = await plugin.listFiles(iso)
      expect(files.length).toBeLessThan(10) // finished, no endless recursion

      const intact = await buildIso9660(dir, 'CUT')
      const cut = intact.subarray(0, (intact.readUInt32LE(pvd + 156 + 2) + 1) * 2048) // the directory is there, the file data is not
      const list = await plugin.listFiles(cut)
      expect(list.length).toBeGreaterThan(0)
      await expect(plugin.readFile(cut, 'B.TXT')).rejects.toThrow(/incomplete/i)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
