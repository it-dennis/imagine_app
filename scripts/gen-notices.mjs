// Writes THIRD-PARTY-NOTICES.txt: every runtime dependency (the transitive closure of "dependencies")
// with its licence and the full licence text shipped in its package. Run: node scripts/gen-notices.mjs
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const rootPkg = readJson(join(root, 'package.json'))

/** Finds a package the way Node does: in node_modules next to the requiring package, then upwards. */
function locate(name, fromDir) {
  let dir = fromDir
  for (;;) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

const found = new Map()
function visit(name, fromDir) {
  const dir = locate(name, fromDir)
  if (!dir) throw new Error(`Dependency "${name}" is not installed; run npm install first.`)
  const pkg = readJson(join(dir, 'package.json'))
  const key = `${pkg.name}@${pkg.version}`
  if (found.has(key)) return
  found.set(key, { pkg, dir })
  for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir)
}
for (const dep of Object.keys(rootPkg.dependencies)) visit(dep, root)

const licenceText = (dir) => {
  const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.(md|txt))?$/i.test(f))
  return file ? readFileSync(join(dir, file), 'utf8').trim() : null
}
const licenceName = (pkg) => (typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'UNKNOWN')
const holder = (pkg) => (typeof pkg.author === 'string' ? pkg.author : pkg.author?.name ?? '')

/** Packages that declare MIT but ship no licence file get the standard MIT text with their declared author. */
const MIT = (who) => `(The package ships no licence file; it declares the MIT licence. Standard text:)

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`

const entries = [...found.values()].sort((a, b) => a.pkg.name.localeCompare(b.pkg.name))
const missing = entries.filter((e) => !licenceText(e.dir) && licenceName(e.pkg) !== 'MIT')
const bar = '='.repeat(78)

let out = `Imagine - third-party notices
${bar}

Imagine itself is free software under the GNU General Public License, version 3 or
(at your option) any later version (see the file LICENSE).

The application contains the following third-party software and fonts. Their
licences require that the notices below stay with copies of the program.
Electron and Chromium bring their own notices (LICENSE, LICENSES.chromium.html)
in the program folder.

Components: ${entries.length}
`
for (const { pkg, dir } of entries) {
  out += `\n${bar}\n${pkg.name} ${pkg.version}\nLicence: ${licenceName(pkg)}${holder(pkg) ? `\nAuthor: ${holder(pkg)}` : ''}${pkg.homepage ? `\nHomepage: ${pkg.homepage}` : ''}\n${'-'.repeat(78)}\n`
  out += (licenceText(dir) ?? (licenceName(pkg) === 'MIT' ? MIT(holder(pkg).replace(/\s*<.*>/, '') || pkg.name) : `(The package ships no licence file; it declares ${licenceName(pkg)}.)`)) + '\n'
}
writeFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), out.replace(/\r\n/g, '\n'))

const kinds = {}
for (const { pkg } of entries) kinds[licenceName(pkg)] = (kinds[licenceName(pkg)] ?? 0) + 1
console.log(`${entries.length} packages`, kinds)
if (missing.length) console.log('without licence file:', missing.map((e) => e.pkg.name).join(', '))
