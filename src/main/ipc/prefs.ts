import { ipcMain, app } from 'electron'
import { readFile, writeFile, mkdir } from 'fs/promises'
import { join } from 'path'

const prefsPath = () => join(app.getPath('userData'), 'prefs.json')

async function readFromDisk(): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(prefsPath(), 'utf-8'))
  } catch {
    return {}
  }
}

// Writes are read-modify-write, so they run one after another; otherwise two quick changes lose one.
let queue: Promise<unknown> = Promise.resolve()

export async function readPrefs(): Promise<Record<string, unknown>> {
  await queue
  return readFromDisk()
}

function writePrefs(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const write = queue.then(async () => {
    const next = { ...(await readFromDisk()), ...patch }
    await mkdir(app.getPath('userData'), { recursive: true })
    await writeFile(prefsPath(), JSON.stringify(next, null, 2), 'utf-8')
    return next
  })
  queue = write.catch(() => {})
  return write
}

export function registerPrefsHandlers(): void {
  ipcMain.handle('prefs:get', () => readPrefs())
  ipcMain.handle('prefs:set', (_e, patch: Record<string, unknown>) => writePrefs(patch))
}
