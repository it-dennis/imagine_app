import { describe, it, expect, afterEach } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

// Step 1 of the IDE plan: detect VICE, otherwise point to the download page. IMAGINE_EMU_ROOTS replaces the search
// locations and the PATH, so these runs behave the same on a machine with or without a real VICE.
const exe = process.platform === 'win32' ? 'x64sc.exe' : 'x64sc'
let app: ElectronApplication | undefined
let sandbox: string | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
  if (sandbox) await rm(sandbox, { recursive: true, force: true })
})

async function launch(opts: { roots: string[]; prefs?: Record<string, unknown> }): Promise<{ page: Page; userData: string }> {
  sandbox = await mkdtemp(join(tmpdir(), 'imagine-vice-e2e-'))
  const userData = join(sandbox, 'userData')
  if (opts.prefs) {
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'prefs.json'), JSON.stringify(opts.prefs))
  }
  app = await electron.launch({
    args: [resolve('.')],
    env: {
      ...process.env,
      IMAGINE_USER_DATA: userData,
      IMAGINE_DOCUMENTS_DIR: join(sandbox, 'Documents'),
      IMAGINE_EMU_ROOTS: opts.roots.join(process.platform === 'win32' ? ';' : ':'),
    },
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.im-action-card', { timeout: 20_000 })
  return { page, userData }
}

/** Polls until `read` returns the wanted value (prefs.json is written a moment after the UI reacts). */
async function until<T>(read: () => Promise<T>, want: T): Promise<void> {
  let last: T | undefined
  for (let i = 0; i < 50; i++) {
    try { last = await read() } catch { last = undefined }
    if (last === want) return
    await new Promise((r) => setTimeout(r, 100))
  }
  expect(last).toBe(want)
}

const savedVicePath = (userData: string) => async () => JSON.parse(await readFile(join(userData, 'prefs.json'), 'utf-8')).vicePath as string

async function fakeVice(): Promise<{ root: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), 'imagine-fake-vice-root-'))
  const dir = join(root, 'GTK3VICE-3.10-win64', 'bin')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, exe), '')
  return { root, path: join(dir, exe) }
}

async function openEmulatorSettings(page: Page): Promise<void> {
  await app!.evaluate(({ Menu }) => {
    const tools = Menu.getApplicationMenu()!.items.find((i) => i.submenu?.items.some((s) => s.accelerator === 'CmdOrCtrl+,'))!
    tools.submenu!.items.find((s) => s.accelerator === 'CmdOrCtrl+,')!.click()
  })
  await page.locator('.im-list-item', { hasText: /Emulator/ }).click()
}

describe('VICE check at startup', () => {
  it('without VICE: shows a hint and the button opens only the official download page', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'imagine-empty-root-'))
    try {
      const { page } = await launch({ roots: [empty] })
      const toast = page.locator('.im-toast', { hasText: 'VICE nicht gefunden' })
      await toast.waitFor({ timeout: 10_000 })
      await page.screenshot({ path: join(tmpdir(), 'imagine-vice-missing.png') })

      await app!.evaluate(({ shell }) => {
        const g = globalThis as unknown as { __opened: string[] }
        g.__opened = []
        shell.openExternal = async (url: string) => { g.__opened.push(url) }
      })
      await toast.getByRole('button', { name: 'VICE herunterladen' }).click()
      const opened = await app!.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
      expect(opened).toEqual(['https://vice-emu.sourceforge.io/#download'])

      // the same hint, with the same button, in Settings -> Emulator
      await openEmulatorSettings(page)
      expect(await page.getByTestId('vice-status').textContent()).toContain('nicht gefunden')
      await page.screenshot({ path: join(tmpdir(), 'imagine-vice-settings-missing.png') })
    } finally {
      await rm(empty, { recursive: true, force: true })
    }
  })

  it('with an installed VICE: sets the path by itself and stays quiet', async () => {
    const vice = await fakeVice()
    try {
      const { page, userData } = await launch({ roots: [vice.root] })
      await openEmulatorSettings(page)
      await page.getByTestId('vice-status').waitFor()
      expect(await page.getByTestId('vice-status').textContent()).toContain('gefunden – bereit')
      expect(await page.locator('.im-toast', { hasText: 'VICE nicht gefunden' }).count()).toBe(0)
      expect(await page.locator('input.im-input').first().inputValue()).toBe(vice.path)
      // persisted in prefs.json too, not only in the renderer
      await until(savedVicePath(userData), vice.path)
      await page.screenshot({ path: join(tmpdir(), 'imagine-vice-settings-found.png') })
    } finally {
      await rm(vice.root, { recursive: true, force: true })
    }
  })

  it('with a stale saved path: swaps it for the installed VICE', async () => {
    const vice = await fakeVice()
    try {
      const { page, userData } = await launch({
        roots: [vice.root],
        prefs: { language: 'de', vicePath: join(vice.root, 'uninstalled', exe) },
      })
      await until(savedVicePath(userData), vice.path)
      expect(await page.locator('.im-toast', { hasText: 'VICE nicht gefunden' }).count()).toBe(0)
    } finally {
      await rm(vice.root, { recursive: true, force: true })
    }
  })
})
