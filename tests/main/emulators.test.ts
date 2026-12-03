import { describe, it, expect, afterEach } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'fs/promises'
import { spawn } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  DOWNLOAD_URLS,
  autostartTarget,
  buildLaunchCommand,
  deniseTarget,
  detectInstalls,
  emulatorStates,
  explainSpawnError,
  installsOf,
  launchEmulator,
  launchFirstWorking,
  type LaunchCommand,
} from '../../src/main/services/emulators'
import { emulatorsFor, planLaunch } from '../../src/shared/emulators'

const vice = join('C:', 'vice', 'bin', 'x64sc.exe')
const denise = join('C:', 'denise', 'denise.exe')
const hatari = join('C:', 'hatari', 'hatari.exe')

const made: string[] = []
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tree(files: string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'imagine-detect-'))
  made.push(root)
  for (const f of files) {
    await mkdir(join(root, ...f.split('/').slice(0, -1)), { recursive: true })
    await writeFile(join(root, ...f.split('/')), '')
  }
  return root
}
const win = (roots: string[]) => ({ platform: 'win32' as const, env: {}, roots })

describe('which emulator runs what', () => {
  it('knows the capabilities per system', () => {
    expect(emulatorsFor('c64')).toEqual(['vice', 'denise'])
    for (const system of ['vic20', 'plus4', 'c128'] as const) expect(emulatorsFor(system)).toEqual(['vice'])
    expect(emulatorsFor('amiga')).toEqual(['denise'])
    expect(emulatorsFor('atariST')).toEqual(['hatari'])
    for (const system of ['dos', 'msx', 'cpc'] as const) expect(emulatorsFor(system)).toEqual([])
  })

  it('starts the only fitting emulator without asking, even a Denise-only C64', () => {
    expect(planLaunch('c64', ['denise'])).toEqual({ action: 'start', emulator: 'denise' })
    expect(planLaunch('c64', ['vice', 'hatari'])).toEqual({ action: 'start', emulator: 'vice' })
    expect(planLaunch('amiga', ['vice', 'denise', 'hatari'])).toEqual({ action: 'start', emulator: 'denise' })
  })

  it('asks when several fit, unless an answer is remembered and still installed', () => {
    expect(planLaunch('c64', ['vice', 'denise'])).toEqual({ action: 'choose', options: ['vice', 'denise'] })
    expect(planLaunch('c64', ['vice', 'denise'], 'denise')).toEqual({ action: 'start', emulator: 'denise' })
    expect(planLaunch('c64', ['vice'], 'denise')).toEqual({ action: 'start', emulator: 'vice' })
  })

  it('names what is needed when nothing fits', () => {
    expect(planLaunch('amiga', ['vice'])).toEqual({ action: 'none', needed: ['denise'] })
    expect(planLaunch('c64', ['hatari'])).toEqual({ action: 'none', needed: ['vice', 'denise'] })
    expect(planLaunch('dos', ['vice', 'denise', 'hatari'])).toEqual({ action: 'none', needed: [] })
  })
})

describe('VICE command building', () => {
  it('autostarts a C64 disk that has files', () => {
    const c = buildLaunchCommand({ system: 'c64', diskPath: 'D:/my disks/game.d64', hasFiles: true }, 'vice', vice)
    expect(c).toEqual({ emulator: 'vice', command: vice, args: ['-autostart', 'D:/my disks/game.d64'] })
  })

  it('only attaches an empty disk instead of autostarting it', () => {
    expect(buildLaunchCommand({ system: 'c64', diskPath: 'e.d64', hasFiles: false }, 'vice', vice).args).toEqual(['-8', 'e.d64'])
  })

  it('derives the VIC-20, Plus/4 and C128 binaries from the x64sc folder', () => {
    for (const [system, binary] of [['vic20', 'xvic'], ['plus4', 'xplus4'], ['c128', 'x128']] as const) {
      expect(buildLaunchCommand({ system }, 'vice', vice).command).toBe(join('C:', 'vice', 'bin', `${binary}.exe`))
    }
  })

  it('passes image:name in lowercase (VICE treats ASCII capitals as shifted PETSCII)', () => {
    expect(autostartTarget('D:/x.d64', 'HELLO')).toBe('D:/x.d64:hello')
    expect(autostartTarget('D:/x.d64', 'My Prog-1.PRG')).toBe('D:/x.d64:my prog-1.prg')
    const c = buildLaunchCommand({ system: 'c64', diskPath: 'e.d64', hasFiles: true, program: 'PROG' }, 'vice', vice)
    expect(c.args).toEqual(['-autostart', 'e.d64:prog'])
  })

  it('falls back to the first program when the name cannot be passed reliably', () => {
    for (const name of ['A:B', 'NAMEÄ', 'THIS NAME IS TOO LONG', undefined]) {
      expect(autostartTarget('D:/x.d64', name)).toBe('D:/x.d64')
    }
  })
})

