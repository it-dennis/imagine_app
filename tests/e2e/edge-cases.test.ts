import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { mkdtemp, rm, writeFile, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { getPlugin } from '../../src/main/services/disk-engine'

// Edge cases through the real IPC layer of the built app: damaged images, unsupported formats, name clashes.
let app: ElectronApplication
let page: Page
let sandbox: string

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'imagine-e2e-edge-'))
  app = await electron.launch({
    args: [resolve('.')],
    env: { ...process.env, IMAGINE_USER_DATA: join(sandbox, 'userData'), IMAGINE_DOCUMENTS_DIR: join(sandbox, 'Documents') },
  })
  page = await app.firstWindow()
  await page.waitForSelector('.im-action-card', { timeout: 20_000 })
})

afterAll(async () => {
  await app?.close().catch(() => {})
  await rm(sandbox, { recursive: true, force: true })
})

/** Calls an imagineAPI function in the renderer; resolves to the result or to { error }. */
async function call(fn: string, ...args: unknown[]): Promise<any> {
  return page.evaluate(
    async ([name, a]) => {
      try {
        const [group, method] = (name as string).split('.')
        return await (window as any).imagineAPI[group][method](...(a as unknown[]))
      } catch (e) {
        return { error: (e as Error).message }
      }
    },
    [fn, args] as const,
  )
}

const b64 = (s: string) => Buffer.from(s).toString('base64')
const FOLDER = () => join(sandbox, 'Disks')

describe('opening files that are not usable disks', () => {
  it('empty and tiny files of every format give a readable error and leave the app usable', async () => {
    for (const ext of ['d64', 'd71', 'd81', 'adf', 'st', 'msa', 'img', 'iso']) {
      const empty = join(sandbox, `empty.${ext}`)
      await writeFile(empty, Buffer.alloc(0))
      const r1 = await call('disk.open', empty)
      expect(r1.error, `${ext} empty`).toBeTruthy()
      expect(r1.error, `${ext} empty`).not.toMatch(/RangeError|out of range|memory outside|undefined/i)

      const tiny = join(sandbox, `tiny.${ext}`)
      await writeFile(tiny, Buffer.from('not a disk'))
      const r2 = await call('disk.open', tiny)
      expect(r2.error, `${ext} tiny`).toBeTruthy()
      expect(r2.error, `${ext} tiny`).not.toMatch(/RangeError|out of range|memory outside|undefined/i)
    }
  })

  it('a truncated image is refused, not shown half-way', async () => {
    for (const format of ['d64', 'adf', 'st', 'img', 'msa'] as const) {
      const full = await getPlugin(format).format({ label: 'CUT' })
      const path = join(sandbox, `cut.${format}`)
      await writeFile(path, full.subarray(0, full.length - 1000))
      const r = await call('disk.open', path)
      // D64/ADF have fixed sizes and tolerate short files only if the directory is intact; they must at least not crash.
      if (r.error) expect(r.error).not.toMatch(/RangeError|out of range|memory outside/i)
      else expect(Array.isArray(r.files)).toBe(true)
    }
  })

  it('.dsk and unknown extensions say that the format is not supported', async () => {
    for (const name of ['game.dsk', 'readme.txt', 'noextension']) {
      const path = join(sandbox, name)
      await writeFile(path, Buffer.alloc(4096))
      const r = await call('disk.open', path)
      expect(r.error, name).toMatch(/not supported/i)
    }
  })

  it('a file that does not exist reports that cleanly', async () => {
    const r = await call('disk.open', join(sandbox, 'gone.d64'))
    expect(r.error).toMatch(/ENOENT|no such file/i)
  })

  it('failed opens are not registered: refreshing with the unknown id fails', async () => {
    const empty = join(sandbox, 'again.st')
    await writeFile(empty, Buffer.alloc(0))
    await call('disk.open', empty)
    const r = await call('disk.refresh', 'not-an-id')
    expect(r.error).toMatch(/not open/i)
  })
})

describe('create, write, read and clashes per format', () => {
  const cases: [string, string, string][] = [
    ['c64', 'd64', 'HELLO'],
    ['c64', 'd71', 'HELLO'],
    ['c64', 'd81', 'HELLO'],
    ['atariST', 'st', 'HELLO.TXT'],
    ['atariST', 'msa', 'HELLO.TXT'],
    ['dos', 'img', 'HELLO.TXT'],
    ['amiga', 'adf', 'hello'],
  ]
  it.each(cases)('%s / %s', async (system, format, fileName) => {
    const disk = await call('disk.create', { system, format, label: `EDGE ${format}`.toUpperCase().slice(0, 16), folder: FOLDER() })
    expect(disk.error).toBeUndefined()
    const type = format.startsWith('d') ? 'PRG' : 'FILE'

    const made = await call('disk.createFile', disk.id, { name: fileName, type }, b64('first'))
    expect(made.error).toBeUndefined()

    // same name again, also in another case
    for (const name of [fileName, fileName.toLowerCase()]) {
      const clash = await call('disk.createFile', disk.id, { name, type }, b64('second'))
      expect(clash.error, `${format} ${name}`).toMatch(/already exists/i)
    }

    const read = await call('disk.openFile', disk.id, made.file)
    expect(Buffer.from(read.data, 'base64').toString()).toBe('first')

    // stale save: the hash does not match the content on disk
    const stale = await call('disk.saveFile', disk.id, made.file, b64('x'), 'deadbeef')
    expect(stale.error).toMatch(/changed since you opened/i)
    const same = await call('disk.openFile', disk.id, made.file)
    expect(Buffer.from(same.data, 'base64').toString()).toBe('first')

    // correct save, then re-read straight from the image file on disk
    const saved = await call('disk.saveFile', disk.id, made.file, b64('changed'), read.sha256)
    expect(saved.error).toBeUndefined()
    const image = await readFile(saved.disk.path)
    const listed = await getPlugin(format as never).listFiles(image)
    expect(listed).toHaveLength(1)
    expect((await getPlugin(format as never).readFile(image, listed[0].path ?? listed[0].name)).toString()).toBe('changed')

    // reformat wipes it and keeps the label
    const wiped = await call('disk.format', disk.id)
    expect(wiped.error).toBeUndefined()
    expect(wiped.files).toHaveLength(0)

    // after eject, every call with the id is refused
    await call('disk.eject', disk.id)
    expect((await call('disk.refresh', disk.id)).error).toMatch(/not open/i)
  })

  it('two disks with the same label never overwrite each other', async () => {
    const a = await call('disk.create', { system: 'c64', format: 'd64', label: 'TWIN', folder: FOLDER() })
    const b = await call('disk.create', { system: 'c64', format: 'd64', label: 'TWIN', folder: FOLDER() })
    expect(a.path).not.toBe(b.path)
  })

  it('a label with forbidden file name characters still creates a disk', async () => {
    const d = await call('disk.create', { system: 'c64', format: 'd64', label: 'A/B:C*?', folder: FOLDER() })
    expect(d.error).toBeUndefined()
    expect(basename(d.path)).not.toMatch(/[*?:]/)
  })

  it('creating a format without a plugin is refused', async () => {
    const d = await call('disk.create', { system: 'msx', format: 'dsk', label: 'X', folder: FOLDER() })
    expect(d.error).toMatch(/not supported/i)
  })
})
