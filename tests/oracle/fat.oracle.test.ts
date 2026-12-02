import { describe, it, expect } from 'vitest'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { gunzipSync } from 'zlib'
import { getPlugin } from '../../src/main/services/disk-engine'

// Images made by mkfs.fat and mtools (scripts/gen-fat-fixtures.mjs), independent implementations of FAT12.
const payload = (n: number, seed: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff))
const fixture = async (kb: number) => gunzipSync(await readFile(join(__dirname, `../fixtures/oracle/fat-${kb}.img.gz`)))

describe.each([720, 1440])('image made by mkfs.fat and mtools: %i KB', (kb) => {
  const fat = getPlugin(kb === 720 ? 'st' : 'img')

  it('is listed and read byte-exact, long names under their short name', async () => {
    const disk = await fixture(kb)
    expect((await fat.parse(disk)).label).toBe('ORACLE')
    const files = (await fat.listFiles(disk)).filter((f) => f.type === 'FILE').map((f) => f.path!)
    expect(files).toHaveLength(43)
    const long = files.find((p) => p.includes('~'))!
    expect((await fat.readFile(disk, long)).equals(payload(1500, 2))).toBe(true)
    expect((await fat.readFile(disk, 'ROOT.BIN')).equals(payload(3000, 1))).toBe(true)
    expect((await fat.readFile(disk, 'DIR/SUB/DEEP.BIN')).equals(payload(5000, 3))).toBe(true)
    expect((await fat.readFile(disk, 'MANY/G39.DAT')).equals(payload(10, 39))).toBe(true)
  })

  it('deleting a long-named file removes its long name too and returns the space', async () => {
    const disk = await fixture(kb)
    const long = (await fat.listFiles(disk)).find((f) => f.name.includes('~'))!
    const after = await fat.deleteFile(disk, long.path!)
    // long-name slots hold UTF-16 text; none may remain marked as in use
    const live = []
    for (let o = 0; o < after.length - 32; o += 32) if (after[o + 11] === 0x0f && after[o] !== 0xe5 && after[o + 1] === 0x41) live.push(o)
    expect(live).toEqual([])
    expect((await fat.parse(after)).freeBytes).toBeGreaterThan((await fat.parse(disk)).freeBytes)
  })
})
