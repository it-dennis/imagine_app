import { spawn } from 'child_process'
import { access, readdir } from 'fs/promises'
import { constants } from 'fs'
import { homedir } from 'os'
import { delimiter, dirname, extname, join } from 'path'
import type { System } from '../../shared/types'
import {
  EMULATOR_IDS,
  EMULATOR_NAMES,
  SYSTEM_NAMES,
  emulatorsFor,
  type EmulatorId,
  type EmulatorPaths,
  type EmulatorStates,
} from '../../shared/emulators'

export interface LaunchRequest {
  system: System
  /** Disk image to attach; omitted for a blank emulator session. */
  diskPath?: string
  /** Whether the image holds at least one file (autostart needs one). */
  hasFiles?: boolean
  /** Name of the file to run; without it the emulator starts the first program on the disk. */
  program?: string
}

export interface LaunchCommand {
  emulator: EmulatorId
  command: string
  args: string[]
}

// The VICE path in the prefs points at the C64 binary (x64sc); the VIC-20 and Plus/4 binaries live next to it.
const VICE_BINARY: Partial<Record<System, string>> = {
  c64: 'x64sc',
  vic20: 'xvic',
  plus4: 'xplus4',
  c128: 'x128',
}

const SAFE_PROGRAM_NAME = /^[A-Za-z0-9 _.+-]{1,16}$/

/**
 * "image:name" makes VICE load that file instead of the first one. VICE converts the name from ASCII, where
 * capitals count as shifted PETSCII letters, so names are passed in lowercase (checked against a real ROM run).
 * Names with other characters cannot be passed reliably; then the first program starts.
 */
export function autostartTarget(diskPath: string, program?: string): string {
  if (program && SAFE_PROGRAM_NAME.test(program)) return `${diskPath}:${program.toLowerCase()}`
  return diskPath
}

/**
 * Same "image:name" syntax and the same lowercase rule for Denise (read from the 2.9 sources, cmd.cpp and
 * petcii.h). Denise reads an all-digit name as the position on the disk, so such a name cannot be passed.
 */
export function deniseTarget(diskPath: string, program?: string): string {
  return program && /^\d+$/.test(program) ? diskPath : autostartTarget(diskPath, program)
}

export function buildLaunchCommand(req: LaunchRequest, emulator: EmulatorId, path: string): LaunchCommand {
  if (!emulatorsFor(req.system).includes(emulator)) {
    throw new Error(`${EMULATOR_NAMES[emulator]} cannot run ${SYSTEM_NAMES[req.system]}.`)
  }

  if (emulator === 'hatari') {
    return { emulator, command: path, args: req.diskPath ? ['--disk-a', req.diskPath] : [] }
  }

  if (emulator === 'denise') {
    // Denise has no option to pick the machine; the attached image decides. Unknown options make it quit.
    if (!req.diskPath) return { emulator, command: path, args: [] }
    if (req.system === 'amiga') return { emulator, command: path, args: ['-attachDF0', req.diskPath] }
    if (!req.hasFiles) return { emulator, command: path, args: ['-attach8', req.diskPath] }
    return { emulator, command: path, args: [deniseTarget(req.diskPath, req.program)] }
  }

  const binary = VICE_BINARY[req.system]!
  const command = binary === 'x64sc' ? path : join(dirname(path), binary + extname(path))
  if (!req.diskPath) return { emulator, command, args: [] }
  // -autostart runs the first program, which fails on an empty directory, so only attach (-8) then.
  if (!req.hasFiles) return { emulator, command, args: ['-8', req.diskPath] }
  return { emulator, command, args: ['-autostart', autostartTarget(req.diskPath, req.program)] }
}

/** Windows reports a binary blocked by Smart App Control / AppLocker as a bare UNKNOWN (or EACCES) spawn error. */
const BLOCKED_CODES = ['UNKNOWN', 'EACCES', 'EPERM']

/** Says what a blocked start usually means instead of showing only the code. */
export function explainSpawnError(emulator: EmulatorId, err: NodeJS.ErrnoException, platform: NodeJS.Platform = process.platform): string {
  const base = `Could not start ${EMULATOR_NAMES[emulator]}: ${err.message}`
  if (platform === 'win32' && BLOCKED_CODES.includes(err.code ?? '')) {
    return `${base}. Windows may have blocked this program (Smart App Control or an application control policy, typical for unsigned downloads). Check Windows Security > App & browser control, or start the emulator once by hand.`
  }
  return base
}

/** Starts the emulator detached from Imagine. Resolves once it has spawned; `onExit` fires when it quits. */
export async function launchEmulator(cmd: LaunchCommand, onExit?: () => void, spawnFn: typeof spawn = spawn): Promise<void> {
  try {
    await access(cmd.command, constants.F_OK)
  } catch {
    throw new Error(`Emulator not found: ${cmd.command}`)
  }
  await new Promise<void>((resolve, reject) => {
    const fail = (err: NodeJS.ErrnoException) => reject(new Error(explainSpawnError(cmd.emulator, err)))
    // Some failures (UNKNOWN on Windows among them) are thrown by spawn itself instead of emitted.
    try {
      const child = spawnFn(cmd.command, cmd.args, { cwd: dirname(cmd.command), detached: true, stdio: 'ignore' })
      child.once('error', fail)
      child.once('spawn', () => {
        if (onExit) child.once('exit', onExit)
        child.unref()
        resolve()
      })
    } catch (err) {
      fail(err as NodeJS.ErrnoException)
    }
  })
}

