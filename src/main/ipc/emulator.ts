import { ipcMain, BrowserWindow, shell } from 'electron'
import { stat } from 'fs/promises'
import { delimiter } from 'path'
import { getOpenDisk } from '../services/disk-registry'
import {
  DOWNLOAD_URLS,
  buildLaunchCommand,
  emulatorStates,
  installsOf,
  launchFirstWorking,
  type DetectOptions,
} from '../services/emulators'
import { readPrefs } from './prefs'
import { EMULATOR_IDS, EMULATOR_NAMES, PATH_KEYS, type EmulatorId, type EmulatorPaths } from '../../shared/emulators'
import type { System } from '../../shared/types'

/** IMAGINE_EMU_ROOTS replaces the install locations and the PATH, so tests can pretend emulators are (not) installed. */
function detectOptions(): DetectOptions {
  const roots = process.env['IMAGINE_EMU_ROOTS']
  return roots === undefined ? {} : { roots: roots.split(delimiter).filter(Boolean), env: {} }
}

const isEmulator = (id: unknown): id is EmulatorId => EMULATOR_IDS.includes(id as EmulatorId)

export function registerEmulatorHandlers(): void {
  /** Which emulators are usable? Checks the saved paths first, then looks for installs. */
  ipcMain.handle('emu:status', (_e, saved: EmulatorPaths) => emulatorStates(saved ?? {}, detectOptions()))

  // No URL parameter on purpose: the renderer can only open these fixed pages.
  ipcMain.handle('emu:openDownload', (_e, id: unknown) => {
    if (isEmulator(id)) return shell.openExternal(DOWNLOAD_URLS[id])
  })

  /** Launches an emulator for an open disk, or a blank session for `system` when no disk is given. */
  ipcMain.handle(
    'emu:launch',
    async (e, opts: { emulator: EmulatorId; diskId?: string; system?: System; hasFiles?: boolean; program?: string }) => {
      if (!isEmulator(opts.emulator)) throw new Error('Unknown emulator.')
      const prefs = await readPrefs()
      const disk = opts.diskId ? getOpenDisk(opts.diskId) : null
      // an explicit system wins: a D71 can hold C64 or C128 programs, the program decides
      const system = opts.system ?? disk?.system ?? 'c64'
      const saved = prefs[PATH_KEYS[opts.emulator]] as string | undefined
      const installs = await installsOf(opts.emulator, saved, detectOptions())
      if (!installs.length) throw new Error(`${EMULATOR_NAMES[opts.emulator]} not found. Set its path under Settings → Emulator.`)
      const request = { system, diskPath: disk?.path, hasFiles: opts.hasFiles, program: opts.program }
      const commands = installs.map((path) => ({ path, command: buildLaunchCommand(request, opts.emulator, path) }))

      const before = disk ? (await stat(disk.path)).mtimeMs : 0
      const win = BrowserWindow.fromWebContents(e.sender)
      const { skipped } = await launchFirstWorking(commands.map((c) => c.command), async () => {
        if (!disk || !win || win.isDestroyed()) return
        // The emulator may have written to the image; tell the renderer to reload it.
        const after = await stat(disk.path).then((s) => s.mtimeMs, () => before)
        if (after !== before) win.webContents.send('emu:diskChanged', opts.diskId)
      })
      return { emulator: opts.emulator, path: commands[skipped.length].path, skipped: installs.slice(0, skipped.length) }
    },
  )
}
