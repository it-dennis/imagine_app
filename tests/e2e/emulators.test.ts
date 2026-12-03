import { describe, it, expect, afterEach, vi } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

// Finding emulators, naming the missing one, and letting the user choose. IMAGINE_EMU_ROOTS replaces the search
// locations and the PATH, so these runs behave the same on a machine with or without real emulators.
const SHOTS = process.env['E2E_SHOTS'] ?? join(tmpdir(), 'imagine-e2e-shots')
const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name)
let app: ElectronApplication | undefined
const made: string[] = []

afterEach(async () => {
  await app?.close()
  app = undefined
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true })
})

type Install = 'vice' | 'denise' | 'hatari'
const FILES: Record<Install, string[]> = {
  vice: ['GTK3VICE-3.10-win64', 'bin', exe('x64sc')],
  denise: ['denise_win64_v2.9', exe('denise')],
  hatari: ['hatari-2.6.1', exe('hatari')],
}

/** A folder with empty stand-in executables: enough to be detected, not enough to start. */
async function installs(...ids: Install[]): Promise<{ root: string; path: Record<Install, string> }> {
  const root = await mkdtemp(join(tmpdir(), 'imagine-emu-root-'))
  made.push(root)
  const path = {} as Record<Install, string>
  for (const id of ids) {
    path[id] = join(root, ...FILES[id])
    await mkdir(join(root, ...FILES[id].slice(0, -1)), { recursive: true })
    await writeFile(path[id], '')
  }
  return { root, path }
}

async function launch(root: string, prefs?: Record<string, unknown>): Promise<{ page: Page; savedPrefs: () => Promise<Record<string, any>> }> {
  const sandbox = await mkdtemp(join(tmpdir(), 'imagine-emu-e2e-'))
  made.push(sandbox)
  await mkdir(SHOTS, { recursive: true })
  const userData = join(sandbox, 'userData')
  if (prefs) {
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'prefs.json'), JSON.stringify(prefs))
  }
  app = await electron.launch({
    args: [resolve('.')],
    env: { ...process.env, IMAGINE_USER_DATA: userData, IMAGINE_DOCUMENTS_DIR: join(sandbox, 'Documents'), IMAGINE_EMU_ROOTS: root },
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.im-action-card', { timeout: 20_000 })
  return { page, savedPrefs: async () => JSON.parse(await readFile(join(userData, 'prefs.json'), 'utf-8')) }
}

const eventually = (check: () => Promise<void> | void) => vi.waitFor(check, { timeout: 10_000 })

async function createDisk(page: Page, system: string, label: string): Promise<void> {
  const primary = page.locator('.im-dialog-footer .im-btn--primary')
  await page.locator('.im-action-card').first().click()
  await page.getByText(system, { exact: true }).click()
  await primary.click()
  await primary.click()
  await page.locator('input.im-input[placeholder="UNTITLED"]').fill(label)
  await primary.click()
  await page.locator('.im-sidebar .im-list-item.active', { hasText: label }).waitFor()
  await page.locator('.im-dialog').waitFor({ state: 'detached' })
}

const startWithDisk = (page: Page) => page.locator('button[title="Emulator mit geladener Disk öffnen"]').click()

async function openEmulatorSettings(page: Page): Promise<void> {
  await app!.evaluate(({ Menu }) => {
    const tools = Menu.getApplicationMenu()!.items.find((i) => i.submenu?.items.some((s) => s.accelerator === 'CmdOrCtrl+,'))!
    tools.submenu!.items.find((s) => s.accelerator === 'CmdOrCtrl+,')!.click()
  })
  await page.locator('.im-list-item', { hasText: /Emulator/ }).click()
}

/** Records what the app asks to start instead of spawning anything. */
async function recordLaunches(): Promise<() => Promise<{ emulator: string; system: string }[]>> {
  await app!.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __launches: unknown[] }
    g.__launches = []
    ipcMain.removeHandler('emu:launch')
    ipcMain.handle('emu:launch', (_e, opts) => {
      g.__launches.push({ emulator: opts.emulator, system: opts.system })
      return { emulator: opts.emulator, path: '', skipped: [] }
    })
  })
  return () => app!.evaluate(() => (globalThis as unknown as { __launches: { emulator: string; system: string }[] }).__launches)
}

