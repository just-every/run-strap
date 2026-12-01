import type { Bindings } from '../auth.server'
import { fail } from './credentials'
import { memberRef } from './integration-attendance'
import { liveDelivery, liveIntegration, supportedWebhookEvents } from './integration-webhook-events'
import { b64url, seal, unseal } from './security/crypto'

const encoding = new TextEncoder()
const binding = (id: string) => 'strap-integration-webhook:' + id
const attemptTimeout = 5_000
const claimTimeout = 60_000
const deliveryJoins = `JOIN st_integrations i ON i.id=d.integration_id
  JOIN st_integration_webhooks w ON w.integration_id=i.id`

function endpoint(value: unknown, env: Bindings) {
  if (typeof value !== 'string' || value.length > 2048) return null
  let url: URL
  try { url = new URL(value) } catch { return null }
  if (url.username || url.password || url.hash || url.origin === env.AUTH_ORIGIN) return null
  if (env.AUTH_LOCAL === 'true') return url.protocol === 'http:' && url.hostname === '127.0.0.1' ? url.href : null
  // Hosted Workers' public fetch transport cannot reach private network addresses.
  // Require a DNS name on the standard HTTPS port and never follow redirects.
  const host = url.hostname
  return url.protocol === 'https:' && !url.port && /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(host)
    && !/\.(localhost|local|internal|invalid|test|example|onion|arpa|lan|home)$/.test(host)
    && host !== new URL(env.AUTH_ORIGIN).hostname ? url.href : null
}

export async function webhookSigningSecret(env: Bindings, id: string) {
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)))
  return { secret, sealed: await seal(env.SESSION_SECRET, encoding.encode(secret), binding(id)) }
}

export function cancelUnavailableDeliveries(env: Bindings, id: string) {
  return env.DB.prepare(`UPDATE st_integration_deliveries SET status='cancelled',payload='{}'
    WHERE integration_id=? AND status IN ('queued','failed','sending') AND NOT EXISTS (
      SELECT 1 FROM st_integration_webhooks w JOIN st_integrations i ON i.id=w.integration_id
      WHERE i.id=st_integration_deliveries.integration_id AND w.revision=st_integration_deliveries.revision
        AND ${liveIntegration} AND EXISTS (SELECT 1 FROM json_each(i.events) WHERE value=st_integration_deliveries.event)
    )`).bind(id)
}

