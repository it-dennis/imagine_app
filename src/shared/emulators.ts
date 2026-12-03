// Which emulator can run which system, and what to do when the user asks to start one. Pure, shared by both sides.
import type { System } from './types'

export type EmulatorId = 'vice' | 'denise' | 'hatari'

export const EMULATOR_IDS: EmulatorId[] = ['vice', 'denise', 'hatari']

export const EMULATOR_NAMES: Record<EmulatorId, string> = { vice: 'VICE', denise: 'Denise', hatari: 'Hatari' }

export const SYSTEM_NAMES: Record<System, string> = {
  c64: 'C64', vic20: 'VIC-20', plus4: 'Plus/4', c128: 'C128', amiga: 'Amiga',
  atariST: 'Atari ST', dos: 'DOS', msx: 'MSX', cpc: 'Amstrad CPC',
}

/** Which pref holds the hand-entered or detected path of each emulator. */
export const PATH_KEYS = { vice: 'vicePath', denise: 'denisePath', hatari: 'hatariPath' } as const

export type EmulatorPaths = Partial<Record<EmulatorId, string>>

/** Remembered answer to "which emulator?", per system. */
export type EmulatorChoice = Partial<Record<System, EmulatorId>>

export interface EmulatorState {
  /** configured: the saved path works; detected: found an install (saved path empty or gone); missing: nothing usable. */
  status: 'configured' | 'detected' | 'missing'
  path?: string
}

export type EmulatorStates = Record<EmulatorId, EmulatorState>

const CAPABLE: Partial<Record<System, EmulatorId[]>> = {
  c64: ['vice', 'denise'],
  vic20: ['vice'],
  plus4: ['vice'],
  c128: ['vice'],
  amiga: ['denise'],
  atariST: ['hatari'],
}

export const emulatorsFor = (system: System): EmulatorId[] => CAPABLE[system] ?? []

export type LaunchPlan =
  | { action: 'start'; emulator: EmulatorId }
  | { action: 'choose'; options: EmulatorId[] }
  /** Nothing installed can run it; `needed` is empty when no emulator is supported for the system at all. */
  | { action: 'none'; needed: EmulatorId[] }

export function planLaunch(system: System, installed: EmulatorId[], remembered?: EmulatorId): LaunchPlan {
  const capable = emulatorsFor(system)
  const options = capable.filter((id) => installed.includes(id))
  if (options.length === 0) return { action: 'none', needed: capable }
  if (remembered && options.includes(remembered)) return { action: 'start', emulator: remembered }
  if (options.length === 1) return { action: 'start', emulator: options[0] }
  return { action: 'choose', options }
}
