import type { TFunction } from 'i18next'
import { useUIStore } from '../state/ui.store'
import { useWorkspaceStore } from '../state/workspace.store'
import { usePrefsStore } from '../state/prefs.store'
import type { System } from '../../shared/types'
import { EMULATOR_IDS, EMULATOR_NAMES, SYSTEM_NAMES, planLaunch, type EmulatorId } from '../../shared/emulators'
import type { EditorDoc } from './editor-doc'

/** Which machine a program needs: BASIC 7.0 runs on a C128, 3.5 on a Plus/4, V2 on a C64 (or VIC-20). */
export function emulatorSystemFor(doc: Pick<EditorDoc, 'kind' | 'dialect' | 'system'>): System {
  if (doc.kind === 'basic') {
    if (doc.dialect === 'v70') return 'c128'
    if (doc.dialect === 'v35') return 'plus4'
    return doc.system === 'vic20' ? 'vic20' : 'c64'
  }
  return doc.system
}

/** Buttons that open the official download pages in the default browser. */
export function downloadActions(t: TFunction, ids: EmulatorId[]) {
  return ids.map((id) => ({
    label: t('emuDownload', { name: EMULATOR_NAMES[id] }),
    onClick: () => void window.imagineAPI.emulator.openDownload(id),
  }))
}

/** Sticky hint (not a modal) that no emulator is installed at all. */
export function showNoEmulator(t: TFunction): void {
  useUIStore.getState().addToast({
    intent: 'warning',
    title: t('emuNoneTitle'),
    description: t('emuNoneBody'),
    duration: 0,
    actions: downloadActions(t, EMULATOR_IDS),
  })
}

/**
 * With a disk: start an emulator for its system and attach it. Without: a blank session (C64 unless a disk says
 * otherwise). Which emulator: the only fitting one, the remembered one, or the one the user picks now.
 */
export async function launchEmulator(t: TFunction, withDisk: boolean, program?: string, system?: System): Promise<void> {
  const ui = useUIStore.getState()
  const { disks, activeDiskId } = useWorkspaceStore.getState()
  const disk = disks.find((d) => d.id === activeDiskId) ?? null
  const attach = withDisk && disk
  const target = (attach ? system : undefined) ?? disk?.system ?? 'c64'
  const names = { system: SYSTEM_NAMES[target] }
  try {
    const states = await usePrefsStore.getState().autodetect()
    if (!states) throw new Error('Emulator detection is not available.')
    const installed = EMULATOR_IDS.filter((id) => states[id].status !== 'missing')
    const plan = planLaunch(target, installed, usePrefsStore.getState().emulatorChoice[target])

    if (plan.action === 'none') {
      if (!plan.needed.length) {
        ui.addToast({ intent: 'warning', title: t('emuNoSystem'), description: SYSTEM_NAMES[target] })
        return
      }
      ui.addToast({
        intent: 'warning',
        title: t('emuNeededTitle', names),
        description: t('emuNeededBody', { ...names, names: plan.needed.map((id) => EMULATOR_NAMES[id]).join(t('emuOr')) }),
        duration: 0,
        actions: downloadActions(t, plan.needed),
      })
      return
    }

    const emulator = plan.action === 'start' ? plan.emulator : await ui.askEmulator(target, plan.options)
    if (!emulator) return

    const result = await window.imagineAPI.emulator.launch(
      attach
        ? { emulator, diskId: disk.id, hasFiles: disk.files.length > 0, program, system: target }
        : { emulator, system: target },
    )
    // Remember an answer only once it has actually started, so a broken pick is asked again.
    if (plan.action === 'choose') usePrefsStore.getState().setEmulatorChoice(target, emulator)
    // The saved copy would not start but another one did: use that one from now on.
    if (result.skipped.length) usePrefsStore.getState().setEmulatorPath(emulator, result.path)
    ui.addToast({ intent: 'success', title: t('emuStarted'), description: EMULATOR_NAMES[emulator] })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    ui.addToast({ intent: 'danger', title: t('emuFailed'), description: message })
  }
}
