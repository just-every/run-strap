import {
  planD1Import, createD1ImportJob, applyD1ImportBatches, undoD1Import, resumeD1Import,
  readD1ImportJob, readD1ImportOriginals, readD1ImportUndoReport, rollbackD1Import, d1RequestContext, sha256,
} from '../../modules/import-kit/src/d1/index.ts'
import type { D1ImportContext, D1Database as KitDatabase, ImportMapping, ImportPlan } from '../../modules/import-kit/src/d1/index.ts'
import { formatName, namespace, memberSource } from './csv.ts'
import { mindbodyReportSource, reportFormatName } from './mindbody.ts'
import { destination, mappingVersion, memberTargets, reviewNativeConflicts } from './targets.ts'
import { ImportError, requiredText } from './errors.ts'
import { vagaro } from './vagaro.ts'
import { vagaroArtifact, vagaroOriginalHasIdentity } from './vagaro-workbook.ts'
import type { SourceBundle } from '../../modules/import-kit/src/types.ts'
import { Buffer } from 'node:buffer'
import { wellnessLiving, type WellnessLivingIdentities } from './wellnessliving.ts'
export { ImportError } from './errors.ts'
export type ImportActor = { id: string; email: string; role: string }

const mindbody = { key: 'mindbody', name: formatName, namespace, mappingVersion,
  source(input: Record<string, unknown>): MemberSource {
    if (input.report === undefined) return { bundle: memberSource(input.csv) }
    const report = mindbodyReportSource(input.report)
    return { bundle: report.source, identityHashes: new Set(report.emails.map(sha256)), reportIds: report.ids }
  },
}
const vagaroImporter = { ...vagaro, key: 'vagaro', name: vagaro.formatName,
  async source(input: Record<string, unknown>) {
    const result = await vagaro.source(input)
    return { bundle: result.source, ...result.review, identityHashes: result.identityHashes }
  },
}
const importers = [mindbody, wellnessLiving, vagaroImporter]
type MemberSource = {
  bundle: SourceBundle
  retainedColumns?: string[]
  identities?: WellnessLivingIdentities
  unmappedColumns?: string[]
  identityHashes?: Set<string>
  reportIds?: string[]
}
const matchingImporter = (row: { namespace: string; mapping_version: string }) =>
  importers.find(importer => importer.namespace === row.namespace && importer.mappingVersion === row.mapping_version)

export async function listMemberImports(db: D1Database, actor: ImportActor) {
  if (actor.role !== 'owner') return []
  const registered = importers.map(() => '(namespace=? AND mapping_version=?)').join(' OR ')
  const { results } = await db.prepare(`SELECT id,state,checkpoint,total,fingerprint,error,namespace,mapping_version
    FROM ik_jobs WHERE destination=? AND principal_id=? AND (${registered}) ORDER BY rowid DESC LIMIT 30`)
    .bind(destination, actor.id, ...importers.flatMap(importer => [importer.namespace, importer.mappingVersion]))
    .all<{ id: string; namespace: string; mapping_version: string }>()
  return results.map(({ namespace, mapping_version, ...row }) => ({
    ...row, format: matchingImporter({ namespace, mapping_version })?.name,
  }))
}

export function importContext(db: D1Database, actor: ImportActor, importer: Pick<typeof mindbody, 'namespace' | 'mappingVersion'> = mindbody): D1ImportContext {
  if (actor.role !== 'owner') throw new ImportError('owner_required', 403)
  return {
    destination, namespace: importer.namespace, mappingVersion: importer.mappingVersion,
    storage: { database: db as unknown as KitDatabase, targets: memberTargets },
    batchSize: 10, maxBatches: 1, reversalPolicy: 'preserve-conflicts',
    authorization: { principalId: actor.id, predicate: () => ({
      sql: "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND lower(email)=? AND role='owner' AND status='active')",
      params: [actor.id, actor.email.toLowerCase()],
    }) },
  }
}