describe('emulators (built app)', () => {
  it('nothing installed: says so and offers only the official download pages', async () => {
    const { root } = await installs()
    const { page } = await launch(root)
    const toast = page.locator('.im-toast', { hasText: 'Kein Emulator gefunden' })
    await toast.waitFor({ timeout: 10_000 })
    await page.screenshot({ path: join(SHOTS, 'e1-no-emulator.png') })

    await app!.evaluate(({ shell }) => {
      const g = globalThis as unknown as { __opened: string[] }
      g.__opened = []
      shell.openExternal = async (url: string) => { g.__opened.push(url) }
    })
    for (const name of ['VICE', 'Denise', 'Hatari']) await toast.getByRole('button', { name: `${name} herunterladen` }).click()
    await eventually(async () => {
      expect(await app!.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual([
        'https://vice-emu.sourceforge.io/#download',
        'https://sourceforge.net/projects/deniseemu/files/',
        'https://www.hatari-emu.org/download.html',
      ])
    })

    await openEmulatorSettings(page)
    for (const id of ['vice', 'denise', 'hatari']) {
      expect(await page.getByTestId(`emu-status-${id}`).textContent()).toContain('nicht gefunden')
    }
  })

  it('Denise only: no VICE nagging, C64 starts in Denise without asking', async () => {
    const { root, path } = await installs('denise')
    const { page, savedPrefs } = await launch(root)
    await eventually(async () => expect((await savedPrefs()).denisePath).toBe(path.denise))
    await createDisk(page, 'Commodore 64', 'DONLY')
    expect(await page.locator('.im-toast', { hasText: /VICE|Kein Emulator/ }).count()).toBe(0)

    const launches = await recordLaunches()
    await startWithDisk(page)
    await eventually(async () => expect(await launches()).toEqual([{ emulator: 'denise', system: 'c64' }]))
    expect(await page.getByTestId('emulator-chooser').count()).toBe(0)

    // the menu entry reports what it found
    await app!.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.label === 'Emulatoren automatisch suchen')
      item!.click()
    })
    await page.locator('.im-toast', { hasText: 'Gefunden: Denise' }).waitFor()
  })

  it('Denise only: a C128 disk says that VICE is needed', async () => {
    const { root } = await installs('denise')
    const { page } = await launch(root)
    await createDisk(page, 'Commodore 128', 'NEEDVICE')
    const launches = await recordLaunches()
    await startWithDisk(page)
    const toast = page.locator('.im-toast', { hasText: 'Emulator für C128 fehlt' })
    await toast.waitFor()
    expect(await toast.textContent()).toContain('Für C128 wird VICE benötigt')
    await toast.getByRole('button', { name: 'VICE herunterladen' }).waitFor()
    await page.screenshot({ path: join(SHOTS, 'e2-needed.png') })
    expect(await launches()).toEqual([])
  })

  it('VICE and Denise: asks once, remembers the answer, and can be reset in Settings', async () => {
    const { root } = await installs('vice', 'denise')
    const { page, savedPrefs } = await launch(root)
    await createDisk(page, 'Commodore 64', 'CHOOSE')
    const launches = await recordLaunches()
    const chooser = page.getByTestId('emulator-chooser')

    await startWithDisk(page)
    await chooser.waitFor()
    await page.screenshot({ path: join(SHOTS, 'e3-chooser.png') })
    await chooser.getByRole('button', { name: 'Abbrechen' }).click()
    await chooser.waitFor({ state: 'detached' })
    expect(await launches()).toEqual([])

    await startWithDisk(page)
    await chooser.getByRole('button', { name: 'Denise' }).click()
    await eventually(async () => expect((await savedPrefs()).emulatorChoice).toEqual({ c64: 'denise' }))

    await startWithDisk(page)
    await eventually(async () => expect((await launches()).map((l) => l.emulator)).toEqual(['denise', 'denise']))
    expect(await chooser.count()).toBe(0)

    await openEmulatorSettings(page)
    const select = page.getByTestId('emu-choice-c64')
    expect(await select.inputValue()).toBe('denise')
    await page.screenshot({ path: join(SHOTS, 'e4-settings.png') })
    await select.selectOption('')
    await eventually(async () => expect((await savedPrefs()).emulatorChoice).toEqual({}))
    await page.locator('.im-dialog-footer .im-btn--primary').click()
    await startWithDisk(page)
    await chooser.waitFor()
  })

  it('a start that fails shows the reason and the question comes again', async () => {
    const { root } = await installs('vice', 'denise')
    const { page, savedPrefs } = await launch(root)
    await createDisk(page, 'Commodore 64', 'BROKEN')
    const chooser = page.getByTestId('emulator-chooser')
    await startWithDisk(page)
    await chooser.getByRole('button', { name: 'Denise' }).click()
    // the real start handler runs here; an empty file cannot be executed
    await page.locator('.im-toast', { hasText: 'Could not start Denise' }).waitFor({ timeout: 10_000 })
    expect((await savedPrefs()).emulatorChoice ?? {}).toEqual({})
    await startWithDisk(page)
    await chooser.waitFor()
  })

  it('replaces a stale saved path, keeps a working one even if another install exists', async () => {
    const { root, path } = await installs('vice', 'hatari')
    const own = await installs('hatari')
    const { page, savedPrefs } = await launch(root, {
      language: 'de',
      vicePath: join(root, 'uninstalled', exe('x64sc')),
      hatariPath: own.path.hatari,
    })
    await eventually(async () => expect((await savedPrefs()).vicePath).toBe(path.vice))
    await openEmulatorSettings(page)
    await page.getByRole('button', { name: 'Automatisch suchen' }).click()
    await page.locator('.im-dialog', { hasText: 'Hatari' }).getByText('Gefunden: VICE, Hatari').waitFor()
    expect(await page.getByTestId('emu-path-hatari').inputValue()).toBe(own.path.hatari)
    expect((await savedPrefs()).hatariPath).toBe(own.path.hatari)

    // typing is not interrupted by the detection
    const field = page.getByTestId('emu-path-vice')
    await field.fill('C:\\typing')
    await page.getByTestId('emu-status-vice').filter({ hasText: 'nicht gefunden' }).waitFor()
    expect(await field.inputValue()).toBe('C:\\typing')
  })
})