describe('Denise command building', () => {
  const args = (req: Parameters<typeof buildLaunchCommand>[0]) => buildLaunchCommand(req, 'denise', denise).args

  it('passes a C64 disk with files as the image to autostart, optionally with the program name', () => {
    expect(args({ system: 'c64', diskPath: 'D:/g.d64', hasFiles: true })).toEqual(['D:/g.d64'])
    expect(args({ system: 'c64', diskPath: 'D:/g.d64', hasFiles: true, program: 'Test.PRG' })).toEqual(['D:/g.d64:test.prg'])
  })

  it('does not pass a numeric name, which Denise would read as a disk position', () => {
    expect(deniseTarget('D:/g.d64', '2')).toBe('D:/g.d64')
    expect(deniseTarget('D:/g.d64', '2A')).toBe('D:/g.d64:2a')
  })

  it('only attaches an empty C64 disk, and puts Amiga disks into DF0', () => {
    expect(args({ system: 'c64', diskPath: 'e.d64', hasFiles: false })).toEqual(['-attach8', 'e.d64'])
    expect(args({ system: 'amiga', diskPath: 'w.adf', hasFiles: true })).toEqual(['-attachDF0', 'w.adf'])
    expect(args({ system: 'amiga', diskPath: 'w.adf', hasFiles: false })).toEqual(['-attachDF0', 'w.adf'])
  })

  it('starts a blank session without arguments', () => {
    expect(args({ system: 'amiga' })).toEqual([])
  })
})

describe('Hatari command building', () => {
  it('attaches Atari disks as floppy A', () => {
    const c = buildLaunchCommand({ system: 'atariST', diskPath: 'x.msa' }, 'hatari', hatari)
    expect(c).toEqual({ emulator: 'hatari', command: hatari, args: ['--disk-a', 'x.msa'] })
    expect(buildLaunchCommand({ system: 'atariST' }, 'hatari', hatari).args).toEqual([])
  })

  it('refuses an emulator that cannot run the system', () => {
    expect(() => buildLaunchCommand({ system: 'amiga' }, 'vice', vice)).toThrow(/VICE cannot run Amiga/)
    expect(() => buildLaunchCommand({ system: 'c128' }, 'denise', denise)).toThrow(/Denise cannot run C128/)
  })
})

