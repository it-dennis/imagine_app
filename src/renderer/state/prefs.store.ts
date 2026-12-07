import { create } from 'zustand'
import type { Theme, Accent, Font, Language, Prefs, System } from '../../shared/types'
import { EMULATOR_IDS, PATH_KEYS, type EmulatorId, type EmulatorStates } from '../../shared/emulators'

type PersistedPrefs = Prefs

interface PrefsState extends PersistedPrefs {
  setTheme: (t: Theme) => void
  setAccent: (a: Accent) => void
  setFont: (f: Font) => void
  setLanguage: (l: Language) => void
  setEmulatorPath: (id: EmulatorId, path: string) => void
  /** Remembers which emulator runs a system; null asks again next time. */
  setEmulatorChoice: (system: System, id: EmulatorId | null) => void
  hydrate: () => Promise<void>
  /** Which emulators are usable right now. Does not change anything. */
  emulatorStatus: () => Promise<EmulatorStates | null>
  /** Same, and adopts found installs where the saved path is empty or gone. A working path is never replaced. */
  autodetect: () => Promise<EmulatorStates | null>
}

const KEYS: (keyof PersistedPrefs)[] = ['theme', 'accent', 'font', 'language', 'vicePath', 'denisePath', 'hatariPath', 'emulatorChoice']

const DEFAULTS: PersistedPrefs = {
  theme: 'dark',
  accent: 'imagine',
  font: 'modern',
  language: 'de',
  vicePath: '',
  denisePath: '',
  hatariPath: '',
  emulatorChoice: {},
}

// localStorage is only a synchronous first-paint cache; prefs.json in userData (via IPC) is the source of truth.
const load = <T>(key: string, def: T): T => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? def } catch { return def }
}
// The former green default "phosphor" was written to every profile on first start; it now means the logo colours.
const currentAccent = (a: string): Accent => (a === 'phosphor' ? 'imagine' : (a as Accent))
const cache = (key: string, val: unknown) => { try { localStorage.setItem(key, JSON.stringify(val)) } catch {} }

const persist = <K extends keyof PersistedPrefs>(key: K, val: PersistedPrefs[K]) => {
  cache(`im.${key}`, val)
  window.imagineAPI?.prefs.set({ [key]: val }).catch(() => {})
}

export const usePrefsStore = create<PrefsState>((set, get) => ({
  theme:    load('im.theme',    DEFAULTS.theme),
  accent:   currentAccent(load('im.accent', DEFAULTS.accent)),
  font:     load('im.font',     DEFAULTS.font),
  language: load('im.language', DEFAULTS.language),
  vicePath: load('im.vicePath', DEFAULTS.vicePath),
  denisePath: load('im.denisePath', DEFAULTS.denisePath),
  hatariPath: load('im.hatariPath', DEFAULTS.hatariPath),
  emulatorChoice: load('im.emulatorChoice', DEFAULTS.emulatorChoice),
  setTheme:    (theme)    => { persist('theme', theme);       set({ theme }) },
  setAccent:   (accent)   => { persist('accent', accent);     set({ accent }) },
  setFont:     (font)     => { persist('font', font);         set({ font }) },
  setLanguage: (language) => { persist('language', language); set({ language }) },
  setEmulatorPath: (id, path) => {
    const key = PATH_KEYS[id]
    persist(key, path)
    set({ [key]: path })
  },
  setEmulatorChoice: (system, id) => {
    const emulatorChoice = { ...get().emulatorChoice }
    if (id) emulatorChoice[system] = id
    else delete emulatorChoice[system]
    persist('emulatorChoice', emulatorChoice)
    set({ emulatorChoice })
  },

  emulatorStatus: async () => {
    try {
      const { vicePath, denisePath, hatariPath } = get()
      return await window.imagineAPI.emulator.status({ vice: vicePath, denise: denisePath, hatari: hatariPath })
    } catch {
      return null
    }
  },

  autodetect: async () => {
    const states = await get().emulatorStatus()
    for (const id of EMULATOR_IDS) {
      const found = states?.[id]
      if (found?.status === 'detected' && found.path) get().setEmulatorPath(id, found.path)
    }
    return states
  },

  hydrate: async () => {
    try {
      const stored = await window.imagineAPI.prefs.get()
      const known = KEYS.filter((k) => stored[k] !== undefined)
      if (known.length === 0) {
        // First run with the unified store: migrate whatever localStorage held into prefs.json.
        const current = get()
        await window.imagineAPI.prefs.set(Object.fromEntries(KEYS.map((k) => [k, current[k]])))
        return
      }
      const patch = Object.fromEntries(known.map((k) => [k, stored[k]])) as Partial<PersistedPrefs>
      if (patch.accent) patch.accent = currentAccent(patch.accent)
      for (const k of known) cache(`im.${k}`, patch[k])
      set(patch)
    } catch {
      // IPC unavailable (e.g. plain browser dev): keep localStorage values.
    }
  },
}))
