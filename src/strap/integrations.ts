// API-002/API-003: owner-created integration keys. Each key holds scopes from a fixed read-only
// catalogue for the studio's one location; Strap keeps only hashes of its secrets.
import type { Bindings } from '../auth.server'
import type { Actor } from './domain'
import { fail, hash } from './credentials'
import { newRefKey } from './integration-attendance'
import { cancelUnavailableDeliveries, configureWebhook, integrationSubscriptions, queueWebhookRetry, webhookSigningSecret } from './integration-webhooks'
import { liveIntegration, supportedWebhookEvents } from './integration-webhook-events'

/** The whole catalogue. A scope lists the events a key holding it may subscribe to. */
export const scopeCatalogue = {
  'roster:read': { label: 'Read class rosters', reads: 'Classes, each booking’s status and each attendee’s first name and last initial', never: 'No attendance, money, contact details or notes.', events: ['class.changed', 'booking.changed'] },
  'attendance:read': { label: 'Read attendance', reads: 'Per seat: booking id, a member reference only this key can use, first name and last initial, outcome (booked, attended, no-show, excused, late cancel or early cancel), check-in time and channel, cancellation time and who cancelled, and whether and from which outcome the owner corrected it', never: 'No reasons, notes, health answers, money, contact details or full names.', events: ['attendance.changed'] },
} as const
/** What attendance:read returns for a key created under API-002 alone, before outcomes shipped. */
export const booleanAttendanceReads = 'Class ids and booked booking ids with attended true or false only'
type Scope = keyof typeof scopeCatalogue
/** The studio's location ids: the original ('studio') and the owner's later ones. */
async function knownLocations(env: Bindings) {
  const later = (await env.DB.prepare("SELECT id FROM st_records WHERE kind='location'").all<{ id: string }>()).results.map(row => row.id)
  return ['studio', ...later]
}
/** Commands that issue a secret run only from the owner's Integrations page, never the JSON API. */
export const inAppOnly = ['integration.create', 'integration.rotate', 'integration.webhook.configure']

const secret = () => 'strap_int_' + Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
const names = (value: unknown, field: string) => {
  if (!Array.isArray(value) || value.length > 20 || value.some(v => typeof v !== 'string') || new Set(value).size !== value.length) fail(`invalid_${field}`)
  return value as string[]
}
function eventsFor(scopes: Scope[], value: unknown) {
  const events = value === undefined ? [] : names(value, 'events')
  for (const event of events) if (!scopes.some(scope => Object.hasOwn(scopeCatalogue, scope) && (scopeCatalogue[scope].events as readonly string[]).includes(event))) fail('event_not_permitted')
  return events
}
async function ownKey(env: Bindings, who: Actor, input: Record<string, unknown>) {
  const key = await env.DB.prepare('SELECT * FROM st_integrations WHERE id=? AND owner_id=?').bind(String(input.id ?? ''), who.id).first<any>()
  if (!key) fail('integration_not_found', 404)
  return key
}