/** The unused-person shortcut must leave identities in retained workbooks to verified erasure. */
export async function unusedWorkbookIdentity(db: D1Database, actor: ImportActor, emailHash: string) {
  const scope = 'FROM ik_jobs j JOIN ik_d1_custody_states s ON s.job_id=j.id WHERE j.destination=? AND j.namespace=? AND j.mapping_version=?'
  const params = [destination, vagaro.namespace, vagaro.mappingVersion]
  const { results: jobs } = await db.prepare(`SELECT j.id,j.principal_id,s.revision ${scope}`).bind(...params)
    .all<{ id: string; principal_id: string; revision: number }>()
  const context = d1RequestContext(importContext(db, actor, vagaro))
  const identityHashes = new Set([emailHash])
  for (const job of jobs) {
    if (job.principal_id !== actor.id) return
    const originals = await readD1ImportOriginals(job.id, context)
    if (originals.some(item => item.name === vagaroArtifact && item.original.status === 'retained'
      && vagaroOriginalHasIdentity(Buffer.from(item.original.base64, 'base64'), identityHashes))) return
  }
  const snapshot = JSON.stringify(Object.fromEntries(jobs.map(job => [job.id, job.revision])))
  return { sql: `NOT EXISTS(SELECT 1 ${scope} AND s.revision IS NOT (SELECT value FROM json_each(?) WHERE key=j.id))`, params: [...params, snapshot] }
}
const mapMember: ImportMapping['map'] = record => {
  const payload = record.payload as Record<string, string>
  return { effects: [{ targetKind: 'member', targetId: payload.id,
    value: { ...payload, role: 'member', active: 0, version: 1, erased_at: null, dependencies: '[]', invitations: '[]' } }] }
}
const memberValues = (plan: ImportPlan) => plan.entries.flatMap(entry => entry.effects.map(effect => effect.value as Record<string, any>))

/** The transport authenticates a human session and checks request origin.
 * Current owner authority is also fenced inside every kit transaction. */
