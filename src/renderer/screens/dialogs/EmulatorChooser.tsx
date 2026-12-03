import React from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '../../state/ui.store'
import { EMULATOR_NAMES, SYSTEM_NAMES } from '../../../shared/emulators'
import { Terminal, Close } from '../../components/icons'

/** Asks which emulator should run a system when more than one installed one can. */
export const EmulatorChooser: React.FC = () => {
  const { t } = useTranslation()
  const question = useUIStore((s) => s.emulatorQuestion)
  if (!question) return null

  return (
    <div
      style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 150 }}
      onClick={(e) => { if (e.target === e.currentTarget) question.answer(null) }}
    >
      <div className="im-dialog" role="dialog" data-testid="emulator-chooser" style={{ minWidth: 420, maxWidth: 480 }}>
        <div className="im-dialog-header">
          <span className="im-dialog-icon"><Terminal size={18} /></span>
          <span className="im-dialog-title" style={{ flex: 1 }}>{t('emuChooseTitle', { system: SYSTEM_NAMES[question.system] })}</span>
          <button className="im-btn im-btn--icon im-btn--ghost" onClick={() => question.answer(null)}><Close size={16} /></button>
        </div>
        <div className="im-dialog-body">
          <div className="im-flex im-gap-2">
            {question.options.map((id) => (
              <button key={id} className="im-btn im-btn--primary" onClick={() => question.answer(id)}>
                {EMULATOR_NAMES[id]}
              </button>
            ))}
          </div>
          <div className="im-text-3" style={{ fontSize: 'var(--im-fs-sm)', marginTop: 'var(--im-s-3)' }}>{t('emuChooseHint')}</div>
        </div>
        <div className="im-dialog-footer">
          <button className="im-btn" onClick={() => question.answer(null)}>{t('btnCancel')}</button>
        </div>
      </div>
    </div>
  )
}
