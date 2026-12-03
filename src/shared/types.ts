import type { EmulatorChoice } from './emulators'

export type System = 'c64' | 'vic20' | 'plus4' | 'c128' | 'amiga' | 'atariST' | 'dos' | 'msx' | 'cpc'
export type DiskFormat = 'd64' | 'd71' | 'd81' | 'adf' | 'st' | 'msa' | 'img' | 'dsk' | 'iso'
export type Theme = 'dark' | 'light' | 'system'
export type Accent = 'phosphor' | 'amber' | 'c64' | 'amiga' | 'neutral'
export type Font = 'modern' | 'mono' | 'pixel'
export type Language = 'de' | 'en'
export type ActiveTab = 'files' | 'basic' | 'asm' | 'text' | 'hex'
/** App-level actions the native menu forwards to the renderer. */
export type MenuAction =
  | 'newDisk' | 'openDisk' | 'writeFile' | 'format' | 'eject' | 'iso'
  | 'newFile' | 'save' | 'saveRun' | 'assemble' | 'saveThenClose'
  | 'tabFiles' | 'tabBasic' | 'tabAsm' | 'tabText' | 'tabHex' | 'toggleSidebar'
  | 'emulatorDisk' | 'emulatorBlank' | 'detectEmulators'
  | 'settings' | 'about'

export type DialogId =
  | 'newDisk'
  | 'newFile'
  | 'fileBrowser'
  | 'writeFile'
  | 'format'
  | 'delete'
  | 'iso'
  | 'settings'
  | 'about'

export interface DiskFile {
  name: string
  type: 'PRG' | 'SEQ' | 'USR' | 'REL' | 'DEL' | 'DIR' | 'FILE'
  sizeBytes: number
  blocks: number
  startTrack?: number
  startSector?: number
  /** Full path including subfolders (e.g. "DOCS/README.TXT"). Equals `name` for root-level entries. */
  path?: string
}

export interface VirtualDisk {
  id: string
  name: string
  system: System
  format: DiskFormat
  path: string
  capacityBytes: number
  freeBytes: number
  files: DiskFile[]
  writeProtected: boolean
  modified: boolean
  createdAt: string
}

export interface Prefs {
  theme: Theme
  accent: Accent
  font: Font
  language: Language
  vicePath: string
  denisePath: string
  hatariPath: string
  emulatorChoice: EmulatorChoice
}

export interface Toast {
  id: string
  intent: 'success' | 'info' | 'warning' | 'danger'
  title: string
  description?: string
  progress?: number
  duration?: number
  /** Optional buttons inside the toast (renderer only; never sent over IPC). */
  actions?: { label: string; onClick: () => void }[]
}
