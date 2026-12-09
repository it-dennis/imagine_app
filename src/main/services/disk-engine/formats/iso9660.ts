import type { DiskFile } from '../../../../shared/types'
import type { DiskFormatPlugin, DiskInfo } from '../types'

// Read-only ISO9660 (Level 1) browsing. Creating a new ISO goes through the
// dedicated iso-writer (a whole-folder-to-image build), not writeFile/format,
// since ISO mastering isn't an incremental "format blank, add files" process.

const SECTOR = 2048
const PVD_SECTOR = 16

function readDirectory(
  buf: Buffer, extentLBA: number, dataLength: number, prefix: string, out: DiskFile[], seen = new Set<number>(),
): void {
  if (seen.has(extentLBA)) return // a damaged image can link a folder into itself
  seen.add(extentLBA)
  let pos = extentLBA * SECTOR
  const end = Math.min(pos + dataLength, buf.length)
  while (pos < end) {
    const sectorEnd = Math.ceil((pos + 1) / SECTOR) * SECTOR
    let p = pos
    while (p < sectorEnd) {
      const len = buf[p]
      if (len === 0 || len < 34 || p + len > buf.length) break // end of the sector, or a record that does not fit
      const flags = buf[p + 25]
      const nameLen = buf[p + 32]
      const nameBytes = buf.subarray(p + 33, p + 33 + nameLen)
      const isDir = (flags & 2) !== 0
      const isSelfOrParent = nameLen === 1 && (nameBytes[0] === 0 || nameBytes[0] === 1)
      if (!isSelfOrParent) {
        let name = nameBytes.toString('ascii')
        if (!isDir) name = name.replace(/;\d+$/, '')
        const childExtent = buf.readUInt32LE(p + 2)
        const childLength = buf.readUInt32LE(p + 10)
        const path = prefix ? `${prefix}/${name}` : name
        out.push({
          name,
          type: isDir ? 'DIR' : 'FILE',
          sizeBytes: isDir ? 0 : childLength,
          blocks: isDir ? 0 : Math.ceil(childLength / SECTOR),
          path,
        })
        if (isDir) readDirectory(buf, childExtent, childLength, path, out, seen)
      }
      p += len
    }
    pos = sectorEnd
  }
}

/** Checks for the "CD001" signature of the primary volume descriptor and returns where the root directory is. */
function readRoot(buffer: Buffer): { extent: number; length: number } {
  const pvdOffset = PVD_SECTOR * SECTOR
  if (buffer.length < pvdOffset + SECTOR) {
    throw new Error(buffer.length === 0 ? 'The image file is empty.' : 'This is not an ISO 9660 image: the file is too small.')
  }
  if (buffer[pvdOffset] !== 1 || buffer.toString('ascii', pvdOffset + 1, pvdOffset + 6) !== 'CD001') {
    throw new Error('This is not an ISO 9660 image: the volume descriptor is missing.')
  }
  return { extent: buffer.readUInt32LE(pvdOffset + 156 + 2), length: buffer.readUInt32LE(pvdOffset + 156 + 10) }
}

async function parse(buffer: Buffer): Promise<DiskInfo> {
  readRoot(buffer)
  const pvdOffset = PVD_SECTOR * SECTOR
  const label = buffer.toString('ascii', pvdOffset + 40, pvdOffset + 72).trim()
  const totalSectors = buffer.readUInt32LE(pvdOffset + 80)
  return {
    label,
    id: '',
    capacityBytes: totalSectors * SECTOR,
    freeBytes: 0,
  }
}

async function listFiles(buffer: Buffer): Promise<DiskFile[]> {
  const root = readRoot(buffer)
  const out: DiskFile[] = []
  readDirectory(buffer, root.extent, root.length, '', out)
  return out
}

function findRecord(buf: Buffer, extentLBA: number, dataLength: number, segments: string[]): { extent: number; length: number; isDir: boolean } | null {
  const [head, ...rest] = segments
  let pos = extentLBA * SECTOR
  const end = Math.min(pos + dataLength, buf.length)
  while (pos < end) {
    const sectorEnd = Math.ceil((pos + 1) / SECTOR) * SECTOR
    let p = pos
    while (p < sectorEnd) {
      const len = buf[p]
      if (len === 0 || len < 34 || p + len > buf.length) break // end of the sector, or a record that does not fit
      const flags = buf[p + 25]
      const nameLen = buf[p + 32]
      const nameBytes = buf.subarray(p + 33, p + 33 + nameLen)
      const isDir = (flags & 2) !== 0
      const isSelfOrParent = nameLen === 1 && (nameBytes[0] === 0 || nameBytes[0] === 1)
      if (!isSelfOrParent) {
        let name = nameBytes.toString('ascii')
        if (!isDir) name = name.replace(/;\d+$/, '')
        if (name === head) {
          const childExtent = buf.readUInt32LE(p + 2)
          const childLength = buf.readUInt32LE(p + 10)
          if (rest.length === 0) return { extent: childExtent, length: childLength, isDir }
          if (isDir) return findRecord(buf, childExtent, childLength, rest)
          return null
        }
      }
      p += len
    }
    pos = sectorEnd
  }
  return null
}

async function readFile(buffer: Buffer, path: string): Promise<Buffer> {
  const root = readRoot(buffer)
  const found = findRecord(buffer, root.extent, root.length, path.split('/'))
  if (!found || found.isDir) throw new Error(`File "${path}" not found.`)
  if (found.extent * SECTOR + found.length > buffer.length) throw new Error(`The image is incomplete: "${path}" reaches beyond the end of the file.`)
  return buffer.subarray(found.extent * SECTOR, found.extent * SECTOR + found.length)
}

async function notSupported(): Promise<never> {
  throw new Error('ISO images are created with the "Create ISO" command, not by writing into an existing image.')
}

export const isoPlugin: DiskFormatPlugin = {
  id: 'iso',
  systems: ['dos'],
  capabilities: { read: true, write: false, format: false },
  parse,
  listFiles,
  readFile,
  writeFile: notSupported,
  deleteFile: notSupported,
  format: notSupported,
}