/**
 * Tries several installs of one emulator in order, so a blocked or incomplete copy does not stop a working one.
 * Returns the command that started and the ones that failed before it; throws the first failure if none starts.
 */
export async function launchFirstWorking(
  commands: LaunchCommand[],
  onExit?: () => void,
  spawnFn?: typeof spawn,
): Promise<{ started: LaunchCommand; skipped: LaunchCommand[] }> {
  let firstError: unknown
  for (let i = 0; i < commands.length; i++) {
    try {
      await launchEmulator(commands[i], onExit, spawnFn)
      return { started: commands[i], skipped: commands.slice(0, i) }
    } catch (err) {
      firstError ??= err
    }
  }
  throw firstError ?? new Error('No emulator install found.')
}

export interface DetectOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  /** Replaces the default install locations (the PATH is always searched too). Used by tests. */
  roots?: string[]
}

const exists = (p: string) => access(p, constants.F_OK).then(() => true, () => false)

function defaultRoots(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  const documents = join(home, 'Documents')
  // A collection folder such as Documents\Emulatoren\VICE is one level deeper than the other places.
  const portable = [join(home, 'Downloads'), join(home, 'Desktop'), documents, join(documents, 'Emulatoren'), join(documents, 'Emulators')]
  if (platform === 'win32') {
    const drive = env.SystemDrive ?? 'C:'
    return [
      env.ProgramFiles ?? `${drive}\\Program Files`,
      env['ProgramFiles(x86)'] ?? `${drive}\\Program Files (x86)`,
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs') : '',
      `${drive}\\`,
      `${drive}\\Tools`,
      `${drive}\\Emulators`,
      ...portable,
    ].filter(Boolean)
  }
  if (platform === 'darwin') return ['/Applications', '/opt/homebrew/bin', '/usr/local/bin', ...portable]
  return ['/usr/bin', '/usr/games', '/usr/local/bin', '/usr/local/games', '/opt', ...portable]
}

/** Candidate executable locations inside one directory (flat, in bin/, or in a macOS app bundle). */
function candidates(dir: string, binary: string, platform: NodeJS.Platform): string[] {
  const exe = platform === 'win32' ? `${binary}.exe` : binary
  const list = [join(dir, exe), join(dir, 'bin', exe)]
  if (platform === 'darwin') {
    list.push(join(dir, `${binary}.app`, 'Contents', 'MacOS', binary), join(dir, 'Contents', 'MacOS', binary))
  }
  return list
}

const SEARCH: Record<EmulatorId, { binaries: string[]; folder: RegExp }> = {
  vice: { binaries: ['x64sc'], folder: /vice/i },
  denise: { binaries: ['denise', 'Denise'], folder: /denise/i },
  hatari: { binaries: ['hatari'], folder: /hatari/i },
}

async function findAll(roots: string[], id: EmulatorId, platform: NodeJS.Platform): Promise<string[]> {
  const { binaries, folder } = SEARCH[id]
  // keyed case-insensitively where the file system is, so one install is not listed twice
  const found = new Map<string, string>()
  for (const root of roots) {
    const dirs = [root]
    try {
      const entries = await readdir(root, { withFileTypes: true })
      // Newest-looking version first (e.g. GTK3VICE-3.9 before GTK3VICE-3.7).
      const matches = entries.filter((e) => e.isDirectory() && folder.test(e.name)).map((e) => join(root, e.name))
      dirs.push(...matches.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })))
    } catch { /* root does not exist */ }
    for (const dir of dirs) {
      for (const binary of binaries) {
        for (const c of candidates(dir, binary, platform)) {
          const key = platform === 'linux' ? c : c.toLowerCase()
          if (!found.has(key) && (await exists(c))) found.set(key, c)
        }
      }
    }
  }
  return [...found.values()]
}

/** Official download pages; they always list the newest release, so no version is pinned here. */
export const DOWNLOAD_URLS: Record<EmulatorId, string> = {
  vice: 'https://vice-emu.sourceforge.io/#download',
  denise: 'https://sourceforge.net/projects/deniseemu/files/',
  hatari: 'https://www.hatari-emu.org/download.html',
}

/** Every install of every emulator found on the PATH and in the usual install / unpack locations. */
export async function detectInstalls(opts: DetectOptions = {}): Promise<Record<EmulatorId, string[]>> {
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const pathDirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const roots = [...pathDirs, ...(opts.roots ?? defaultRoots(platform, env, opts.home ?? homedir()))]
  return {
    vice: await findAll(roots, 'vice', platform),
    denise: await findAll(roots, 'denise', platform),
    hatari: await findAll(roots, 'hatari', platform),
  }
}

/** The saved path (if it still exists) first, then every other install. */
export async function installsOf(id: EmulatorId, saved: string | undefined, opts: DetectOptions = {}): Promise<string[]> {
  const mine = saved?.trim()
  const detected = (await detectInstalls(opts))[id]
  if (!mine || !(await exists(mine))) return detected
  return [mine, ...detected.filter((p) => p.toLowerCase() !== mine.toLowerCase())]
}

/** For each emulator: does the saved path still work, and if not, what would replace it? */
export async function emulatorStates(saved: EmulatorPaths, opts: DetectOptions = {}): Promise<EmulatorStates> {
  const detected = await detectInstalls(opts)
  const states = {} as EmulatorStates
  for (const id of EMULATOR_IDS) {
    const mine = saved[id]?.trim()
    if (mine && (await exists(mine))) states[id] = { status: 'configured', path: mine }
    else if (detected[id].length) states[id] = { status: 'detected', path: detected[id][0] }
    else states[id] = { status: 'missing' }
  }
  return states
}