describe('launchEmulator', () => {
  // A tiny stand-in "emulator": node running a script that records its argv (real emulators are plain executables).
  async function fakeEmulator() {
    const dir = await tree([])
    const out = join(dir, 'args.json')
    const script = join(dir, 'fake-emu.js')
    await writeFile(script, `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)))`)
    const command: LaunchCommand = { emulator: 'denise', command: process.execPath, args: [script, '-attachDF0', 'my disk.adf'] }
    return { out, command }
  }
  const blockedSpawn = ((() => { throw Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN' }) }) as unknown) as typeof spawn

  it('reports a missing executable cleanly', async () => {
    await expect(launchEmulator({ emulator: 'vice', command: join(tmpdir(), 'nope-x64sc'), args: [] })).rejects.toThrow(/not found/)
  })

  it('spawns the program with the exact arguments and reports its exit', async () => {
    const { out, command } = await fakeEmulator()
    await new Promise<void>((resolve, reject) => { launchEmulator(command, resolve).catch(reject) })
    expect(JSON.parse(await readFile(out, 'utf-8'))).toEqual(['-attachDF0', 'my disk.adf'])
  })

  it('explains a failure that spawn throws instead of emitting', async () => {
    const { command } = await fakeEmulator()
    await expect(launchEmulator(command, undefined, blockedSpawn)).rejects.toThrow(/Could not start Denise: spawn UNKNOWN/)
  })

  it('moves on to the next install when one does not start', async () => {
    const { out, command } = await fakeEmulator()
    const broken: LaunchCommand = { ...command, command: join(tmpdir(), 'nope-denise') }
    let exited!: () => void
    const done = new Promise<void>((resolve) => { exited = resolve })
    const result = await launchFirstWorking([broken, command], exited)
    expect(result).toEqual({ started: command, skipped: [broken] })
    await done
    expect(JSON.parse(await readFile(out, 'utf-8'))).toHaveLength(2)
  })

  // The case on a PC with Smart App Control: the file is there, spawn throws, the next copy is fine.
  it('moves on when an existing install is blocked at spawn', async () => {
    const { command } = await fakeEmulator()
    const blocked: LaunchCommand = { ...command, command: join(await tree(['denise.exe']), 'denise.exe') }
    const blockFirst = ((file: string, args: string[], options: object) =>
      file === blocked.command ? blockedSpawn(file, args, options) : spawn(file, args, options)) as unknown as typeof spawn
    let exited!: () => void
    const done = new Promise<void>((resolve) => { exited = resolve })
    expect(await launchFirstWorking([blocked, command], exited, blockFirst)).toEqual({ started: command, skipped: [blocked] })
    await done
  })

  it('reports the first failure when no install starts', async () => {
    const { command } = await fakeEmulator()
    const broken: LaunchCommand = { ...command, command: join(tmpdir(), 'nope-denise') }
    await expect(launchFirstWorking([broken, command], undefined, blockedSpawn)).rejects.toThrow(/not found/)
  })
})

describe('detection', () => {
  it('finds VICE in a bin folder, Denise and Hatari next to their folder names', async () => {
    const root = await tree(['GTK3VICE-3.9-win64/bin/x64sc.exe', 'denise_win64_v2.9/denise.exe', 'hatari-2.6.1_windows64/hatari.exe'])
    expect(await detectInstalls(win([root]))).toEqual({
      vice: [join(root, 'GTK3VICE-3.9-win64', 'bin', 'x64sc.exe')],
      denise: [join(root, 'denise_win64_v2.9', 'denise.exe')],
      hatari: [join(root, 'hatari-2.6.1_windows64', 'hatari.exe')],
    })
  })

  it('lists every install, newest version first (3.10 beats 3.9)', async () => {
    const root = await tree(['GTK3VICE-3.9-win64/bin/x64sc.exe', 'GTK3VICE-3.10-win64/bin/x64sc.exe'])
    expect((await detectInstalls(win([root, root]))).vice).toEqual([
      join(root, 'GTK3VICE-3.10-win64', 'bin', 'x64sc.exe'),
      join(root, 'GTK3VICE-3.9-win64', 'bin', 'x64sc.exe'),
    ])
  })

  it('finds binaries directly on the PATH', async () => {
    const root = await tree(['tools/x64sc', 'tools/hatari'])
    const found = await detectInstalls({ platform: 'linux', env: { PATH: join(root, 'tools') }, roots: [] })
    expect(found.vice).toEqual([join(root, 'tools', 'x64sc')])
    expect(found.hatari).toEqual([join(root, 'tools', 'hatari')])
  })

  it('looks into an emulator collection folder under Documents', async () => {
    const home = await tree(['Documents/Emulatoren/VICE/bin/x64sc.exe', 'Documents/Emulatoren/denise_win64_v2.9/denise.exe'])
    const none = join(home, 'none')
    const found = await detectInstalls({ platform: 'win32', env: { ProgramFiles: none, 'ProgramFiles(x86)': none, SystemDrive: none }, home })
    expect(found.vice).toContain(join(home, 'Documents', 'Emulatoren', 'VICE', 'bin', 'x64sc.exe'))
    expect(found.denise).toContain(join(home, 'Documents', 'Emulatoren', 'denise_win64_v2.9', 'denise.exe'))
  })

  it('finds macOS app bundles', async () => {
    const root = await tree(['Hatari.app/Contents/MacOS/hatari'])
    const found = await detectInstalls({ platform: 'darwin', env: {}, roots: [root] })
    // Windows/macOS file systems are case-insensitive, so the bundle may be reported as hatari.app.
    expect(found.hatari.map((p) => p.toLowerCase())).toEqual([join(root, 'Hatari.app', 'Contents', 'MacOS', 'hatari').toLowerCase()])
  })

  it('returns empty lists when nothing is installed', async () => {
    const root = await tree(['unrelated/readme.txt'])
    expect(await detectInstalls(win([root, join(root, 'missing')]))).toEqual({ vice: [], denise: [], hatari: [] })
  })

  it('reports configured, detected and missing per emulator', async () => {
    const root = await tree(['mine/x64sc.exe', 'GTK3VICE-3.10-win64/bin/x64sc.exe', 'Denise/denise.exe'])
    const mine = join(root, 'mine', 'x64sc.exe')
    expect(await emulatorStates({ vice: mine, denise: join(root, 'gone', 'denise.exe') }, win([root]))).toEqual({
      vice: { status: 'configured', path: mine },
      denise: { status: 'detected', path: join(root, 'Denise', 'denise.exe') },
      hatari: { status: 'missing' },
    })
  })

  it('tries the saved path first, then the other installs', async () => {
    const root = await tree(['mine/x64sc.exe', 'GTK3VICE-3.10-win64/bin/x64sc.exe'])
    const mine = join(root, 'mine', 'x64sc.exe')
    const other = join(root, 'GTK3VICE-3.10-win64', 'bin', 'x64sc.exe')
    expect(await installsOf('vice', mine, win([root]))).toEqual([mine, other])
    expect(await installsOf('vice', other, win([root]))).toEqual([other])
    expect(await installsOf('vice', join(root, 'gone.exe'), win([root]))).toEqual([other])
  })

  it('points only at the official download sites', () => {
    expect(Object.values(DOWNLOAD_URLS).map((u) => new URL(u).origin)).toEqual([
      'https://vice-emu.sourceforge.io',
      'https://sourceforge.net',
      'https://www.hatari-emu.org',
    ])
  })
})

describe('explainSpawnError', () => {
  const err = (code: string) => Object.assign(new Error(`spawn x64sc.exe ${code}`), { code })
  it('explains a Windows application-control block', () => {
    expect(explainSpawnError('vice', err('UNKNOWN'), 'win32')).toMatch(/Smart App Control/)
  })
  it('stays plain for other errors and platforms', () => {
    expect(explainSpawnError('vice', err('ENOENT'), 'win32')).not.toMatch(/Smart App Control/)
    expect(explainSpawnError('hatari', err('UNKNOWN'), 'linux')).toBe('Could not start Hatari: spawn x64sc.exe UNKNOWN')
  })
})
