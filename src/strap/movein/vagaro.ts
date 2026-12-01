import { Buffer } from 'node:buffer'
import { zipSync } from 'fflate'
import { readSheet, type Row } from 'read-excel-file/universal'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index.ts'
import type { Diagnostic, SourceBundle, SourceRecord } from '../../modules/import-kit/src/types.ts'
import { ImportError, requiredText } from './errors.ts'
import { inspectVagaroWorkbook, maxWorkbookRows, vagaroArtifact as artifact, workbookTooLarge } from './vagaro-workbook.ts'

const namespace = 'strap.vagaro.customer-list.v1'
const maxBytes = 1_000_000

export const vagaro = {
  namespace,
  mappingVersion: 'vagaro-customers-v1',
  formatName: 'Vagaro Customer List',
  async source(input: Record<string, unknown>) {
    const base64 = requiredText(input.workbook, 'workbook')
    if (base64.length > Math.ceil(maxBytes / 3) * 4) throw workbookTooLarge()
    const bytes = Buffer.from(base64, 'base64')
    if (bytes.length > maxBytes) throw workbookTooLarge()
    if (bytes.toString('base64') !== base64) throw invalidWorkbook()
    const { rows, identityHashes } = await workbookRows(bytes)
    const header = rows.findIndex(row => {
      const columns = row.map(cell => text(cell).toLowerCase())
      return columns.includes('name') && columns.includes('email')
    })
    if (header < 0) throw new ImportError('invalid_vagaro_headers', 422, 'The Vagaro Customer List must have Name and Email columns')
    const columns = rows[header].map(cell => text(cell).toLowerCase())
    const nameColumn = columns.indexOf('name'), emailColumn = columns.indexOf('email')
    if (nameColumn !== columns.lastIndexOf('name') || emailColumn !== columns.lastIndexOf('email')) {
      throw new ImportError('invalid_vagaro_headers', 422, 'The Vagaro Customer List must have one Name and one Email column')
    }
    const customerRows = rows.slice(header + 1)
    if (customerRows.length > maxWorkbookRows) throw new ImportError('invalid_member_count', 422, 'Import up to 1,000 Vagaro customer rows at a time')

    const artifactHash = sha256(bytes)
    const records: SourceRecord[] = [], diagnostics: Diagnostic[] = [], seen = new Set<string>()
    for (const [index, row] of customerRows.entries()) {
      if (row.every(cell => cell === null || cell === '')) continue
      const location = { artifact, row: header + index + 2 }
      const name = text(row[nameColumn]), email = text(row[emailColumn]).toLowerCase()
      const validEmail = email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      if (validEmail) identityHashes.add(sha256(email))
      let reason = ''
      if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) reason = 'missing or invalid name'
      else if (!validEmail) reason = 'missing or invalid email'
      else if (seen.has(email)) reason = 'duplicate email, using the first valid row'
      if (reason) {
        diagnostics.push({ severity: 'warning', code: 'vagaro_row_skipped', message: `Row ${location.row} skipped: ${reason}.`, location })
        continue
      }
      seen.add(email)
      // The Customer List report does not expose a customer ID.
      const id = `vagaro-${sha256(email)}`
      const payload = { id, name, email }
      records.push({ namespace, kind: 'member', sourceId: id, payload, payloadHash: sha256(canonicalJson(payload)), artifactHash, location })
    }
    const columnCount = Math.max(rows[header].length, ...customerRows.map(row => row.length))
    const unmappedColumns = Array.from({ length: columnCount }, (_, index) => index).flatMap(index => {
      if (index === nameColumn || index === emailColumn) return []
      const label = text(rows[header][index])
      if (label) return [label]
      return customerRows.some(row => row[index] != null && row[index] !== '') ? [`Unlabeled column ${index + 1}`] : []
    })
    const source: SourceBundle = { records, diagnostics, artifacts: [{ name: artifact, sha256: artifactHash, size: bytes.length,
      original: { status: 'available', base64 } }] }
    return { source, review: { unmappedColumns }, identityHashes }
  },
}

const text = (cell: unknown) => typeof cell === 'string' ? cell.trim() : ''
const invalidWorkbook = () => new ImportError('invalid_vagaro_workbook', 422, 'Choose an Excel (.xlsx) workbook from the Vagaro Customer List report')

export async function vagaroUpload(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length')) > maxBytes + 8192) throw workbookTooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw invalidWorkbook()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes + 8192) {
      await reader.cancel()
      throw workbookTooLarge()
    }
    parts.push(value)
  }
  let file: FormDataEntryValue | null
  try {
    const form = await new Response(new Blob(parts), { headers: { 'content-type': request.headers.get('content-type')! } }).formData()
    file = form.get('workbook')
  } catch { throw invalidWorkbook() }
  if (!file || typeof file === 'string' || !file.size) throw invalidWorkbook()
  if (file.size > maxBytes) throw workbookTooLarge()
  return { format: 'vagaro', workbook: Buffer.from(await file.arrayBuffer()).toString('base64') }
}

async function workbookRows(bytes: Uint8Array): Promise<{ rows: Row[]; identityHashes: Set<string> }> {
  try {
    const { entries, identityHashes } = inspectVagaroWorkbook(bytes)
    // Store XML without compression for the reader so large sheets need no nested Web Worker.
    const rows = await readSheet(new Blob([zipSync(entries, { level: 0 })]))
    return { rows, identityHashes }
  } catch (error) {
    if (error instanceof ImportError) throw error
    throw invalidWorkbook()
  }
}
