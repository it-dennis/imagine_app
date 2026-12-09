import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '../state/ui.store'
import { usePrefsStore } from '../state/prefs.store'
import { downloadActions } from '../lib/emulator-actions'
import { EMULATOR_IDS, EMULATOR_NAMES, PATH_KEYS, SYSTEM_NAMES, emulatorsFor, type EmulatorId, type EmulatorStates } from '../../shared/emulators'
import type { System } from '../../shared/types'
import { Settings, Close, Cpu, HardDrive, Cloud, Eye, Terminal, Code, Folder } from '../components/icons'
import type { Theme, Accent, Font, Language } from '../../shared/types'

const PLACEHOLDERS: Record<EmulatorId, string> = {
  vice: '/usr/local/bin/x64sc',
  denise: '/usr/local/bin/Denise',
  hatari: '/usr/bin/hatari',
}

// Only systems that more than one emulator can run need a choice.
const CHOICE_SYSTEMS = (Object.keys(SYSTEM_NAMES) as System[]).filter((system) => emulatorsFor(system).length > 1)

type Category = 'general' | 'emulator' | 'storage' | 'cloud' | 'appearance' | 'shortcuts' | 'advanced'

const CATEGORIES: { id: Category; labelKey: string; Icon: React.FC<{ size?: number }> }[] = [
  { id: 'general',    labelKey: 'setGeneral',    Icon: Settings },
  { id: 'appearance', labelKey: 'setAppearance', Icon: Eye },
  { id: 'emulator',   labelKey: 'setEmulator',   Icon: Terminal },
  { id: 'storage',    labelKey: 'setStorage',    Icon: HardDrive },
  { id: 'cloud',      labelKey: 'setCloud',      Icon: Cloud },
  { id: 'shortcuts',  labelKey: 'setShortcuts',  Icon: Code },
  { id: 'advanced',   labelKey: 'setAdvanced',   Icon: Cpu },
]

