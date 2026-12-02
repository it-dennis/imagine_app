import { describe, it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { VICE_DOWNLOAD_URL, autostartTarget, buildLaunchCommand, detectEmulators, emulatorFor, launchEmulator, resolveVice, explainSpawnError } from '../../src/main/services/emulators'

const prefs = { vicePath: join('C:', 'vice', 'bin', 'x64sc.exe'), hatariPath: join('C:', 'hatari', 'hatari.exe') }

describe('emulator command building', () => {
  it('maps systems to emulators', () => {
    expect(emulatorFor('c64')).toBe('vice')
    expect(emulatorFor('vic20')).toBe('vice')
    expect(emulatorFor('plus4')).toBe('vice')
    expect(emulatorFor('atariST')).toBe('hatari')
    expect(() => emulatorFor('amiga')).toThrow(/No emulator/)
  })

  it('autostarts a C64 disk that has files', () => {
    const c = buildLaunchCommand({ system: 'c64', diskPath: 'D:/my disks/game.d64', hasFiles: true }, prefs)
    expect(c).toEqual({ kind: 'vice', command: prefs.vicePath, args: ['-autostart', 'D:/my disks/game.d64'] })
  })

  it('only attaches an empty disk instead of autostarting it', () => {
    const c = buildLaunchCommand({ system: 'c64', diskPath: 'e.d64', hasFiles: false }, prefs)
    expect(c.args).toEqual(['-8', 'e.d64'])
  })

  it('derives the VIC-20 and Plus/4 binaries from the x64sc folder', () => {
    expect(buildLaunchCommand({ system: 'vic20' }, prefs).command).toBe(join('C:', 'vice', 'bin', 'xvic.exe'))
    expect(buildLaunchCommand({ system: 'plus4' }, prefs).command).toBe(join('C:', 'vice', 'bin', 'xplus4.exe'))
  })

  it('starts blank sessions without arguments', () => {
    expect(buildLaunchCommand({ system: 'c64' }, prefs).args).toEqual([])
    expect(buildLaunchCommand({ system: 'atariST' }, prefs).args).toEqual([])
  })

  it('attaches Atari disks as floppy A for Hatari', () => {
    const c = buildLaunchCommand({ system: 'atariST', diskPath: 'x.msa' }, prefs)
    expect(c).toEqual({ kind: 'hatari', command: prefs.hatariPath, args: ['--disk-a', 'x.msa'] })
  })

  it('explains a missing emulator path', () => {
    expect(() => buildLaunchCommand({ system: 'c64' }, {})).toThrow(/VICE path is not set/)
    expect(() => buildLaunchCommand({ system: 'atariST' }, { vicePath: 'x' })).toThrow(/Hatari path is not set/)
  })
})

describe('launchEmulator', () => {
  it('reports a missing executable cleanly', async () => {
    await expect(launchEmulator({ kind: 'vice', command: join(tmpdir(), 'nope-x64sc'), args: [] })).rejects.toThrow(/not found/)
  })

  it('spawns the program with the exact arguments and reports its exit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'imagine-emu-'))
    try {
      const out = join(dir, 'args.json')
      // A tiny stand-in "emulator": node running a script that records its argv (real emulators are plain executables).
      const script = join(dir, 'fake-emu.js')
      await writeFile(script, `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)))`)

      const exited = new Promise<void>((resolve, reject) => {
        launchEmulator({ kind: 'vice', command: process.execPath, args: [script, '-autostart', 'my disk.d64'] }, resolve).catch(reject)
      })
      await exited
      expect(JSON.parse(await readFile(out, 'utf-8'))).toEqual(['-autostart', 'my disk.d64'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('detectEmulators', () => {
  async function tree(files: string[]) {
    const root = await mkdtemp(join(tmpdir(), 'imagine-detect-'))
    for (const f of files) {
      await mkdir(join(root, ...f.split('/').slice(0, -1)), { recursive: true })
      await writeFile(join(root, ...f.split('/')), '')
    }
    return root
  }

  it('finds VICE in a bin folder and Hatari next to its folder name, preferring the newest version', async () => {
    const root = await tree([
      'GTK3VICE-3.7-win64/bin/x64sc.exe',
      'GTK3VICE-3.9-win64/bin/x64sc.exe',
      'hatari-2.5/hatari.exe',
    ])
    try {
      const found = await detectEmulators({ platform: 'win32', env: {}, roots: [root] })
      expect(found.vicePath).toBe(join(root, 'GTK3VICE-3.9-win64', 'bin', 'x64sc.exe'))
      expect(found.hatariPath).toBe(join(root, 'hatari-2.5', 'hatari.exe'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('finds binaries directly on the PATH', async () => {
    const root = await tree(['tools/x64sc', 'tools/hatari'])
    try {
      const found = await detectEmulators({ platform: 'linux', env: { PATH: join(root, 'tools') }, roots: [] })
      expect(found).toEqual({ vicePath: join(root, 'tools', 'x64sc'), hatariPath: join(root, 'tools', 'hatari') })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('looks into an emulator collection folder under Documents', async () => {
    const home = await tree(['Documents/Emulatoren/VICE/bin/x64sc.exe'])
    try {
      const found = await detectEmulators({ platform: 'win32', env: { ProgramFiles: join(home, 'none'), 'ProgramFiles(x86)': join(home, 'none'), SystemDrive: join(home, 'none') }, home })
      expect(found.vicePath).toBe(join(home, 'Documents', 'Emulatoren', 'VICE', 'bin', 'x64sc.exe'))
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('finds macOS app bundles', async () => {
    const root = await tree(['Hatari.app/Contents/MacOS/hatari'])
    try {
      const found = await detectEmulators({ platform: 'darwin', env: {}, roots: [root] })
      // Windows/macOS file systems are case-insensitive, so the bundle may be reported as hatari.app.
      expect(found.hatariPath?.toLowerCase()).toBe(join(root, 'Hatari.app', 'Contents', 'MacOS', 'hatari').toLowerCase())
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('returns an empty result when nothing is installed', async () => {
    const root = await tree(['unrelated/readme.txt'])
    try {
      expect(await detectEmulators({ platform: 'win32', env: {}, roots: [root, join(root, 'missing')] })).toEqual({})
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('explainSpawnError', () => {
  const err = (code: string) => Object.assign(new Error(`spawn x64sc.exe ${code}`), { code })
  it('explains a Windows application-control block', () => {
    expect(explainSpawnError('vice', err('UNKNOWN'), 'win32')).toMatch(/Smart App Control/)
  })
  it('stays plain for other errors and platforms', () => {
    expect(explainSpawnError('vice', err('ENOENT'), 'win32')).not.toMatch(/Smart App Control/)
    expect(explainSpawnError('hatari', err('UNKNOWN'), 'linux')).toBe('Could not start hatari: spawn x64sc.exe UNKNOWN')
  })
})

describe('resolveVice', () => {
  async function tree(files: string[]) {
    const root = await mkdtemp(join(tmpdir(), 'imagine-vice-'))
    for (const f of files) {
      await mkdir(join(root, ...f.split('/').slice(0, -1)), { recursive: true })
      await writeFile(join(root, ...f.split('/')), '')
    }
    return root
  }
  const win = (roots: string[]) => ({ platform: 'win32' as const, env: {}, roots })

  it('ranks version folders numerically: 3.10 beats 3.9', async () => {
    const root = await tree(['GTK3VICE-3.9-win64/bin/x64sc.exe', 'GTK3VICE-3.10-win64/bin/x64sc.exe'])
    try {
      const { vicePath } = await detectEmulators(win([root]))
      expect(vicePath).toBe(join(root, 'GTK3VICE-3.10-win64', 'bin', 'x64sc.exe'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps a saved path that still exists', async () => {
    const root = await tree(['mine/x64sc.exe', 'GTK3VICE-3.10-win64/bin/x64sc.exe'])
    try {
      const saved = join(root, 'mine', 'x64sc.exe')
      expect(await resolveVice(saved, win([root]))).toEqual({ status: 'configured', path: saved })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('detects an install when nothing is saved', async () => {
    const root = await tree(['GTK3VICE-3.10-win64/bin/x64sc.exe'])
    try {
      expect(await resolveVice('', win([root]))).toEqual({
        status: 'detected',
        path: join(root, 'GTK3VICE-3.10-win64', 'bin', 'x64sc.exe'),
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('replaces a stale saved path with a detected install', async () => {
    const root = await tree(['GTK3VICE-3.10-win64/bin/x64sc.exe'])
    try {
      const r = await resolveVice(join(root, 'uninstalled', 'x64sc.exe'), win([root]))
      expect(r.status).toBe('detected')
      expect(r.path).toBe(join(root, 'GTK3VICE-3.10-win64', 'bin', 'x64sc.exe'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reports missing when the saved path is gone and nothing is installed', async () => {
    const root = await tree(['unrelated/readme.txt'])
    try {
      expect(await resolveVice(join(root, 'gone', 'x64sc.exe'), win([root]))).toEqual({ status: 'missing' })
      expect(await resolveVice(undefined, win([root]))).toEqual({ status: 'missing' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('points at the official VICE site', () => {
    expect(new URL(VICE_DOWNLOAD_URL).origin).toBe('https://vice-emu.sourceforge.io')
  })
})

describe('running a specific program', () => {
  it('passes image:name in lowercase (VICE treats ASCII capitals as shifted PETSCII)', () => {
    expect(autostartTarget('D:/x.d64', 'HELLO')).toBe('D:/x.d64:hello')
    expect(autostartTarget('D:/x.d64', 'My Prog-1.PRG')).toBe('D:/x.d64:my prog-1.prg')
  })

  it('falls back to the first program when the name cannot be passed reliably', () => {
    expect(autostartTarget('D:/x.d64', 'A:B')).toBe('D:/x.d64')
    expect(autostartTarget('D:/x.d64', 'NAMEÄ')).toBe('D:/x.d64')
    expect(autostartTarget('D:/x.d64', 'THIS NAME IS TOO LONG')).toBe('D:/x.d64')
    expect(autostartTarget('D:/x.d64')).toBe('D:/x.d64')
  })

  it('uses -autostart image:name for a disk with files and the C128 binary for c128', () => {
    const c = buildLaunchCommand({ system: 'c64', diskPath: 'e.d64', hasFiles: true, program: 'PROG' }, prefs)
    expect(c.args).toEqual(['-autostart', 'e.d64:prog'])
    expect(buildLaunchCommand({ system: 'c128' }, prefs).command).toBe(join('C:', 'vice', 'bin', 'x128.exe'))
  })
})
