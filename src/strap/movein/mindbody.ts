import { Buffer } from 'node:buffer'
import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5'
import type { Diagnostic, SourceBundle } from '../../modules/import-kit/src/types.ts'
import { memberArtifact, memberFields, memberFileLimit, memberRecord, memberRowLimit, validMember } from './csv.ts'
import { ImportError, requiredText } from './errors.ts'

export const reportFormatName = 'Mindbody Mailing Lists · Sales List'
export const reportArtifactName = 'mindbody-sales-list.xls'
const headings = [
  ['id', 'client id'],
  ['first name'],
  ['last name'],
  ['e-mail', 'email', 'e-mail address', 'email address'],
]
const headerText = (cell: string) => cell.toLowerCase().replace(/\s+/g, ' ')

function isElement(node: Html.Node): node is Html.Element {
  return 'tagName' in node
}

function* descendants(root: Html.ParentNode): Generator<Html.ChildNode> {
  const stack = [...root.childNodes].reverse()
  while (stack.length) {
    const node = stack.pop()!
    yield node
    if (isElement(node) && !['script', 'style'].includes(node.tagName)) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
    }
  }
}

function reportTables(text: string) {
  const tables = []
  for (const table of descendants(parse(text))) {
    if (!isElement(table) || table.tagName !== 'table') continue
    const rows = table.childNodes.flatMap(section => isElement(section) && ['thead', 'tbody', 'tfoot'].includes(section.tagName)
      ? section.childNodes : [section])
      .filter((row): row is Html.Element => isElement(row) && row.tagName === 'tr')
      .map((row, index) => {
        const fields = row.childNodes.filter((cell): cell is Html.Element => isElement(cell) && ['td', 'th'].includes(cell.tagName))
        const cells = fields.map(cell => Array.from(descendants(cell), node => 'value' in node ? node.value : '').join('').trim())
        return { cells, merged: fields.some(cell => cell.attrs.some(attr => ['colspan', 'rowspan'].includes(attr.name) && attr.value !== '1')),
          line: index + 1 }
      })
    const header = rows.findIndex(row => !row.merged && headings.every(aliases =>
      row.cells.some(cell => aliases.includes(headerText(cell)))))
    if (header !== -1) tables.push({ header: rows[header].cells, rows: rows.slice(header + 1) })
  }
  return tables
}

function decodeReport(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return new TextDecoder('windows-1252').decode(bytes) }
}

function salesList(bytes: Buffer) {
  const text = decodeReport(bytes)
  const tables = text.includes('\0') ? [] : reportTables(text)
  if (tables.length !== 1) {
    throw new ImportError('invalid_report_headers', 422, 'Expected one Mindbody Sales List table with ID, First Name, Last Name and Email columns')
  }
  const [{ header, rows }] = tables
  const indexes = headings.map(aliases => header.flatMap((cell, index) =>
    aliases.includes(headerText(cell)) ? [index] : []))
  if (indexes.some(matches => matches.length !== 1)) {
    throw new ImportError('invalid_report_headers', 422, 'Mindbody Sales List has duplicate client columns')
  }
  if (rows.length > memberRowLimit) throw new ImportError('invalid_member_count', 422, 'Export at most 1,000 clients at a time')

  const [id, first, last, email] = indexes.map(([index]) => index)
  return { header, rows, id, first, last, email }
}

export function reportContainsMember(bytes: Uint8Array, memberId: string, emails: ReadonlySet<string>) {
  const { rows, id } = salesList(Buffer.from(bytes))
  return rows.some(({ cells }) => cells[id] === memberId || cells.some(cell => emails.has(cell.toLowerCase())))
}

export function mindbodyReportSource(value: unknown): { source: SourceBundle; ids: string[]; emails: string[] } {
  const base64 = requiredText(value, 'report')
  if (base64.length > Math.ceil(memberFileLimit / 3) * 4) {
    throw new ImportError('report_too_large', 413, 'Mindbody export is limited to 1 MB')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > memberFileLimit) throw new ImportError('report_too_large', 413, 'Mindbody export is limited to 1 MB')
  if (!bytes.length || bytes.toString('base64') !== base64) {
    throw new ImportError('invalid_report', 422, 'Upload the original Mindbody Sales List .xls file')
  }
  const { header, rows, id, first, last, email } = salesList(bytes)
  const artifact = memberArtifact(reportArtifactName, bytes)
  const diagnostics: Diagnostic[] = []
  const warn = (line: number, code: string, reason: string) => diagnostics.push({
    severity: 'warning', code, message: `Report row ${line}: ${reason}`, location: { artifact: artifact.name, row: line },
  })
  const clients = rows.flatMap(({ cells, line, merged }) => {
    if (cells.every(cell => !cell)) return []
    if (merged || cells.length !== header.length) {
      warn(line, 'invalid_client_row', 'Skipped a row that does not match the Sales List columns.')
      return []
    }
    return [{ line, payload: memberFields(cells[id], cells[first], cells[last], cells[email]) }]
  })

  // Review ambiguous identities before mapping anything, even if one row is invalid.
  const ids = new Map<string, Set<string>>(), emails = new Map<string, Set<string>>()
  for (const { payload } of clients) {
    if (payload.id) {
      const identities = ids.get(payload.id) ?? new Set<string>()
      identities.add(JSON.stringify([payload.name, payload.email]))
      ids.set(payload.id, identities)
    }
    if (payload.email) {
      const identities = emails.get(payload.email) ?? new Set<string>()
      identities.add(payload.id)
      emails.set(payload.email, identities)
    }
  }
  const seen = new Set<string>(), records = []
  for (const { line, payload } of clients) {
    if (!validMember(payload)) {
      warn(line, 'invalid_client_row', payload.email
        ? 'Skipped a client with an invalid ID, name or email address.'
        : 'Skipped a client without an email address.')
    } else if (ids.get(payload.id)!.size > 1 || emails.get(payload.email)!.size > 1) {
      warn(line, 'ambiguous_client', 'Skipped a client whose ID or email conflicts with another row.')
    } else if (seen.has(payload.id)) {
      warn(line, 'duplicate_client', 'Skipped a repeat of the same client.')
    } else {
      seen.add(payload.id)
      records.push(memberRecord(artifact, line, payload))
    }
  }
  const mapped = new Set([id, first, last, email])
  const unused = header.flatMap((label, index) => mapped.has(index) ? [] : [label || `Column ${index + 1} (unnamed)`])
  if (unused.length) diagnostics.push({
    severity: 'warning', code: 'unused_report_columns',
    message: `Kept in the original file only: ${unused.join(', ')}.`,
  })
  return { source: { records, diagnostics, artifacts: [artifact] },
    ids: [...new Set(rows.map(row => row.cells[id]).filter(Boolean))],
    emails: [...new Set(rows.flatMap(row => row.cells.filter(cell => cell.includes('@')).map(cell => cell.toLowerCase())))],
  }
}
