import { describe, it, expect, beforeEach, vi } from 'vitest'

type Bag = Record<string, unknown>

function stubEnvironment(mainPrefs: Bag, states: Bag = {}) {
  const ls = new Map<string, string>()
  const state = { ...mainPrefs }
  const set = vi.fn(async (patch: Bag) => Object.assign(state, patch))
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
  })
  vi.stubGlobal('window', { imagineAPI: { prefs: { get: async () => ({ ...state }), set }, emulator: { status: async () => states } } })
  return { ls, state, set }
}

async function freshStore() {
  vi.resetModules()
  return (await import('../../src/renderer/state/prefs.store')).usePrefsStore
}

beforeEach(() => vi.unstubAllGlobals())

describe('prefs store', () => {
  it('writes setter changes through to the main process and the local cache', async () => {
    const env = stubEnvironment({})
    const store = await freshStore()
    store.getState().setTheme('light')
    expect(env.set).toHaveBeenCalledWith({ theme: 'light' })
    expect(env.ls.get('im.theme')).toBe('"light"')
  })

  it('hydrate applies prefs.json over the local cache', async () => {
    const env = stubEnvironment({ theme: 'light', vicePath: 'C:/vice/x64sc.exe' })
    env.ls.set('im.theme', '"dark"')
    const store = await freshStore()
    await store.getState().hydrate()
    expect(store.getState().theme).toBe('light')
    expect(store.getState().vicePath).toBe('C:/vice/x64sc.exe')
    expect(env.ls.get('im.theme')).toBe('"light"')
  })

  it('migrates existing localStorage values into prefs.json when it is empty', async () => {
    const env = stubEnvironment({})
    env.ls.set('im.accent', '"amber"')
    const store = await freshStore()
    await store.getState().hydrate()
    expect(env.state.accent).toBe('amber')
    expect(store.getState().accent).toBe('amber')
  })

  it('turns the former green default into the logo colours', async () => {
    stubEnvironment({ accent: 'phosphor' })
    const store = await freshStore()
    await store.getState().hydrate()
    expect(store.getState().accent).toBe('imagine')
  })

  it('keeps working when the IPC bridge is unavailable', async () => {
    stubEnvironment({})
    vi.stubGlobal('window', {})
    const store = await freshStore()
    await expect(store.getState().hydrate()).resolves.toBeUndefined()
    expect(() => store.getState().setFont('mono')).not.toThrow()
  })

  it('autodetect adopts found installs and leaves working paths alone', async () => {
    const env = stubEnvironment({}, {
      vice: { status: 'configured', path: 'D:/mine/x64sc.exe' },
      denise: { status: 'detected', path: 'C:/denise/denise.exe' },
      hatari: { status: 'missing' },
    })
    env.ls.set('im.vicePath', '"D:/mine/x64sc.exe"')
    env.ls.set('im.hatariPath', '"D:/gone/hatari.exe"')
    const store = await freshStore()
    await store.getState().autodetect()
    expect(store.getState().vicePath).toBe('D:/mine/x64sc.exe')
    expect(store.getState().denisePath).toBe('C:/denise/denise.exe')
    expect(env.state.denisePath).toBe('C:/denise/denise.exe')
    // nothing to replace it with: the typed path stays so the user can see and fix it
    expect(store.getState().hatariPath).toBe('D:/gone/hatari.exe')
    expect(env.set).toHaveBeenCalledTimes(1)
  })

  it('remembers and forgets the emulator choice per system', async () => {
    const env = stubEnvironment({})
    const store = await freshStore()
    store.getState().setEmulatorChoice('c64', 'denise')
    expect(env.state.emulatorChoice).toEqual({ c64: 'denise' })
    store.getState().setEmulatorChoice('c64', null)
    expect(store.getState().emulatorChoice).toEqual({})
    expect(env.state.emulatorChoice).toEqual({})
  })

  it('autodetect survives a failing bridge', async () => {
    stubEnvironment({})
    vi.stubGlobal('window', {})
    const store = await freshStore()
    await expect(store.getState().autodetect()).resolves.toBeNull()
  })
})
