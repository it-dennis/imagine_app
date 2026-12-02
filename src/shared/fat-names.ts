// 8.3 names of the FAT12 disks (Atari ST, DOS), used by the disk engine and by the dialogs.

const CHARS = "A-Z0-9!#$%&'()\\-@^_`{}~"
const PART = new RegExp(`^[${CHARS}]{1,8}(\\.[${CHARS}]{1,3})?$`)
const INVALID = new RegExp(`[^${CHARS}]`, 'g')

/** Whether every part of "FOLDER/NAME.EXT" is a valid 8.3 name (letters may be typed in either case). */
export function isFatPath(path: string): boolean {
  const parts = path.split('/').filter((p) => p.length > 0)
  // only ASCII letters are upper-cased: String#toUpperCase would turn "ß" into "SS"
  return parts.length > 0 && parts.every((p) => PART.test(p.replace(/[a-z]/g, (c) => c.toUpperCase())))
}

/** A valid 8.3 suggestion for a file name from the computer: "my notes.text" -> "MYNOTES.TEX". */
export function toFatName(fileName: string): string {
  const upper = fileName.toUpperCase()
  const dot = upper.lastIndexOf('.')
  const clean = (s: string, max: number) => s.replace(INVALID, '').slice(0, max)
  const base = clean(dot > 0 ? upper.slice(0, dot) : upper, 8) || 'FILE'
  const ext = dot > 0 ? clean(upper.slice(dot + 1), 3) : ''
  return ext ? `${base}.${ext}` : base
}
