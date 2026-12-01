import { unzipSync } from 'fflate'
// @ts-expect-error saxen does not publish TypeScript declarations.
import { Parser } from 'saxen'
import { sha256 } from '../../modules/import-kit/src/d1/index.ts'
import { ImportError } from './errors.ts'

export const vagaroArtifact = 'vagaro-customer-list.xlsx'
export const maxWorkbookRows = 1000
export const workbookTooLarge = () => new ImportError('vagaro_workbook_too_large', 413, 'The Vagaro Customer List workbook is limited to 1 MB')

const localName = (tag: string) => tag.slice(tag.lastIndexOf(':') + 1)
const emailPattern = /[\p{L}\p{N}._%+!'#$&*/=?^`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu

/** Review worksheet text and shared strings before the spreadsheet reader can allocate its grid. */
export function inspectVagaroWorkbook(bytes: Uint8Array) {
  let expandedBytes = 0, files = 0
  const entries = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (++files > 100 || (expandedBytes += originalSize) > 8_000_000) throw workbookTooLarge()
    return name.endsWith('.xml') || name.endsWith('.xml.rels')
  } })
  const emails = new Set<string>()
  const collectEmails = (value: string) => {
    const normalized = value.trim().toLowerCase()
    if (normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) emails.add(normalized)
    for (const email of normalized.matchAll(emailPattern)) {
      if (email[0].length <= 254) emails.add(email[0])
    }
    if (emails.size > 10_000) throw new ImportError('invalid_member_count', 422, 'The workbook contains too many email addresses')
  }
  const decoder = new TextDecoder()
  for (const content of Object.values(entries)) {
    const parser = new Parser()
    let inSheetData = false, container = '', cellText = '', inText = false
    parser.on('error', (error: Error) => { throw error })
    parser.on('openTag', (qualified: string, attributes: () => Record<string, string>, decode: (value: string) => string) => {
      const tag = localName(qualified)
      if (tag === 'sheetData') inSheetData = true
      if (inSheetData && (tag === 'row' || tag === 'c')) {
        const refs = Object.entries(attributes()).filter(([key]) => localName(key) === 'r')
        if (tag === 'c' || refs.length) {
          const ref = refs.length === 1 ? decode(refs[0][1]) : ''
          const row = tag === 'row' ? /^([1-9][0-9]*)$/.exec(ref) : /^(?:[A-Z]|A[A-Z]|B[A-L])([1-9][0-9]*)$/.exec(ref)
          if (!row || Number(row[1]) > maxWorkbookRows + 20) {
            throw new ImportError('invalid_member_count', 422, 'The workbook exceeds the supported customer row or column range')
          }
        }
      }
      if (!container && (tag === 'si' || inSheetData && tag === 'c')) container = tag
      if (container && ['t', 'v', 'f'].includes(tag)) inText = true
      if (tag === 'Relationship') {
        const target = attributes().Target
        if (target?.startsWith('mailto:')) collectEmails(decode(target).slice(7))
      }
    })
    parser.on('text', (value: string, decode: (value: string) => string) => {
      if (inText) cellText += decode(value)
    })
    parser.on('cdata', (value: string) => { if (inText) cellText += value })
    parser.on('closeTag', (qualified: string) => {
      const tag = localName(qualified)
      if (tag === 'sheetData') inSheetData = false
      if (['t', 'v', 'f'].includes(tag)) inText = false
      if (tag === container) {
        collectEmails(cellText)
        container = cellText = ''
      }
    })
    parser.write(decoder.decode(content))
    parser.end()
  }
  return { entries, identityHashes: new Set([...emails].map(sha256)) }
}

export function vagaroOriginalHasIdentity(bytes: Uint8Array, identityHashes: ReadonlySet<string>): boolean {
  try {
    return [...inspectVagaroWorkbook(bytes).identityHashes].some(hash => identityHashes.has(hash))
  } catch {
    // A previously retained workbook we can no longer read may still hold the address.
    return true
  }
}
