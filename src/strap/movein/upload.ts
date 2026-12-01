import { ImportError } from './errors'
import { vagaroUpload } from './vagaro'
import { wellnessLivingUpload } from './wellnessliving'

const limit = 1_000_000 + 16_384
const oversized = () => new ImportError('import_file_too_large', 413, 'Member import files are limited to 1,000,000 bytes')
const invalid = () => new ImportError('invalid_import_file', 422, 'Choose one supported member import file')

export async function memberUpload(request: Request) {
  if (Number(request.headers.get('content-length')) > limit) throw oversized()
  const reader = request.body?.getReader()
  if (!reader) throw invalid()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw oversized()
    }
    parts.push(value)
  }
  let fields: FormData
  try {
    fields = await new Response(new Blob(parts), { headers: { 'content-type': request.headers.get('content-type')! } }).formData()
  } catch {
    throw invalid()
  }
  const workbook = fields.has('workbook')
  if (workbook === fields.has('wellnessLivingFile')) throw invalid()
  return workbook ? vagaroUpload(fields) : wellnessLivingUpload(fields)
}
