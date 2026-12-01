import { Buffer } from 'node:buffer'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index.ts'
import type { Diagnostic, SourceBundle, SourceRecord } from '../../modules/import-kit/src/types.ts'
import { parseCsv } from './csv.ts'
import { ImportError, requiredText } from './errors.ts'

export const wellnessLivingArtifact = 'wellnessliving-all-clients.csv'
const artifact = wellnessLivingArtifact
const maxBytes = 1_000_000
const decoder = new TextDecoder('utf-8', { fatal: true })
const idPrefix = 'wellnessliving-'
const maxClientId = 100 - idPrefix.length
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const normalizedHeading = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()

export type WellnessLivingIdentities = { emails: Set<string>; memberIds: Set<string> }

export function wellnessLivingOriginalMatches(bytes: Uint8Array, name: string, emails: ReadonlySet<string>, memberId: string) {
  if (name !== artifact) return false
  const [header, ...rows] = parseCsv(decoder.decode(bytes))
  const idColumn = header?.cells.findIndex(value => normalizedHeading(value) === 'client id') ?? -1
  return rows.some(({ cells }) => cells.some(value => emails.has(value.trim().toLowerCase()))
    || (idColumn >= 0 && idPrefix + cells[idColumn]?.trim() === memberId))
}

export const wellnessLiving = {
  key: 'wellnessliving',
  name: 'WellnessLiving All Clients CSV',
  namespace: 'strap.wellnessliving.all-clients.csv.v1',
  mappingVersion: 'wellnessliving-all-clients-v1',
  source: wellnessLivingSource,
}

export async function wellnessLivingUpload(request: Request) {
  // Multipart framing and the browser's file name add a small amount to the file.
  const limit = maxBytes + 16_384
  if (Number(request.headers.get('content-length')) > limit) throw oversizedCsv()
  const contentType = request.headers.get('content-type')
  const reader = request.body?.getReader()
  if (!contentType || !reader) throw invalidUpload()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw oversizedCsv()
    }
    chunks.push(value)
  }
  let fields: FormData
  try {
    fields = await new Response(Buffer.concat(chunks, size), { headers: { 'content-type': contentType } }).formData()
  } catch {
    throw invalidUpload()
  }
  const files = fields.getAll('wellnessLivingFile')
  const file = files[0]
  if (files.length !== 1 || !file || typeof file === 'string' || !file.size) throw invalidUpload()
  if (file.size > maxBytes) throw oversizedCsv()
  return { format: wellnessLiving.key, csvBase64: Buffer.from(await file.arrayBuffer()).toString('base64') }
}

function invalidUpload() {
  return new ImportError('invalid_csv', 422, 'Choose a WellnessLiving All Clients CSV file')
}

function oversizedCsv() {
  return new ImportError('csv_too_large', 413, 'Member CSV is limited to 1,000,000 UTF-8 bytes')
}

function sourceBytes(input: Record<string, unknown>) {
  if (input.csvBase64 === undefined) return Buffer.from(requiredText(input.csv, 'csv'), 'utf8')
  const base64 = requiredText(input.csvBase64, 'csv')
  if (base64.length > 4 * Math.ceil(maxBytes / 3)) throw oversizedCsv()
  const bytes = Buffer.from(base64, 'base64')
  if (input.csv !== undefined || !bytes.length || bytes.toString('base64') !== base64) {
    throw new ImportError('invalid_csv', 422, 'Use one valid CSV source')
  }
  return bytes
}