export async function integrationCommand(env: Bindings, who: Actor, name: string, input: Record<string, unknown>) {
  // Only the native human owner's session; agent keys, integration keys and every other role are refused.
  if (who.role !== 'owner' || !who.isOwner) fail('owner_required', 403)
  const at = Date.now()
  if (name === 'integration.create') {
    const label = String(input.label ?? '').trim()
    if (!label || label.length > 80) fail('Enter a label of at most 80 characters')
    const scopes = names(input.scopes, 'scopes') as Scope[]
    if (!scopes.length || scopes.some(scope => !Object.hasOwn(scopeCatalogue, scope))) fail('scope_not_in_catalogue')
    // STUDIO-002: a key names the locations it reads, fixed with its scopes. `location` alone (the original key shape) names one.
    const known = await knownLocations(env), named = input.locations === undefined ? [String(input.location)] : names(input.locations, 'locations')
    if (!named.length || named.some(value => !known.includes(value))) fail('unknown_location')
    const places = [...new Set(named)].sort()
    const events = eventsFor(scopes, input.events), id = crypto.randomUUID(), token = secret()
    // Only a key granted attendance:read holds a member-reference key; it is fixed with the scopes.
    const refKey = scopes.includes('attendance:read') ? newRefKey() : null
    const results = await env.DB.batch([
      env.DB.prepare(`INSERT INTO st_integrations(id,owner_id,owner_version,label,scopes,location,locations,events,created_at,updated_at,member_ref_key)
        SELECT ?,id,version,?,?,?,?,?,?,?,? FROM oa_operators WHERE id=? AND role='owner' AND status='active'`).bind(id, label, JSON.stringify(scopes), places[0], JSON.stringify(places), JSON.stringify(events), at, at, refKey, who.id),
      env.DB.prepare('INSERT INTO st_integration_secrets(token_hash,integration_id,created_at) SELECT ?,id,? FROM st_integrations WHERE id=?').bind(await hash(token), at, id),
    ])
    if (results[0].meta.changes !== 1) fail('Owner access changed', 403)
    return { id, label, token, scopes, location: places[0], locations: places, events: events.map(name => ({ name, delivery: 'not_delivered' })) }
  }
  const key = await ownKey(env, who, input)
  if (name === 'integration.revoke') {
    await env.DB.batch([
      env.DB.prepare('UPDATE st_integrations SET revoked_at=?,updated_at=? WHERE id=? AND revoked_at IS NULL').bind(at, at, key.id),
      env.DB.prepare('UPDATE st_integration_secrets SET revoked_at=? WHERE integration_id=? AND revoked_at IS NULL').bind(at, key.id),
      env.DB.prepare('DELETE FROM st_integration_webhooks WHERE integration_id=?').bind(key.id),
      cancelUnavailableDeliveries(env, key.id),
    ])
    return { id: key.id, revoked: true }
  }
  if (key.revoked_at) fail('integration_revoked', 409)
  if (name === 'integration.rotate') {
    // The new secret and the old one's revocation commit together: the old one stops at once.
    const token = secret(), tokenHash = await hash(token), signing = await webhookSigningSecret(env, key.id)
    const results = await env.DB.batch([
      env.DB.prepare('INSERT INTO st_integration_secrets(token_hash,integration_id,created_at) SELECT ?,id,? FROM st_integrations WHERE id=? AND revoked_at IS NULL').bind(tokenHash, at, key.id),
      env.DB.prepare('UPDATE st_integration_secrets SET revoked_at=? WHERE integration_id=? AND revoked_at IS NULL AND token_hash<>?').bind(at, key.id, tokenHash),
      env.DB.prepare('UPDATE st_integrations SET updated_at=? WHERE id=?').bind(at, key.id),
      env.DB.prepare('UPDATE st_integration_webhooks SET sealed_secret=? WHERE integration_id=?').bind(signing.sealed, key.id),
    ])
    if (results[0].meta.changes !== 1) fail('integration_revoked', 409)
    return { id: key.id, label: key.label, token, rotatedAt: at, ...(results[3].meta.changes ? { webhookSecret: signing.secret } : {}) }
  }
  if (name === 'integration.events') {
    const events = eventsFor(JSON.parse(key.scopes), input.events)
    const [saved] = await env.DB.batch([
      env.DB.prepare('UPDATE st_integrations SET events=?,updated_at=? WHERE id=? AND revoked_at IS NULL').bind(JSON.stringify(events), at, key.id),
      cancelUnavailableDeliveries(env, key.id),
    ])
    if (saved.meta.changes !== 1) fail('integration_revoked', 409)
    return { id: key.id, events: await integrationSubscriptions(env, key.id, events) }
  }
  if (name === 'integration.webhook.configure') {
    const scopes = JSON.parse(key.scopes) as Scope[]
    if (!supportedWebhookEvents.some(event => (event === 'booking.changed' ? scopes.includes('roster:read') : scopes.includes('attendance:read') && key.member_ref_key))) fail('This key has no supported webhook scope')
    return { id: key.id, label: key.label, webhookSecret: await configureWebhook(env, key.id, who.id, input.url) }
  }
  if (name === 'integration.webhook.disconnect') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM st_integration_webhooks WHERE integration_id=?').bind(key.id),
      cancelUnavailableDeliveries(env, key.id),
    ])
    return { id: key.id, disconnected: true }
  }
  if (name === 'integration.webhook.retry') {
    await queueWebhookRetry(env, key.id, String(input.deliveryId ?? ''))
    return { id: key.id, queued: true }
  }
  fail('Unknown integration command', 404)
}

/** The owner's own keys with their usage and failure log; nobody else reads them. */
export async function integrationKeys(env: Bindings, who: Actor) {
  if (who.role !== 'owner' || !who.isOwner) return []
  const [keys, log] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT i.id,i.label,i.scopes,i.location,i.locations,i.events,i.created_at AS createdAt,i.updated_at AS updatedAt,
      i.revoked_at AS revokedAt,i.member_ref_key IS NOT NULL AS outcomeSharing, w.url AS webhookUrl, (${liveIntegration}) AS active
      FROM st_integrations i LEFT JOIN st_integration_webhooks w ON w.integration_id=i.id WHERE i.owner_id=? ORDER BY i.created_at DESC`).bind(who.id),
    env.DB.prepare(`SELECT r.integration_id AS integrationId,r.at,r.method,r.route,r.status,r.code FROM st_integration_requests r
      JOIN st_integrations i ON i.id=r.integration_id WHERE i.owner_id=? ORDER BY r.seq DESC`).bind(who.id),
  ])
  return Promise.all(keys.results.map(async key => {
    const requests = log.results.filter(row => row.integrationId === key.id)
    return { ...key, locations: keyLocations(key), scopes: JSON.parse(key.scopes), events: await integrationSubscriptions(env, key.id, JSON.parse(key.events)), lastUsedAt: requests[0]?.at ?? null, requests }
  }))
}

/** Only delivery metadata from the owner's keys is rendered. Payloads and receiver bodies stay private. */
export async function integrationWebhookHistory(env: Bindings, who: Actor) {
  if (who.role !== 'owner' || !who.isOwner) return []
  const { results } = await env.DB.prepare(`WITH recent AS (
    SELECT d.id,d.integration_id,d.event,d.occurred_at,d.status,
      row_number() OVER (PARTITION BY d.integration_id ORDER BY d.seq DESC) AS position
    FROM st_integration_deliveries d JOIN st_integrations i ON i.id=d.integration_id WHERE i.owner_id=?
  ) SELECT r.id,r.integration_id AS integrationId,r.event,r.occurred_at AS occurredAt,r.status,
    a.started_at AS startedAt,a.finished_at AS finishedAt,a.http_status AS httpStatus,a.result
    FROM recent r LEFT JOIN st_integration_attempts a ON a.delivery_id=r.id
    WHERE r.position<=30 OR r.status='failed' ORDER BY r.position,a.rowid`).bind(who.id).all()
  return results
}

/** A key made before locations existed has no list: it reads only its one original location. */
export const keyLocations = (key: { location: string; locations?: string | null }): string[] => key.locations ? JSON.parse(key.locations) : [key.location]
