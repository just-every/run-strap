import {
  planD1Import, createD1ImportJob, applyD1ImportBatches, undoD1Import, resumeD1Import,
  readD1ImportJob, readD1ImportOriginals, readD1ImportUndoReport, rollbackD1Import, d1RequestContext,
} from '../../modules/import-kit/src/d1/index.ts'
import type { D1ImportContext, D1Database as KitDatabase, ImportMapping, ImportPlan } from '../../modules/import-kit/src/d1/index.ts'
import { formatName, namespace, memberSource } from './csv.ts'
import { destination, mappingVersion, memberTargets, nativeConflicts } from './targets.ts'
import { ImportError, requiredText } from './errors.ts'
import { vagaro } from './vagaro.ts'
import { vagaroArtifact, vagaroOriginalHasIdentity } from './vagaro-workbook.ts'
import { Buffer } from 'node:buffer'
export { ImportError } from './errors.ts'
export type ImportActor = { id: string; email: string; role: string }

const mindbody = { namespace, mappingVersion, formatName, source: (input: Record<string, unknown>) => ({
  source: memberSource(input.csv), review: {}, identityHashes: undefined,
}) }
const formats = [mindbody, vagaro]
const jobScope = `destination=? AND principal_id=? AND (${formats.map(() => '(namespace=? AND mapping_version=?)').join(' OR ')})`
const jobScopeValues = (principalId: string) => [destination, principalId, ...formats.flatMap(f => [f.namespace, f.mappingVersion])]

export async function memberImportJobs(db: D1Database, principalId: string) {
  return (await db.prepare(`SELECT id,state,checkpoint,total,fingerprint,error FROM ik_jobs WHERE ${jobScope} ORDER BY rowid DESC LIMIT 30`)
    .bind(...jobScopeValues(principalId)).all()).results
}

export function importContext(db: D1Database, actor: ImportActor, format: Pick<typeof mindbody, 'namespace' | 'mappingVersion'> = mindbody): D1ImportContext {
  if (actor.role !== 'owner') throw new ImportError('owner_required', 403)
  return {
    destination, namespace: format.namespace, mappingVersion: format.mappingVersion,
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
const mapMember: ImportMapping['map'] = record => ({
  effects: [{ targetKind: 'member', targetId: record.sourceId,
    value: { ...(record.payload as Record<string, string>), role: 'member', active: 0, version: 1, erased_at: null,
      dependencies: '[]', invitations: '[]' } }],
})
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
      const format = input.format === 'vagaro' ? vagaro : mindbody
      const context = d1RequestContext(importContext(db, actor, format))
      const { source, review, identityHashes } = await format.source(input)
      const plan = await planD1Import(source, { version: format.mappingVersion, map: mapMember }, context)
      const members = memberValues(plan), conflicts = await nativeConflicts(db, members)
      if (name === 'import.preview') return { format: format.formatName, fingerprint: plan.fingerprint,
        counts: plan.counts, diagnostics: plan.diagnostics, members, conflicts, ...review }
      if (!members.length) throw new ImportError('no_importable_members', 422, 'This file has no member rows to import')
      const reviewedFingerprint = requiredText(input.fingerprint, 'fingerprint')
      if (reviewedFingerprint !== plan.fingerprint) throw new ImportError('review_fingerprint_mismatch', 409, 'Preview this exact file again before applying')
      if (conflicts.some(c => c.reason === 'erased_identity')) throw new ImportError('erased_identity', 409, 'An erased member identity cannot be imported again')
      const creation = { ...context, reviewedFingerprint }
      if (identityHashes?.size) {
        const clear = 'NOT EXISTS(SELECT 1 FROM st_erasure_journal WHERE identity_hash IN (SELECT value FROM json_each(?)))'
        const hashes = JSON.stringify([...identityHashes])
        const { ok } = (await db.prepare(`SELECT ${clear} AS ok`).bind(hashes).first<{ ok: number }>())!
        if (!ok) throw new ImportError('erased_identity', 409, 'The workbook contains an erased email address. Export a clean file and preview it again.')
        const ownerPredicate = creation.authorization.predicate
        creation.authorization = { ...creation.authorization, predicate(action, destination) {
          const owner = ownerPredicate(action, destination)
          return action === 'create' ? { sql: `(${owner.sql}) AND ${clear}`, params: [...owner.params ?? [], hashes] } : owner
        } }
      }
      const job = await createD1ImportJob(plan, creation)
      return { job: await applyD1ImportBatches(job.id, context) }
    }
    if (!['import.rollback', 'import.undo', 'import.resume', 'import.journal'].includes(name)) throw new ImportError('unknown_import_command', 400)
    const jobId = requiredText(input.jobId, 'jobId')
    const binding = await db.prepare(`SELECT namespace,mapping_version FROM ik_jobs WHERE id=? AND ${jobScope}`)
      .bind(jobId, ...jobScopeValues(actor.id)).first<{ namespace: string; mapping_version: string }>()
    const format = formats.find(f => f.namespace === binding?.namespace && f.mappingVersion === binding.mapping_version)
    if (!format) throw new ImportError('import_job_not_found', 404)
    const context = d1RequestContext(importContext(db, actor, format))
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
