import { describe, it, expect, afterEach } from 'vitest'
import de from '../../src/renderer/i18n/de.json'
import en from '../../src/renderer/i18n/en.json'
import i18n from '../../src/renderer/i18n'
import { assemble } from '../../src/renderer/lib/lang/assembler'
import { tokenize, DIALECTS } from '../../src/renderer/lib/lang/basic'

afterEach(() => i18n.changeLanguage('de'))

describe('translations', () => {
  it('German and English define exactly the same keys', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort())
  })

  it('every entry has the same placeholders in both languages', () => {
    const slots = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort()
    for (const k of Object.keys(de) as (keyof typeof de)[]) expect(slots(en[k]), k).toEqual(slots(de[k]))
  })

  it('the English file contains no German leftovers in messages', () => {
    for (const [k, v] of Object.entries(en)) expect(v, k).not.toMatch(/[äöüß]|\b(nicht|Zeile|Datei|ist|wird)\b/)
  })
})

describe('compiler messages follow the interface language', () => {
  it('assembler errors', async () => {
    expect(assemble('lda #300').errors[0].message).toMatch(/passt nicht in ein Byte/)
    await i18n.changeLanguage('en')
    expect(assemble('lda #300').errors[0].message).toMatch(/does not fit in a byte/)
  })

  it('BASIC errors', async () => {
    const v2 = DIALECTS.v2
    await i18n.changeLanguage('en')
    expect(tokenize('print 1', v2).errors[0].message).toMatch(/line number/i)
  })
})
