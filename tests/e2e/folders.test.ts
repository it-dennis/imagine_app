import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { mkdtemp, rm, mkdir, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { getPlugin } from '../../src/main/services/disk-engine'

// Files inside folders on Atari ST and Amiga disks: create, save, reopen and change them through the real UI.
const SHOTS = process.env['E2E_SHOTS'] ?? join(tmpdir(), 'imagine-e2e-shots')
let app: ElectronApplication
let page: Page
let sandbox: string
const problems: string[] = []

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'imagine-e2e-dirs-'))
  await mkdir(SHOTS, { recursive: true })
  app = await electron.launch({
    args: [resolve('.')],
    env: { ...process.env, IMAGINE_USER_DATA: join(sandbox, 'userData'), IMAGINE_DOCUMENTS_DIR: join(sandbox, 'Documents') },
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  await page.waitForSelector('.im-action-card', { timeout: 20_000 })
})

afterAll(async () => {
  await app?.close().catch(() => {})
  await rm(sandbox, { recursive: true, force: true })
})

async function clickMenu(...labels: string[]): Promise<void> {
  await app.evaluate(({ Menu }, path) => {
    let items = Menu.getApplicationMenu()!.items
    let item: Electron.MenuItem | undefined
    for (const label of path) {
      item = items.find((i) => i.label === label)
      if (!item) throw new Error(`menu item not found: ${label}`)
      items = item.submenu?.items ?? []
    }
    item!.click()
  }, labels)
}

const primary = () => page.locator('.im-dialog-footer .im-btn--primary')

async function createDisk(open: () => Promise<void>, system: string, label: string): Promise<void> {
  await open()
  await page.locator('.im-badge', { hasText: system }).click()
  await primary().click()
  await primary().click()
  await page.locator('input.im-input[placeholder="UNTITLED"]').fill(label)
  await primary().click()
  await page.locator('.im-sidebar .im-list-item.active', { hasText: label }).waitFor()
}

async function typeAndSave(text: string): Promise<void> {
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
  await vi.waitFor(async () => expect(await page.locator('.cm-content').innerText()).toContain(text))
  await clickMenu('Datei', 'Speichern')
}

async function contentOnDisk(format: 'st' | 'adf', label: string, path: string): Promise<string> {
  const image = await readFile(join(sandbox, 'Documents', 'Imagine', `${label.toLowerCase()}.${format}`))
  return (await getPlugin(format).readFile(image, path)).toString('latin1')
}

describe('files in folders (built app)', () => {
  it('Atari ST: rejects a name that is not 8.3, then saves into a folder', async () => {
    await createDisk(() => page.locator('.im-action-card').first().click(), 'Atari ST', 'STDIRS')
    await clickMenu('Datei', 'Neue Datei…')
    const input = page.locator('.im-dialog input.im-input')
    await input.fill('AUTO/much too long.text')
    expect(await primary().isDisabled()).toBe(true)
    await page.screenshot({ path: join(SHOTS, 'f1-invalid-name.png') })
    await input.fill('auto/start.txt')
    await primary().click()
    await page.locator('[data-testid="code-editor"]').waitFor()
    await typeAndSave('first')
    await vi.waitFor(async () => expect(await contentOnDisk('st', 'STDIRS', 'AUTO/START.TXT')).toBe('first'), { timeout: 10_000 })
    // a second save must replace the file in its folder
    await typeAndSave(' second')
    await vi.waitFor(async () => expect(await contentOnDisk('st', 'STDIRS', 'AUTO/START.TXT')).toBe('first second'), { timeout: 10_000 })
    await page.screenshot({ path: join(SHOTS, 'f2-st-saved.png') })
  })

  it('Atari ST: the file list shows the folder and the file reopens from there', async () => {
    await page.locator('.im-tab', { hasText: 'Dateien' }).click()
    const rows = page.locator('.im-table tbody tr')
    expect(await rows.allInnerTexts()).toEqual([expect.stringContaining('AUTO'), expect.stringContaining('AUTO/START.TXT')])
    await page.screenshot({ path: join(SHOTS, 'f3-st-list.png') })
    await rows.nth(1).dblclick()
    await vi.waitFor(async () => expect(await page.locator('.cm-content').innerText()).toContain('first second'))
  })

  it('Amiga: saves S/Startup-Sequence and keeps the case of the name', async () => {
    await createDisk(() => page.locator('.im-sidebar-header .im-btn').click(), 'Amiga', 'AMIDIRS')
    await clickMenu('Datei', 'Neue Datei…')
    await page.locator('.im-dialog input.im-input').fill('S/Startup-Sequence')
    await page.screenshot({ path: join(SHOTS, 'f4-amiga-dialog.png') })
    // the assembler is 6502 only, so an Amiga disk offers plain text and nothing else
    expect(await page.locator('.im-dialog select option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))).toEqual(['text'])
    await primary().click()
    await page.locator('[data-testid="code-editor"]').waitFor()
    await typeAndSave('echo hello')
    await vi.waitFor(async () => expect(await contentOnDisk('adf', 'AMIDIRS', 'S/Startup-Sequence')).toBe('echo hello'), { timeout: 10_000 })
    await typeAndSave(' world')
    await vi.waitFor(async () => expect(await contentOnDisk('adf', 'AMIDIRS', 'S/Startup-Sequence')).toBe('echo hello world'), { timeout: 10_000 })
    await page.screenshot({ path: join(SHOTS, 'f5-amiga-saved.png') })
  })

  it('logged no renderer errors', () => {
    expect(problems).toEqual([])
  })
})
