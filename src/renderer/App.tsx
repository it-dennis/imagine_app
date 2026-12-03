import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ToolBar } from './chrome/ToolBar'
import { StatusBar } from './chrome/StatusBar'
import { SplashScreen } from './screens/SplashScreen'
import { EmptyStateScreen } from './screens/EmptyStateScreen'
import { LoadedDiskScreen } from './screens/LoadedDiskScreen'
import { NewDiskWizard } from './screens/wizard/NewDiskWizard'
import { FileBrowserDialog } from './screens/dialogs/FileBrowserDialog'
import { WriteFileDialog } from './screens/dialogs/WriteFileDialog'
import { FormatDialog } from './screens/dialogs/FormatDialog'
import { DeleteDialog } from './screens/dialogs/DeleteDialog'
import { IsoDialog } from './screens/dialogs/IsoDialog'
import { NewFileDialog } from './screens/dialogs/NewFileDialog'
import { SettingsScreen } from './screens/SettingsScreen'
import { AboutScreen } from './screens/AboutScreen'
import { useWorkspaceStore } from './state/workspace.store'
import { useUIStore } from './state/ui.store'
import { usePrefsStore } from './state/prefs.store'
import { useEditorStore } from './state/editor.store'
import { isDirty } from './lib/editor-doc'
import { reloadCurrent } from './lib/editor-actions'
import { runMenuAction } from './lib/menu-actions'
import { showNoEmulator } from './lib/emulator-actions'
import { EmulatorChooser } from './screens/dialogs/EmulatorChooser'
import { EMULATOR_IDS } from '../shared/emulators'
import { Check, Warning, Save } from './components/icons'

const FULL_DIALOGS = ['newDisk', 'fileBrowser', 'iso', 'settings', 'about']

