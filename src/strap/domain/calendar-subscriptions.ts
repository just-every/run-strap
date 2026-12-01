import { hash } from '../credentials'
import { roomOf } from './scheduling'
import { actor } from './store'
import { DomainError, insist, type Actor, type RecordData } from './types'

export const calendarFeedPath = '/api/strap/calendar.ics'
export const calendarCommands = ['calendar.subscribe', 'calendar.revoke']

const personalRole = (who: Actor) => who.role === 'member' || who.role === 'instructor'
const operatorJoin = 'JOIN oa_operators o ON lower(o.email)=lower(p.email)'
const activeIdentity = "p.active=1 AND p.erased_at IS NULL AND o.status='active' AND o.role<>'owner'"

export async function calendarSubscription(db: D1Database, who: Actor) {
  if (!who.sessionId || !who.personId || !personalRole(who)) return null
  return db.prepare('SELECT id FROM st_calendar_subscriptions WHERE person_id=? AND operator_id=?')
    .bind(who.personId, who.id).first<{id: string}>()
}

export async function calendarCommand(db: D1Database, who: Actor, name: string, input: Record<string, unknown>, origin: string) {
  insist(who.sessionId && who.personId && personalRole(who), 'personal_calendar_required', 403)
  if (name === 'calendar.revoke') {
    insist(typeof input.id === 'string', 'calendar_link_changed', 409)
    const write = await db.prepare('DELETE FROM st_calendar_subscriptions WHERE person_id=? AND operator_id=? AND id=?')
      .bind(who.personId, who.id, input.id).run()
    insist(write.meta.changes === 1, 'calendar_link_changed', 409)
    return
  }

  const id = crypto.randomUUID()
  const token = crypto.randomUUID() + crypto.randomUUID()
  const write = await db.prepare(`INSERT INTO st_calendar_subscriptions(person_id, operator_id, id, token_hash, created_at)
    SELECT p.id, o.id, ?, ?, ? FROM st_people p ${operatorJoin}
    JOIN oa_sessions session ON session.operator_id=o.id AND session.operator_version=o.version
    WHERE ${activeIdentity} AND p.id=? AND o.id=? AND p.role=?
      AND session.id=? AND session.revoked_at IS NULL AND session.expires_at>?
    ON CONFLICT(person_id) DO NOTHING`)
    .bind(id, await hash(token), new Date().toISOString(), who.personId, who.id, who.role, who.sessionId, Date.now()).run()
  insist(write.meta.changes === 1, 'calendar_link_exists_or_access_changed', 409)
  const url = new URL(calendarFeedPath, origin)
  url.searchParams.set('token', token)
  return { calendarLink: { id, url: url.href } }
}

const stamp = (instant: string) => new Date(instant).toISOString().replace(/[-:]|\.\d{3}/g, '')
const text = (value: string) => value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[,;]/g, '\\$&')
const encoder = new TextEncoder()

// RFC 5545 folds at 75 octets and unfolds the CRLF and leading space.
function fold(line: string) {
  if (encoder.encode(line).length <= 75) return line
  let output = '', bytes = 0
  for (const character of line) {
    const width = encoder.encode(character).length
    if (bytes + width > 75) {
      output += '\r\n '
      bytes = 1
    }
    output += character
    bytes += width
  }
  return output
}

type EventRow = {
  created_at: string; class_data: string | null; booking_id: string | null;
  booking_at: string | null; sequence: number | null;
}

export async function personalCalendar(db: D1Database, token: string) {
  if (!/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}){2}$/.test(token)) return null
  const tokenHash = await hash(token)
  const subscription = await db.prepare('SELECT operator_id,person_id FROM st_calendar_subscriptions WHERE token_hash=?')
    .bind(tokenHash).first<{operator_id: string; person_id: string}>()
  if (!subscription) return null
  let who: Actor
  try { who = await actor(db, subscription.operator_id) }
  catch (error) {
    if (error instanceof DomainError && (error.status === 401 || error.status === 403)) return null
    throw error
  }
  if (!personalRole(who) || who.personId !== subscription.person_id) return null

  // Read the credential and current events together. A valid empty calendar
  // still returns a row, while a revoked or invalid credential returns none.
  const authority = `WITH subscription AS (
    SELECT p.id, s.created_at FROM st_calendar_subscriptions s
    JOIN st_people p ON p.id=s.person_id ${operatorJoin}
    WHERE ${activeIdentity} AND p.role=? AND s.operator_id=o.id AND s.token_hash=?
  )`
  const rows = (await db.prepare(who.role === 'instructor' ? `${authority}
    SELECT s.created_at, c.data AS class_data, NULL AS booking_id, NULL AS booking_at, c.version AS sequence
    FROM subscription s LEFT JOIN st_records c ON c.kind='class'
      AND json_extract(c.data,'$.instructorId')=s.id AND json_extract(c.data,'$.status')='published'
    ORDER BY json_extract(c.data,'$.start'), c.id` : `${authority}
    SELECT s.created_at, c.data AS class_data, b.id AS booking_id,
      max(coalesce(json_extract(b.data,'$.movedAt'), ''), coalesce(json_extract(b.data,'$.restoredAt'), ''),
        coalesce(json_extract(b.data,'$.bookedAt'), ''), coalesce(json_extract(b.data,'$.createdAt'), '')) AS booking_at,
      max(c.version,b.version) AS sequence
    FROM subscription s LEFT JOIN st_records b ON b.kind='booking'
      AND json_extract(b.data,'$.personId')=s.id AND json_extract(b.data,'$.status')='booked'
    LEFT JOIN st_records c ON c.id=json_extract(b.data,'$.classId') AND c.kind='class'
      AND json_extract(c.data,'$.status')='published'
      AND coalesce(json_extract(c.data,'$.privatePersonId'),s.id)=s.id
    ORDER BY json_extract(c.data,'$.start'), b.id`)
    .bind(who.role, tokenHash).all<EventRow>()).results
  if (!rows.length) return null

  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Strap//Personal Calendar//EN', 'CALSCALE:GREGORIAN']
  for (const row of rows) {
    if (!row.class_data) continue
    const entry: RecordData = JSON.parse(row.class_data)
    const updated = [entry.updatedAt ?? entry.publishedAt, row.booking_at].filter(Boolean).sort().at(-1) ?? row.created_at
    const location = [entry.location, roomOf(entry)].filter(Boolean).join(' · ')
    const title = entry.room == null ? entry.title.split(' · ')[0] : entry.title
    lines.push('BEGIN:VEVENT', `UID:strap-${row.booking_id ?? entry.id}@run-strap.com`,
      `DTSTAMP:${stamp(updated)}`, `SEQUENCE:${row.sequence}`,
      `DTSTART:${stamp(entry.start)}`, `DTEND:${stamp(entry.end)}`,
      `SUMMARY:${text(title)}`)
    if (location) lines.push(`LOCATION:${text(location)}`)
    lines.push('END:VEVENT')
  }
  return lines.map(fold).join('\r\n') + '\r\nEND:VCALENDAR\r\n'
}