export async function configureWebhook(env: Bindings, id: string, ownerId: string, value: unknown) {
  if (env.RER_DEMO === '1') fail('Webhook configuration is unavailable in the demo', 403)
  const url = endpoint(value, env)
  if (!url) fail(env.AUTH_LOCAL === 'true' ? 'Enter a loopback HTTP URL on 127.0.0.1' : 'Enter a public HTTPS webhook URL')
  const signing = await webhookSigningSecret(env, id)
  const [saved] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO st_integration_webhooks(integration_id,url,sealed_secret,revision)
      SELECT i.id,?,?,? FROM st_integrations i WHERE i.id=? AND i.owner_id=? AND ${liveIntegration}
      ON CONFLICT(integration_id) DO UPDATE SET sealed_secret=excluded.sealed_secret,
        revision=CASE WHEN url=excluded.url THEN revision ELSE excluded.revision END,url=excluded.url`)
      .bind(url, signing.sealed, crypto.randomUUID(), id, ownerId),
    cancelUnavailableDeliveries(env, id),
  ])
  if (saved.meta.changes !== 1) fail('integration_revoked', 409)
  return signing.secret
}

export async function queueWebhookRetry(env: Bindings, keyId: string, deliveryId: string) {
  const changed = await env.DB.prepare(`UPDATE st_integration_deliveries SET status='queued'
    WHERE id=? AND integration_id=? AND status='failed' AND EXISTS (
      SELECT 1 FROM st_integration_deliveries d ${deliveryJoins}
      WHERE d.id=st_integration_deliveries.id AND ${liveDelivery}
    )`).bind(deliveryId, keyId).run()
  if (changed.meta.changes !== 1) fail('This delivery is no longer available to retry', 409)
}

type Delivery = {
  id: string; event: string; occurred_at: number; location_id: string; person_id: string; payload: string
  integration_id: string; url: string; sealed_secret: string; member_ref_key: string | null
}
type Outcome = 'delivered' | 'http_error' | 'network_error' | 'interrupted' | 'cancelled' | 'signing_unavailable' | 'signing_key_changed'
const nextStatus: Partial<Record<Outcome, string>> = { delivered: 'delivered', cancelled: 'cancelled', signing_key_changed: 'queued' }

async function finish(env: Bindings, id: string, claim: string, result: Outcome, status: number | null = null) {
  const next = nextStatus[result] ?? 'failed'
  await env.DB.batch([
    env.DB.prepare(`UPDATE st_integration_attempts SET finished_at=?,result=?,http_status=? WHERE id=? AND result IS NULL`)
      .bind(Date.now(), result, status, claim),
    env.DB.prepare(`UPDATE st_integration_deliveries
      SET status=CASE WHEN status='sending' THEN ? ELSE status END,
        payload=CASE WHEN ? IN ('delivered','cancelled') THEN '{}' ELSE payload END,
        claim=NULL,lease_until=NULL WHERE id=? AND claim=?`).bind(next, next, id, claim),
  ])
}

async function sendWebhook(env: Bindings, id: string) {
  const claim = crypto.randomUUID(), at = Date.now()
  const [claimed] = await env.DB.batch([
    env.DB.prepare(`UPDATE st_integration_deliveries SET
      status=CASE WHEN EXISTS (SELECT 1 FROM st_integration_deliveries d ${deliveryJoins}
        WHERE d.id=st_integration_deliveries.id AND ${liveDelivery}) THEN 'sending' ELSE 'cancelled' END,
      claim=?,lease_until=? WHERE id=? AND status='queued'`).bind(claim, at + claimTimeout, id),
    env.DB.prepare(`INSERT INTO st_integration_attempts(id,delivery_id,started_at)
      SELECT ?,id,? FROM st_integration_deliveries WHERE id=? AND claim=? AND status='sending'`).bind(claim, at, id, claim),
  ])
  if (claimed.meta.changes !== 1) return
  const current = env.DB.prepare(`SELECT d.*,w.url,w.sealed_secret,i.member_ref_key
    FROM st_integration_deliveries d ${deliveryJoins} WHERE d.id=? AND d.claim=? AND d.status='sending' AND ${liveDelivery}`).bind(id, claim)
  const delivery = await current.first<Delivery>()
  if (!delivery) return finish(env, id, claim, 'cancelled')
  const url = endpoint(delivery.url, env)
  const secret = await unseal(env.SESSION_SECRET, delivery.sealed_secret, binding(delivery.integration_id))
  if (!secret || !url) return finish(env, id, claim, 'signing_unavailable')

  const { classId, data } = JSON.parse(delivery.payload)
  if (delivery.member_ref_key && delivery.event === 'attendance.changed') {
    data.memberRef = await memberRef(delivery.member_ref_key, delivery.person_id)
  }
  const body = JSON.stringify({ id, type: delivery.event, schemaVersion: 1, occurredAt: new Date(delivery.occurred_at).toISOString(),
    locationId: delivery.location_id, classId, data })
  const timestamp = Math.floor(Date.now() / 1000)
  const signingKey = await crypto.subtle.importKey('raw', secret as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', signingKey, encoding.encode(`${timestamp}.${body}`)))
  // Recheck after preparing the payload and signature. Revocation cannot recall a POST already in flight.
  const latest = await current.first<Delivery>()
  if (!latest) return finish(env, id, claim, 'cancelled')
  if (latest.sealed_secret !== delivery.sealed_secret) return finish(env, id, claim, 'signing_key_changed')
  let response: Response
  try {
    response = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(attemptTimeout), body, headers: {
      'content-type': 'application/json', 'strap-event-id': id, 'strap-timestamp': String(timestamp),
      'strap-signature': 'v1=' + [...signature].map(byte => byte.toString(16).padStart(2, '0')).join(''),
    } })
  } catch {
    return finish(env, id, claim, 'network_error')
  }
  // Record the real HTTP outcome without reading or retaining the response body.
  void response.body?.cancel().catch(() => {})
  await finish(env, id, claim, response.ok ? 'delivered' : 'http_error', response.status)
}

export async function drainWebhooks(env: Bindings) {
  if (env.RER_DEMO === '1') return
  const at = Date.now()
  const [, , queued] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(`UPDATE st_integration_attempts SET finished_at=?,result='interrupted' WHERE result IS NULL
      AND id IN (SELECT claim FROM st_integration_deliveries WHERE lease_until<=?)`).bind(at, at),
    env.DB.prepare(`UPDATE st_integration_deliveries
      SET status=CASE WHEN status='sending' THEN 'failed' ELSE status END,claim=NULL,lease_until=NULL WHERE lease_until<=?`).bind(at),
    env.DB.prepare(`SELECT id FROM st_integration_deliveries WHERE status='queued' ORDER BY seq LIMIT 8`),
  ])
  await Promise.all(queued.results.map(({ id }) => sendWebhook(env, id)))
}

export async function integrationSubscriptions(env: Bindings, id: string, events: string[]) {
  if (!events.some(event => supportedWebhookEvents.some(supported => event === supported))) {
    return events.map(name => ({ name, delivery: 'not_delivered' }))
  }
  const { results } = await env.DB.prepare(`SELECT value AS event, (
    SELECT a.result FROM st_integration_deliveries d JOIN st_integration_attempts a ON a.delivery_id=d.id
    WHERE d.integration_id=w.integration_id AND d.revision=w.revision AND d.event=e.value
      AND a.result IN ('delivered','http_error','network_error') ORDER BY a.finished_at DESC, a.rowid DESC LIMIT 1
    ) AS result FROM st_integration_webhooks w CROSS JOIN json_each(?) e WHERE w.integration_id=?`)
    .bind(JSON.stringify(supportedWebhookEvents), id).all<{ event: string; result: string | null }>()
  return events.map(name => {
    const latest = results.find(attempt => attempt.event === name)
    return { name, delivery: !latest?.result ? 'not_delivered' : latest.result === 'delivered' ? 'delivered' : 'failed' }
  })
}