function wellnessLivingSource(input: Record<string, unknown>) {
  const bytes = sourceBytes(input)
  if (bytes.length > maxBytes) throw oversizedCsv()
  let csv: string
  try {
    csv = decoder.decode(bytes)
  } catch {
    throw new ImportError('invalid_csv', 422, 'Select the CSV download encoded as UTF-8')
  }
  if (csv.includes('\0')) throw new ImportError('invalid_csv', 422, 'Select the CSV download from WellnessLiving')
  const [header, ...rows] = parseCsv(csv)
  const headings = header?.cells.map(normalizedHeading) ?? []
  const column = (...names: string[]) => {
    const matches = headings.flatMap((heading, index) => names.includes(heading) ? [index] : [])
    if (matches.length > 1) throw new ImportError('invalid_csv_headers', 422, `Select one column for ${names[0]}`)
    return matches[0] ?? -1
  }
  const clientId = column('client id')
  const emailAddress = column('email', 'email address', 'client email', 'email/username')
  const firstName = column('first name')
  const lastName = column('last name')
  const fullName = column('client', 'client name', 'name')
  if (clientId < 0 || emailAddress < 0 || (fullName < 0 && (firstName < 0 || lastName < 0))) {
    throw new ImportError('invalid_csv_headers', 422, 'Include Client ID and Email, plus Client Name or both First Name and Last Name')
  }
  if (!rows.length || rows.length > 1000) throw new ImportError('invalid_member_count', 422, 'Import between 1 and 1000 client rows')
  const splitName = firstName >= 0 && lastName >= 0
  const mapped = new Set([clientId, emailAddress, fullName, ...(splitName ? [firstName, lastName] : [])])
  const retainedColumns = header.cells.flatMap((value, index) => mapped.has(index) ? [] : [value.trim() || `Column ${index + 1}`])

  const diagnostics: Diagnostic[] = []
  const skip = (line: number, code: string, reason: string) => {
    diagnostics.push({ severity: 'warning', code, message: `Line ${line} skipped. ${reason}`, location: { artifact, row: line } })
  }
  const candidates = []
  const seen = new Set<string>()
  const ids = new Map<string, number>(), emails = new Map<string, number>()
  const identities: WellnessLivingIdentities = { emails: new Set(), memberIds: new Set() }
  for (const { cells, line } of rows) {
    const field = (index: number) => cells[index]?.trim() ?? ''
    const sourceId = field(clientId)
    const hasId = /^[a-zA-Z0-9]{1,100}$/.test(sourceId)
    if (hasId) identities.memberIds.add(idPrefix + sourceId)
    for (const value of cells) {
      const address = value.trim().toLowerCase()
      if (address.length <= 254 && emailPattern.test(address)) identities.emails.add(address)
    }
    if (cells.every(value => !value.trim())) {
      skip(line, 'blank_row', 'The row is empty.')
      continue
    }
    if (cells.length !== headings.length) {
      skip(line, 'invalid_csv_row', 'The row has a different number of fields than the header.')
      continue
    }
    const name = (splitName ? [field(firstName), field(lastName)].filter(Boolean).join(' ') : '') || field(fullName)
    const email = field(emailAddress).toLowerCase()
    if (!hasId || sourceId.length > maxClientId) {
      skip(line, 'invalid_client_id', `Use a Client ID with 1 to ${maxClientId} letters or digits.`)
      continue
    }
    if (!name || name.length > 160 || /[\u0000-\u001f\u007f]/.test(name)) {
      skip(line, 'invalid_client_name', 'Use a client name of at most 160 characters with no line breaks or control characters.')
      continue
    }
    if (email.length > 254 || !emailPattern.test(email)) {
      skip(line, 'invalid_client_email', 'A valid email is required.')
      continue
    }
    const payload = { id: idPrefix + sourceId, name, email }
    const payloadHash = sha256(canonicalJson(payload))
    if (seen.has(payloadHash)) {
      skip(line, 'duplicate_row', 'The same client ID, name and email already appear in the file.')
      continue
    }
    seen.add(payloadHash)
    candidates.push({ sourceId, payload, payloadHash, line })
    ids.set(sourceId, (ids.get(sourceId) ?? 0) + 1)
    emails.set(email, (emails.get(email) ?? 0) + 1)
  }

  const records: SourceRecord[] = []
  const artifactHash = sha256(bytes)
  for (const { line, ...candidate } of candidates) {
    if (ids.get(candidate.sourceId)! > 1 || emails.get(candidate.payload.email)! > 1) {
      skip(line, 'conflicting_client', 'Different clients share this Client ID or email. Resolve the conflict before importing these clients.')
      continue
    }
    records.push({ ...candidate, namespace: wellnessLiving.namespace, kind: 'member', artifactHash, location: { artifact, row: line } })
  }
  diagnostics.sort((a, b) => a.location!.row! - b.location!.row!)
  const bundle: SourceBundle = { records, diagnostics, artifacts: [{ name: artifact, sha256: artifactHash, size: bytes.length,
    original: { status: 'available', base64: bytes.toString('base64') } }] }
  return { bundle, retainedColumns, identities }
}
