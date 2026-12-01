import {
  planD1Import, createD1ImportJob, applyD1ImportBatches, undoD1Import, resumeD1Import,
  readD1ImportJob, readD1ImportOriginals, readD1ImportUndoReport, rollbackD1Import, d1RequestContext,
} from '../../modules/import-kit/src/d1/index.ts'
import type { D1ImportContext, D1Database as KitDatabase, ImportMapping, ImportPlan } from '../../modules/import-kit/src/d1/index.ts'
import { formatName, namespace, memberSource } from './csv.ts'
import { destination, mappingVersion, memberTargets, reviewNativeConflicts } from './targets.ts'
import { ImportError, requiredText } from './errors.ts'
import { wellnessLiving } from './wellnessliving.ts'
export { ImportError } from './errors.ts'
export type ImportActor = { id: string; email: string; role: string }

const mindbody = { key: 'mindbody', name: formatName, namespace, mappingVersion,
  source: (input: Record<string, unknown>) => ({ bundle: memberSource(input.csv), retainedColumns: undefined, identities: undefined }) }
const importers = [mindbody, wellnessLiving]
type Importer = (typeof importers)[number]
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

export function importContext(db: D1Database, actor: ImportActor, importer: Importer = mindbody): D1ImportContext {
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
      const source = importer.source(input)
      const wellness = source.identities !== undefined
      const context = importContext(db, actor, importer)
      const plan = await planD1Import(source.bundle, { version: importer.mappingVersion, map: mapMember }, d1RequestContext(context))
      // An import can retain identities from skipped rows. Fence the whole-file
      // review at publication, even when no member effect would touch that identity.
      const revision = wellness && name === 'import.apply'
        ? await db.prepare('SELECT version FROM st_meta WHERE id=1').first<number>('version') : undefined
      const members = memberValues(plan)
      const { conflicts, erasedOriginal } = await reviewNativeConflicts(db, members, source.identities)
      if (name === 'import.preview') return { format: importer.name, fingerprint: plan.fingerprint,
        counts: plan.counts, diagnostics: plan.diagnostics, members, conflicts,
        ...(wellness ? { retainedColumns: source.retainedColumns, erasedOriginal } : {}) }
      const reviewedFingerprint = requiredText(input.fingerprint, 'fingerprint')
      if (reviewedFingerprint !== plan.fingerprint) throw new ImportError('review_fingerprint_mismatch', 409, 'Preview this exact CSV again before applying')
      if (!members.length) throw new ImportError('no_members_to_import', 422, 'There are no valid member rows to import')
      if (erasedOriginal) throw new ImportError('erased_identity', 409, 'Remove erased identities from the CSV before importing')
      if (conflicts.some(c => c.reason === 'erased_identity')) throw new ImportError('erased_identity', 409, 'An erased member identity cannot be imported again')
      if (wellness && conflicts.length) {
        const existing = await db.prepare('SELECT 1 FROM ik_jobs WHERE destination=? AND namespace=? AND mapping_version=? AND principal_id=? AND fingerprint=?')
          .bind(destination, importer.namespace, importer.mappingVersion, actor.id, reviewedFingerprint).first()
        if (!existing) throw new ImportError('import_conflict', 409, 'Resolve the rows marked for review before importing')
      }
      const request = d1RequestContext(context)
      const guard = request.authorization.predicate
      const authorization = { ...request.authorization, predicate(action: Parameters<typeof guard>[0], dest: string) {
        const owner = guard(action, dest)
        return action === 'create' && revision !== undefined ? {
          sql: `${owner.sql} AND (SELECT version FROM st_meta WHERE id=1)=?`, params: [...owner.params ?? [], revision],
        } : owner
      } }
      const job = await createD1ImportJob(plan, { ...request, authorization, reviewedFingerprint })
      return { job: await applyD1ImportBatches(job.id, request) }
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