export const SettingsScreen: React.FC = () => {
  const { t, i18n } = useTranslation()
  const closeDialog = useUIStore((s) => s.closeDialog)
  const prefs = usePrefsStore()
  const { theme, accent, font, language, vicePath, denisePath, hatariPath, emulatorChoice, setTheme, setAccent, setFont, setLanguage, setEmulatorPath, setEmulatorChoice } = prefs
  const [category, setCategory] = useState<Category>('general')
  const autodetect = usePrefsStore((s) => s.autodetect)
  const emulatorStatus = usePrefsStore((s) => s.emulatorStatus)
  const [detectMsg, setDetectMsg] = useState('')
  const [states, setStates] = useState<EmulatorStates | null>(null)

  const runDetect = async () => {
    const found = await autodetect()
    const names = EMULATOR_IDS.filter((id) => found && found[id].status !== 'missing').map((id) => EMULATOR_NAMES[id])
    setDetectMsg(names.length ? t('emuDetected', { names: names.join(', ') }) : t('emuNotDetected'))
    setStates(await emulatorStatus())
  }

  // Shows whether the saved paths actually work. Never changes them, so typing a path is not interrupted.
  useEffect(() => {
    let alive = true
    void emulatorStatus().then((s) => { if (alive) setStates(s) })
    return () => { alive = false }
  }, [vicePath, denisePath, hatariPath, emulatorStatus])

  const changeLanguage = (l: Language) => {
    setLanguage(l)
    i18n.changeLanguage(l)
  }

  const pickPath = async (apply: (p: string) => void) => {
    try {
      const picked = await window.imagineAPI.fs.pickFile()
      if (typeof picked === 'string') apply(picked)
    } catch {
      /* IPC not wired up yet */
    }
  }

  return (
    <div className="im-dialog" style={{ minWidth: 640, maxWidth: 760 }}>
      <div className="im-dialog-header">
        <span className="im-dialog-icon"><Settings size={18} /></span>
        <span className="im-dialog-title" style={{ flex: 1 }}>{t('miPreferences').replace(/…$/, '')}</span>
        <button className="im-btn im-btn--icon im-btn--ghost" onClick={closeDialog}><Close size={16} /></button>
      </div>

      <div className="im-flex" style={{ minHeight: 380 }}>
        <div style={{ width: 180, borderRight: '1px solid var(--im-line-soft)', padding: 'var(--im-s-2)' }}>
          <ul className="im-list" style={{ padding: 0, overflow: 'visible' }}>
            {CATEGORIES.map(({ id, labelKey, Icon }) => (
              <li key={id} className={`im-list-item${category === id ? ' active' : ''}`} onClick={() => setCategory(id)}>
                <Icon size={16} />{t(labelKey)}
              </li>
            ))}
          </ul>
        </div>

        <div className="im-dialog-body im-grow" style={{ padding: 'var(--im-s-5)', maxHeight: '60vh', overflowY: 'auto' }}>
          {category === 'general' && (
            <div className="im-field">
              <label className="im-label">{t('setLanguage')}</label>
              <select className="im-select" value={language} onChange={(e) => changeLanguage(e.target.value as Language)}>
                <option value="de">Deutsch</option>
                <option value="en">English</option>
              </select>
            </div>
          )}

          {category === 'appearance' && (
            <div className="im-flex-col im-gap-4">
              <div className="im-field">
                <label className="im-label">{t('setTheme')}</label>
                <select className="im-select" value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">System</option>
                </select>
              </div>
              <div className="im-field">
                <label className="im-label">{t('setAccent')}</label>
                <select className="im-select" value={accent} onChange={(e) => setAccent(e.target.value as Accent)}>
                  <option value="imagine">Imagine</option>
                  <option value="amber">Amber</option>
                  <option value="c64">C64</option>
                  <option value="amiga">Amiga</option>
                  <option value="neutral">Neutral</option>
                </select>
              </div>
              <div className="im-field">
                <label className="im-label">{t('setFont')}</label>
                <select className="im-select" value={font} onChange={(e) => setFont(e.target.value as Font)}>
                  <option value="modern">Modern</option>
                  <option value="mono">Mono</option>
                  <option value="pixel">Pixel</option>
                </select>
              </div>
            </div>
          )}

          {category === 'emulator' && (
            <div className="im-flex-col im-gap-4">
              {EMULATOR_IDS.map((id) => {
                const path = prefs[PATH_KEYS[id]]
                // "detected" while a path is typed means: that path does not work, another install exists
                const works = states?.[id].status === 'configured' || (states?.[id].status === 'detected' && !path)
                const name = EMULATOR_NAMES[id]
                const download = downloadActions(t, [id])[0]
                return (
                  <div className="im-field" key={id}>
                    <label className="im-label">{t('setEmuPathFor', { name })}</label>
                    <div className="im-flex im-gap-2">
                      <input className="im-input" data-testid={`emu-path-${id}`} value={path} onChange={(e) => setEmulatorPath(id, e.target.value)} placeholder={PLACEHOLDERS[id]} />
                      <button className="im-btn" onClick={() => pickPath((p) => setEmulatorPath(id, p))}><Folder size={16} /></button>
                    </div>
                    {id === 'vice' && <div className="im-text-3" style={{ fontSize: 'var(--im-fs-sm)' }}>{t('setEmuViceHint')}</div>}
                    {states && (
                      <div data-testid={`emu-status-${id}`} style={{ fontSize: 'var(--im-fs-sm)', color: works ? 'var(--im-success)' : 'var(--im-warning)' }}>
                        {t(works ? 'emuStatusOk' : 'emuStatusMissing', { name })}
                      </div>
                    )}
                    {states && !works && (
                      <div>
                        <button className="im-btn" onClick={download.onClick}>{download.label}</button>
                      </div>
                    )}
                  </div>
                )
              })}
              {CHOICE_SYSTEMS.map((system) => (
                <div className="im-field" key={system}>
                  <label className="im-label">{t('setEmuChoice', { system: SYSTEM_NAMES[system] })}</label>
                  <select
                    className="im-select"
                    data-testid={`emu-choice-${system}`}
                    value={emulatorChoice[system] ?? ''}
                    onChange={(e) => setEmulatorChoice(system, (e.target.value || null) as EmulatorId | null)}
                  >
                    <option value="">{t('setEmuAsk')}</option>
                    {emulatorsFor(system).map((id) => <option key={id} value={id}>{EMULATOR_NAMES[id]}</option>)}
                  </select>
                </div>
              ))}
              <div className="im-flex im-gap-2" style={{ alignItems: 'center' }}>
                <button className="im-btn" onClick={runDetect}>{t('emuDetect')}</button>
                {detectMsg && <span className="im-text-3" style={{ fontSize: 'var(--im-fs-sm)' }}>{detectMsg}</span>}
              </div>
            </div>
          )}

          {(category === 'storage' || category === 'cloud' || category === 'shortcuts' || category === 'advanced') && (
            <div className="im-center im-text-3 im-grow" style={{ fontSize: 'var(--im-fs-sm)', height: '100%' }}>
              {t('setNotImplemented', { category: t(CATEGORIES.find((c) => c.id === category)!.labelKey) })}
            </div>
          )}
        </div>
      </div>

      <div className="im-dialog-footer">
        <button className="im-btn im-btn--primary" onClick={closeDialog}>{t('btnDone')}</button>
      </div>
    </div>
  )
}
