import { create } from 'zustand'
import type { ActiveTab, DialogId, System, Toast } from '../../shared/types'
import type { EmulatorId } from '../../shared/emulators'

interface UIState {
  activeTab: ActiveTab
  sidebarVisible: boolean
  activeDialog: DialogId | null
  toasts: Toast[]
  setActiveTab: (tab: ActiveTab) => void
  toggleSidebar: () => void
  openDialog: (id: DialogId) => void
  closeDialog: () => void
  addToast: (toast: Omit<Toast, 'id'>) => void
  removeToast: (id: string) => void
  /** Open "which emulator?" question, if any. */
  emulatorQuestion: { system: System; options: EmulatorId[]; answer: (id: EmulatorId | null) => void } | null
  /** Asks the user; resolves null when they cancel. */
  askEmulator: (system: System, options: EmulatorId[]) => Promise<EmulatorId | null>
}

export const useUIStore = create<UIState>((set, get) => ({
  activeTab: 'files',
  sidebarVisible: true,
  activeDialog: null,
  toasts: [],
  setActiveTab: (tab) => set({ activeTab: tab }),
  toggleSidebar: () => set((s) => ({ sidebarVisible: !s.sidebarVisible })),
  openDialog: (id) => set({ activeDialog: id }),
  closeDialog: () => set({ activeDialog: null }),
  addToast: (toast) => {
    const id = Math.random().toString(36).slice(2)
    set((s) => ({ toasts: [...s.toasts, { ...toast, id }] }))
    // Errors stay until dismissed so their text can be read and copied.
    const duration = toast.duration ?? (toast.intent === 'danger' ? 0 : 5000)
    if (duration > 0) setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), duration)
  },
  removeToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  emulatorQuestion: null,
  askEmulator: (system, options) =>
    new Promise((resolve) => {
      get().emulatorQuestion?.answer(null) // a second start replaces the open question
      set({
        emulatorQuestion: {
          system,
          options,
          answer: (id) => { set({ emulatorQuestion: null }); resolve(id) },
        },
      })
    }),
}))
