// @ts-ignore The pinned Base portability module is JavaScript.
import { createPortability } from '@runeditrun/rer/modules/portability'
// @ts-ignore Shared Worker and CLI policy.
import archivePolicy from './archive-policy.mjs'
import { retireD1ImportCustody, type D1Sql } from '../modules/import-kit/src/d1/index'
import { importContext, type ImportActor } from './movein'
import { wellnessLivingArtifact, wellnessLivingOriginalMatches } from './movein/wellnessliving'
import { sha256 } from '../modules/import-kit/src/d1/index'
import { vagaroArtifact, vagaroOriginalHasIdentity } from './movein/vagaro-workbook'
import { reportArtifactName, reportContainsMember } from './movein/mindbody'
import { insist } from './domain/types'

/** Collect the existing portability checkpoint as inert SQL for the custody transaction. */
async function checkpoint(db: D1Database): Promise<D1Sql[]> {
  const specs = new WeakMap<object, D1Sql>()
  const prepare = (sql: string, params: unknown[] = []): D1PreparedStatement => {
    const native = params.length ? db.prepare(sql).bind(...params) : db.prepare(sql)
    const wrapped = new Proxy(native, { get(target, key) {
      if (key === 'bind') return (...values: unknown[]) => prepare(sql, values)
      if (key === 'privacySql') return { sql, params }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    specs.set(wrapped, { sql, params })
    return wrapped
  }
  const recording = new Proxy(db, { get(target, key) {
    if (key === 'prepare') return prepare
    const value = Reflect.get(target, key)
    return typeof value === 'function' ? value.bind(target) : value
  } })
  const portability = await createPortability({ db: recording, policy: archivePolicy })
  return [...await portability.redactionStatements(), ...await portability.invalidateTransfersStatements()].map(statement => {
    const spec = (statement as D1PreparedStatement & { privacySql?: D1Sql }).privacySql ?? specs.get(statement)
    insist(spec, 'privacy_checkpoint_unavailable', 500)
    return spec
  })
}

export async function commitMemberErasure(db: D1Database, actor: ImportActor, memberId: string, identities: string[], native: D1Sql[]) {
  const context = importContext(db, actor), targets = context.storage.targets
  // The redacted native identity remains for the ledger.
  const privacyTargets: typeof targets = { ...targets, matches(row, dest, kind, key) {
    return row ? targets.matches(row, dest, kind, key) : {
      sql: 'EXISTS(SELECT 1 FROM st_people WHERE id=? AND erased_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM st_import_people_revisions WHERE person_id=?)',
      params: [key, key],
    }
  } }
  const values = [...new Set(identities)]
  const emails = new Set(values.filter(value => value.includes('@')).map(value => value.toLowerCase()))
  const noOriginal = "NOT EXISTS(SELECT 1 FROM ik_originals WHERE kind='artifact' AND name IN (?,?,?))"
  const empty = await db.prepare(`SELECT 1 WHERE ${noOriginal}`).bind(wellnessLivingArtifact, vagaroArtifact, reportArtifactName).first()
  const emailHashes = new Set([...emails].map(sha256))
  const related = empty ? undefined : {
    original(bytes: Uint8Array, { name }: { name: string }) {
      if (name === vagaroArtifact) return vagaroOriginalHasIdentity(bytes, emailHashes)
      if (name === reportArtifactName) return reportContainsMember(bytes, memberId, emails)
      return wellnessLivingOriginalMatches(bytes, name, emails, memberId)
    },
  }
  const statements = empty ? [{
    sql: `INSERT INTO st_assert(value) SELECT CASE WHEN ${noOriginal} THEN 1 ELSE 0 END`,
    params: [wellnessLivingArtifact, vagaroArtifact, reportArtifactName],
  }, ...native] : native
  await retireD1ImportCustody({ target: { kind: 'member', id: memberId }, values, related },
    statements, { ...context, storage: { ...context.storage, targets: privacyTargets } }, await checkpoint(db))
}