export const App: React.FC = () => {
  const { t, i18n } = useTranslation()
  const [showSplash, setShowSplash] = useState(true)
  const { disks, activeDiskId } = useWorkspaceStore()
  const { activeDialog, closeDialog, toasts, removeToast } = useUIStore()
  const { theme, accent, font, language } = usePrefsStore()
  const [version, setVersion] = useState('')
  const doc = useEditorStore((s) => s.doc)
  const dirty = isDirty(doc)
  const cbmDoc = !!doc && ['c64', 'vic20', 'plus4', 'c128'].includes(doc.system)
  const canRun = cbmDoc && !!doc && (doc.kind === 'asm' || (doc.kind === 'basic' && !doc.readOnlyReason))
  const canAssemble = cbmDoc && doc?.kind === 'asm'
  const activeDisk = disks.find((d) => d.id === activeDiskId) ?? null

  useEffect(() => {
    void (async () => {
      const prefs = usePrefsStore.getState()
      await prefs.hydrate()
      const states = await prefs.autodetect()
      // Nothing at all installed: say so now instead of only when a start fails. A missing single emulator
      // is not worth a hint here; it is named when a disk for it is started.
      if (states && EMULATOR_IDS.every((id) => states[id].status === 'missing')) {
        await i18n.changeLanguage(usePrefsStore.getState().language) // the stored language may differ from the default
        showNoEmulator(t)
      }
    })()
  }, [])

  // The emulator may have written to an open image; reload it when the emulator quits.
  useEffect(() => {
    return window.imagineAPI.emulator.onDiskChanged(async (diskId) => {
      try {
        useWorkspaceStore.getState().updateDisk(await window.imagineAPI.disk.refresh(diskId))
        const open = useEditorStore.getState().doc
        if (open && open.diskId === diskId) {
          // an open file may have been changed by the emulator: reload it, unless there are unsaved edits
          if (isDirty(open)) useUIStore.getState().addToast({ intent: 'warning', title: t('edDiskChangedDirty'), duration: 8000 })
          else await reloadCurrent()
        }
        useUIStore.getState().addToast({ intent: 'info', title: t('emuDiskReloaded') })
      } catch { /* disk was ejected meanwhile */ }
    })
  }, [t])

  // Actions chosen in the native menu bar.
  useEffect(() => window.imagineAPI.app.onMenuAction((action) => void runMenuAction(action, t)), [t])

  // The native menu needs to know whether a disk is loaded and which language to use.
  useEffect(() => {
    void window.imagineAPI.app.setState({ hasDisk: !!activeDisk, language, dirty, canRun, canAssemble })
  }, [activeDisk, language, dirty, canRun, canAssemble])

  useEffect(() => { void i18n.changeLanguage(language) }, [language, i18n])
  useEffect(() => { void window.imagineAPI.app.info().then((i) => setVersion(i.version)) }, [])

  // The window title is the native frame's title now.
  useEffect(() => {
    document.title = activeDisk
      ? `${t('appName')} — ${activeDisk.name}.${activeDisk.format.toUpperCase()}`
      : `${t('appName')} — ${t('appTagline')}`
  }, [activeDisk, t])

  useEffect(() => {
    const timer = setTimeout(() => setShowSplash(false), 600)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    document.body.dataset.theme = theme
    document.body.dataset.accent = accent
    document.body.dataset.font = font
  }, [theme, accent, font])

  if (showSplash) return <SplashScreen />

  const dialogContent = activeDialog === 'newDisk'      ? <NewDiskWizard />
    : activeDialog === 'newFile'     ? <NewFileDialog />
    : activeDialog === 'fileBrowser' ? <FileBrowserDialog />
    : activeDialog === 'writeFile'   ? <WriteFileDialog />
    : activeDialog === 'format'      ? <FormatDialog />
    : activeDialog === 'delete'      ? <DeleteDialog />
    : activeDialog === 'iso'         ? <IsoDialog />
    : activeDialog === 'settings'    ? <SettingsScreen />
    : activeDialog === 'about'       ? <AboutScreen />
    : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', position: 'relative' }}>
      <ToolBar hasDisk={!!activeDisk} />

      <div style={{ flex: 1, display: 'flex', minHeight: 0, overflow: 'hidden' }}>
        {activeDisk ? <LoadedDiskScreen /> : <EmptyStateScreen />}
      </div>

      <StatusBar
        left={activeDisk ? `${t('statReady')} · ${activeDisk.name}.${activeDisk.format.toUpperCase()}` : t('statReady')}
        right={version ? `v${version}` : ""}
      />

      {/* Dialog overlay */}
      {activeDialog && dialogContent && (
        <div
          style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}
          onClick={(e) => { if (e.target === e.currentTarget && !FULL_DIALOGS.includes(activeDialog)) closeDialog() }}
        >
          {dialogContent}
        </div>
      )}

      <EmulatorChooser />

      {/* Toast stack */}
      {toasts.length > 0 && (
        <div style={{ position: 'absolute', bottom: 40, right: 20, display: 'flex', flexDirection: 'column', gap: 8, zIndex: 200 }}>
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`im-toast im-toast--${toast.intent}`}
              // Clicking dismisses, but not while the user is selecting text to copy.
              onClick={() => { if (!window.getSelection()?.toString()) removeToast(toast.id) }}
              style={{ cursor: 'pointer', userSelect: 'text' }}
            >
              {toast.intent === 'success' && <Check size={18} color="var(--im-success)" />}
              {toast.intent === 'info' && <Save size={18} color="var(--im-info)" />}
              {toast.intent === 'warning' && <Warning size={18} color="var(--im-warning)" />}
              {toast.intent === 'danger' && <Warning size={18} color="var(--im-danger)" />}
              <div className="im-toast-body">
                <div className="im-toast-title">{toast.title}</div>
                {toast.description && <div className="im-toast-text">{toast.description}</div>}
              </div>
              {toast.actions && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {toast.actions.map((action) => (
                    <button
                      key={action.label}
                      className="im-btn im-btn--primary"
                      onClick={(e) => { e.stopPropagation(); action.onClick() }}
                    >
                      {action.label}
                    </button>
                  ))}
                </div>
              )}
              {toast.intent === 'danger' && (
                <button
                  className="im-btn im-btn--ghost"
                  onClick={(e) => { e.stopPropagation(); void navigator.clipboard.writeText(`${toast.title}: ${toast.description ?? ''}`) }}
                >
                  {t('btnCopy')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
