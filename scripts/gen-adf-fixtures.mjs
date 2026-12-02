// Creates the ADF reference images in tests/fixtures/oracle with amitools (pip install amitools), an
// implementation independent of ours. Run: node scripts/gen-adf-fixtures.mjs
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const out = resolve('tests/fixtures/oracle')
const work = mkdtempSync(join(tmpdir(), 'imagine-adf-'))
// -I and the empty working folder keep Python from importing anything lying around.
const xdf = (...args) =>
  execFileSync('python', ['-I', '-X', 'utf8', '-m', 'amitools.tools.xdftool', ...args], { cwd: work })

// Keep in step with tests/oracle/adf.oracle.test.ts.
const payload = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff))
const files = [
  ['S/Startup-Sequence', payload(20, 1)],
  ['Dir/ext.bin', payload(40_000, 2)],
  ['Ärger', payload(600, 3)],
]

try {
  for (const [name, dosType] of [['adf-dos0', 'DOS0'], ['adf-dos3', 'DOS3']]) {
    const image = `${name}.adf`
    xdf('-f', image, 'create', '+', 'format', 'Oracle', dosType)
    for (const dir of ['S', 'Dir']) xdf(image, 'makedir', dir)
    files.forEach(([path, data], i) => {
      writeFileSync(join(work, `src${i}`), data)
      xdf(image, 'write', `src${i}`, path)
    })
    writeFileSync(join(out, `${image}.gz`), gzipSync(readFileSync(join(work, image))))
    console.log(`wrote ${image}.gz`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
