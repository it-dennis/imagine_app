import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { gunzipSync } from 'zlib'
import { getPlugin } from '../../src/main/services/disk-engine'

// amitools is an independent implementation of the Amiga filesystem. The images it made are checked in
// (scripts/gen-adf-fixtures.mjs), so reading them needs no Python; judging our images does and is skipped without it.
const adf = getPlugin('adf')
const payload = (n: number, seed: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff))
const FILES: [string, Buffer][] = [
  ['S/Startup-Sequence', payload(20, 1)],
  ['Dir/ext.bin', payload(40_000, 2)],
  ['Ärger', payload(600, 3)],
]
const fixture = async (name: string) => gunzipSync(await readFile(join(__dirname, '../fixtures/oracle', `${name}.adf.gz`)))

describe.each(['adf-dos0', 'adf-dos3'])('image made by amitools: %s', (name) => {
  it('is listed and read byte-exact', async () => {
    const disk = await fixture(name)
    expect((await adf.parse(disk)).label).toBe('Oracle')
    const paths = (await adf.listFiles(disk)).map((f) => f.path)
    expect(paths.sort()).toEqual(['Dir', 'Dir/ext.bin', 'S', 'S/Startup-Sequence', 'Ärger'].sort())
    for (const [path, data] of FILES) expect((await adf.readFile(disk, path)).equals(data), path).toBe(true)
  })

  it('can be changed and still read', async () => {
    let disk = await adf.replaceFile!(await fixture(name), { name: 'ext.bin', path: 'Dir/ext.bin' }, payload(90_000, 4))
    disk = await adf.deleteFile(disk, 'Ärger')
    expect((await adf.readFile(disk, 'Dir/ext.bin')).equals(payload(90_000, 4))).toBe(true)
    expect((await adf.readFile(disk, 'S/Startup-Sequence')).equals(FILES[0][1])).toBe(true)
  })
})

const python = (args: string[], cwd: string) => spawnSync('python', ['-I', '-X', 'utf8', ...args], { cwd, encoding: 'utf8' })
const hasAmitools = python(['-c', 'import amitools'], tmpdir()).status === 0

describe.skipIf(!hasAmitools)('xdfscan judges our images', () => {
  it('finds nothing wrong after writing, replacing and deleting', async () => {
    let disk = await adf.format({ label: 'Judged' })
    for (const [path, data] of FILES) disk = await adf.writeFile(disk, { name: path, data }, { name: path, type: 'FILE' })
    disk = await adf.writeFile(disk, { name: 'Grüße', data: payload(5, 5) }, { name: 'Grüße', type: 'FILE' })
    disk = await adf.replaceFile!(disk, { name: 'ext.bin', path: 'Dir/ext.bin' }, payload(37_377, 6))
    disk = await adf.deleteFile(disk, 'S/Startup-Sequence')

    const dir = await mkdtemp(join(tmpdir(), 'imagine-adf-'))
    try {
      await writeFile(join(dir, 'ours.adf'), disk)
      const r = python(['-m', 'amitools.tools.xdfscan', '-v', 'ours.adf'], dir)
      const report = r.stdout + r.stderr
      // The exit status is 0 even for a broken image, so the report decides.
      expect(report).toMatch(/\bok\b/)
      expect(report).not.toMatch(/NOK|ERROR|WARN/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
