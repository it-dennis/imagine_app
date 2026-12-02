// Creates the FAT12 reference images in tests/fixtures/oracle with mkfs.fat and mtools, implementations
// independent of ours, inside a throwaway Linux container (needs Docker). Run: node scripts/gen-fat-fixtures.mjs
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const out = resolve('tests/fixtures/oracle')
const work = mkdtempSync(join(tmpdir(), 'imagine-fat-'))

// Keep in step with tests/oracle/fat.oracle.test.ts.
const payload = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff))
const files = [
  ['ROOT.BIN', payload(3000, 1)],
  ['A very long file name.text', payload(1500, 2)],
  ['Dir/Sub/deep.bin', payload(5000, 3)],
  ...Array.from({ length: 40 }, (_, i) => [`MANY/G${i}.DAT`, payload(10, i)]),
]

try {
  const script = ['set -e', 'apk add --no-cache mtools dosfstools >/dev/null']
  files.forEach(([, data], i) => writeFileSync(join(work, `src${i}`), data))
  for (const kb of [720, 1440]) {
    const image = `fat-${kb}.img`
    script.push(`mkfs.fat -C -n ORACLE ${image} ${kb} >/dev/null`)
    for (const dir of ['Dir', 'Dir/Sub', 'MANY']) script.push(`mmd -i ${image} '::${dir}'`)
    files.forEach(([path], i) => script.push(`mcopy -i ${image} src${i} '::${path}'`))
    script.push(`fsck.fat -n ${image}`)
  }
  writeFileSync(join(work, 'make.sh'), script.join('\n') + '\n')
  execFileSync('docker', ['run', '--rm', '-v', `${work}:/w`, '-w', '/w', 'alpine:3', 'sh', 'make.sh'], { stdio: 'inherit' })
  for (const kb of [720, 1440]) {
    writeFileSync(join(out, `fat-${kb}.img.gz`), gzipSync(readFileSync(join(work, `fat-${kb}.img`))))
    console.log(`wrote fat-${kb}.img.gz`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
