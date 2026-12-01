import type { Bindings } from '../auth.server'
import { allowsAnnouncement, announcementMembers } from './domain/announcements'
import { loadSystem } from './domain/store'
import { now } from './domain/types'
// @ts-ignore The pinned Base mail module is JavaScript without declarations here.
import { createMailSender } from '../modules/mail/index.mjs'

// SCHED-008 closure and MSG-004 waitlist member email through the installation's configured Base mail
// provider (MAIL_PROVIDER rer, resend, sendgrid or cloudflare with its key, from
// MAIL_FROM), built here rather than through the sign-in sender. Development,
// demo or missing configuration means no email: members get the in-app notice.
const remote = ['rer', 'resend', 'sendgrid', 'cloudflare']
export const memberMailConfigured = (env: Bindings) => env.RER_DEMO !== '1' && remote.includes(env.MAIL_PROVIDER ?? '') && !!env.MAIL_API_KEY && !!env.MAIL_FROM
  && (env.MAIL_PROVIDER !== 'cloudflare' || !!env.MAIL_ACCOUNT_ID)
  && (env.MAIL_PROVIDER !== 'rer' || !!env.MAIL_RELAY_URL)

type Row = { id: string; recipient: string; subject: string; body: string }
type AnnouncementDelivery = { id: string; source_id: string; person_id: string; recipient: string }

const senderFor = (env: Bindings) => createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'rer' ? { relayUrl: env.MAIL_RELAY_URL } : {}), ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) })

async function submit(env: Bindings, sender: ReturnType<typeof senderFor>, row: Row) {
  let result: { status: string; provider?: string; providerMessageId?: string | null; code?: string }
  try {
    result = await sender.send({ deliveryId: row.id, ...(env.MAIL_PROVIDER === 'rer' ? { messageKey: row.id } : {}), from: env.MAIL_FROM, to: [row.recipient], subject: row.subject, text: row.body })
  } catch {
    result = { status: 'uncertain', provider: env.MAIL_PROVIDER, code: 'provider_outcome_unknown' }
  }
  await env.DB.prepare("UPDATE st_notice_deliveries SET status=?,provider=?,provider_message_id=?,code=?,finished_at=? WHERE id=? AND status='sending'")
    .bind(result.status, result.provider ?? env.MAIL_PROVIDER ?? null, result.providerMessageId ?? null, result.code ?? null, Date.now(), row.id).run()
}

/** Sends the rows reserved by this confirmation, each claimed once. A send that
 * is interrupted or ends without a clear provider answer is recorded as such
 * and never retried. */
export async function sendNotices(env: Bindings, ids: string[]) {
  if (!ids.length || !memberMailConfigured(env)) return
  const sender = senderFor(env)
  for (const id of ids) {
    const row = await env.DB.prepare("UPDATE st_notice_deliveries SET status='sending',attempted_at=? WHERE id=? AND source_kind<>'announcement' AND status='queued' RETURNING id,recipient,subject,body").bind(Date.now(), id).first<Row>()
    if (row) await submit(env, sender, row)
  }
}

/** Cron can resume unattempted email from this installation. Claim each row
 * against the state revision whose membership, address and consent we checked. */
export async function sendAnnouncementNotices(env: Bindings, announcementId?: string) {
  if (!memberMailConfigured(env)) return
  const pending = await env.DB.prepare(`
    SELECT d.id,d.source_id,d.person_id,d.recipient
    FROM st_announcement_dispatches q JOIN st_notice_deliveries d ON d.id=q.id
    WHERE q.origin=? AND d.status='queued' AND (? IS NULL OR d.source_id=?)
    ORDER BY d.created_at,d.id LIMIT 20`
  ).bind(env.AUTH_ORIGIN, announcementId ?? null, announcementId ?? null).all<AnnouncementDelivery>()
  if (!pending.results.length) return
  const {state} = await loadSystem(env.DB)
  const sender = senderFor(env), at = now()
  const audiences = new Map<string, Map<string, string | null | undefined>>()
  for (const delivery of pending.results) {
    const announcement = state.records.get(delivery.source_id)?.data
    if (!announcement) continue
    let audience = audiences.get(announcement.locationId)
    if (!audience) {
      audience = new Map(announcementMembers(state, announcement.locationId, at).map(p => [p.id, p.email]))
      audiences.set(announcement.locationId, audience)
    }
    const reason = !audience.has(delivery.person_id) ? 'announcement_membership_changed'
      : audience.get(delivery.person_id) !== delivery.recipient ? 'announcement_address_changed'
      : !allowsAnnouncement(state, delivery.person_id, 'inApp') || !allowsAnnouncement(state, delivery.person_id, 'email')
        ? 'announcement_permission_withdrawn' : null
    const atClaim = Date.now()
    const row = await env.DB.prepare(`
      UPDATE st_notice_deliveries
      SET status=?,attempted_at=?,finished_at=?,recipient=CASE WHEN ? IS NULL THEN recipient END,code=?
      WHERE id=? AND status='queued'
        AND EXISTS (SELECT 1 FROM st_meta WHERE id=1 AND version=?)
        AND EXISTS (SELECT 1 FROM st_announcement_dispatches q JOIN st_announcement_connections c ON c.origin=q.origin WHERE q.id=? AND q.origin=?)
      RETURNING id,recipient,subject,body`
    ).bind(reason ? 'opted_out' : 'sending', reason ? null : atClaim, reason ? atClaim : null, reason, reason,
      delivery.id, state.version, delivery.id, env.AUTH_ORIGIN).first<Row>()
    if (!reason && row) await submit(env, sender, row)
  }
}

export async function noticeDeliveries(env: Bindings, role: string) {
  if (role !== 'owner') return []
  return (await env.DB.prepare(`SELECT id,source_kind AS sourceKind,source_id AS sourceId,person_id AS personId,status,provider,code,
    CASE WHEN source_kind='announcement' AND status='queued'
      THEN EXISTS (SELECT 1 FROM st_announcement_dispatches q WHERE q.id=st_notice_deliveries.id AND q.origin=?) END AS locallyQueued
    FROM st_notice_deliveries ORDER BY created_at,id`).bind(env.AUTH_ORIGIN).all()).results
}