export async function importCommand(db: D1Database, actor: ImportActor, name: string, input: Record<string, unknown>): Promise<unknown> {
  if (actor.role !== 'owner') throw new ImportError('owner_required', 403)
  const owner = await db.prepare("SELECT 1 FROM oa_operators WHERE id=? AND lower(email)=? AND role='owner' AND status='active'")
    .bind(actor.id, actor.email.toLowerCase()).first()
  if (!owner) throw new ImportError('owner_required', 403)
  try {
    if (name === 'import.preview' || name === 'import.apply') {
      const format = input.format ?? mindbody.key
      const importer = importers.find(candidate => candidate.key === format)
      if (!importer) throw new ImportError('invalid_import_format', 422, 'Choose a supported member import format')
      if (input.report !== undefined && (importer !== mindbody || input.csv !== undefined || input.csvBase64 !== undefined || input.workbook !== undefined)) {
        throw new ImportError('invalid_import_source', 400, 'Submit one member file at a time')
      }
      const source: MemberSource = await importer.source(input)
      const wellness = source.identities !== undefined
      const context = importContext(db, actor, importer)
      const plan = await planD1Import(source.bundle, { version: importer.mappingVersion, map: mapMember }, d1RequestContext(context))
      // An import can retain identities from skipped rows. Fence the whole-file
      // review at publication, even when no member effect would touch that identity.
      const revision = wellness && name === 'import.apply'
        ? await db.prepare('SELECT version FROM st_meta WHERE id=1').first<number>('version') : undefined
      const members = memberValues(plan)
      const { conflicts, erasedOriginal } = await reviewNativeConflicts(db, members, source.identities)
      const hashes = source.identityHashes !== undefined ? JSON.stringify([...source.identityHashes]) : undefined
      const report = source.reportIds !== undefined
      const fileGuard = hashes === undefined ? undefined : {
        sql: 'NOT EXISTS(SELECT 1 FROM st_erasure_journal WHERE identity_hash IN (SELECT value FROM json_each(?)))'
          + (report ? ' AND NOT EXISTS(SELECT 1 FROM st_people WHERE erased_at IS NOT NULL AND id IN (SELECT value FROM json_each(?)))' : ''),
        params: report ? [hashes, JSON.stringify(source.reportIds)] : [hashes],
      }
      const erasedWorkbook = fileGuard && !await db.prepare(`SELECT 1 WHERE ${fileGuard.sql}`).bind(...fileGuard.params).first()
      const existing = report || (wellness && conflicts.length) ? await db.prepare(
        'SELECT id FROM ik_jobs WHERE destination=? AND namespace=? AND mapping_version=? AND principal_id=? AND fingerprint=?')
        .bind(destination, importer.namespace, importer.mappingVersion, actor.id, plan.fingerprint).first<{ id: string }>() : null
      if (name === 'import.preview') return { format: report ? reportFormatName : importer.name, fingerprint: plan.fingerprint,
        counts: plan.counts, diagnostics: plan.diagnostics, members, conflicts,
        ...(wellness ? { retainedColumns: source.retainedColumns, erasedOriginal } : {}),
        ...(source.unmappedColumns !== undefined ? { unmappedColumns: source.unmappedColumns, erasedOriginal: erasedWorkbook } : {}),
        ...(report && erasedWorkbook ? { blockedOriginal: true } : {}), ...(report && existing ? { jobId: existing.id } : {}) }
      const reviewedFingerprint = requiredText(input.fingerprint, 'fingerprint')
      if (reviewedFingerprint !== plan.fingerprint) throw new ImportError('review_fingerprint_mismatch', 409, 'Preview this exact CSV again before applying')
      if (erasedWorkbook) throw new ImportError('erased_identity', 409, report ? 'An erased member identity cannot be imported again'
        : 'The workbook contains an erased email address. Export a clean file and preview it again.')
      if (!members.length) throw new ImportError(report ? 'no_importable_clients' : 'no_members_to_import', 422,
        report ? 'This report has no clients to import' : 'There are no valid member rows to import')
      if (erasedOriginal) throw new ImportError('erased_identity', 409, 'Remove erased identities from the CSV before importing')
      if (conflicts.some(c => c.reason === 'erased_identity')) throw new ImportError('erased_identity', 409, 'An erased member identity cannot be imported again')
      if ((wellness || report) && conflicts.length && !existing) {
        throw new ImportError('import_conflict', 409, 'Resolve the rows marked for review before importing')
      }
      const request = d1RequestContext(context)
      const guard = request.authorization.predicate
      const authorization = { ...request.authorization, predicate(action: Parameters<typeof guard>[0], dest: string) {
        const owner = guard(action, dest)
        if (fileGuard && (report || action === 'create')) return { sql: `(${owner.sql}) AND (${fileGuard.sql})`, params: [...owner.params ?? [], ...fileGuard.params] }
        if (action !== 'create') return owner
        if (revision !== undefined) return {
          sql: `${owner.sql} AND (SELECT version FROM st_meta WHERE id=1)=?`, params: [...owner.params ?? [], revision],
        }
        return owner
      } }
      const job = await createD1ImportJob(plan, { ...request, authorization, reviewedFingerprint })
      return { job: await applyD1ImportBatches(job.id, report ? { ...request, authorization } : request) }
    }
    if (!['import.rollback', 'import.undo', 'import.resume', 'import.journal'].includes(name)) throw new ImportError('unknown_import_command', 400)
    const jobId = requiredText(input.jobId, 'jobId')
    const binding = await db.prepare('SELECT namespace,mapping_version FROM ik_jobs WHERE id=? AND destination=? AND principal_id=?')
      .bind(jobId, destination, actor.id).first<{ namespace: string; mapping_version: string }>()
    const importer = binding && matchingImporter(binding)
    if (!importer) throw new ImportError('import_job_not_found', 404)
    const context = d1RequestContext(importContext(db, actor, importer))
    if (name === 'import.rollback') return { job: await rollbackD1Import(jobId, context) }
    if (name === 'import.undo') return { job: await undoD1Import(jobId, context) }
    if (name === 'import.resume') return { job: await resumeD1Import(jobId, context) }
    const job = await readD1ImportJob(jobId, context)
    const originals = await readD1ImportOriginals(jobId, context)
    const { results: batches } = await db.prepare('SELECT action,position,end_position,fence FROM ik_batches WHERE job_id=? ORDER BY rowid').bind(jobId).all()
    const undo = await readD1ImportUndoReport(jobId, context, { limit: 1000 })
    await readD1ImportJob(jobId, context)
    return { job, originals, batches, undo }
  } catch (error) {
    if (error instanceof ImportError) throw error
    const message = error instanceof Error ? error.message : ''
    if (message.includes('IMPORT_JOB_NOT_FOUND')) throw new ImportError('import_job_not_found', 404)
    if (/NATIVE_EDIT_CONFLICT|TARGET_REVISION_CONFLICT|SOURCE_ID_CONTENT_CONFLICT|IMPORT_ALREADY_REVERSING|IMPORT_ATOMIC_GUARD|IMPORT_FINAL_GUARD|JOB_BINDING_MISMATCH|OPERATION_KEY_CONFLICT|UNIQUE constraint|IMPORT_NOT_COMPLETED|IMPORT_NOT_COMPLETE|UNDO_REQUIRES|REVERSAL_MODE_CONFLICT/.test(message)) {
      throw new ImportError('import_conflict', 409, 'Import conflicts with current records or authority. Review the journal; later edits and dependent work are preserved.')
    }
    if (/IMPORT_D1_REQUEST_LIMIT|IMPORT_D1_TRANSPORT_LIMIT/.test(message)) throw new ImportError('import_request_limit', 409, 'Resume this import in a new request')
    throw error
  }
}
