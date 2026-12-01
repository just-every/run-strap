import { attendanceRow } from './integration-attendance'
import type { Person, RecordData, State } from './domain/types'

export const supportedWebhookEvents = ['booking.changed', 'attendance.changed'] as const
type Event = typeof supportedWebhookEvents[number]

export const liveIntegration = `i.revoked_at IS NULL AND EXISTS (
  SELECT 1 FROM oa_operators o WHERE o.id=i.owner_id AND o.version=i.owner_version AND o.role='owner' AND o.status='active'
)`
const permitted = (event: string, location: string) => `
  EXISTS (SELECT 1 FROM json_each(i.events) WHERE value=${event})
  AND EXISTS (SELECT 1 FROM json_each(COALESCE(i.locations,json_array(i.location))) WHERE value=${location})
  AND EXISTS (SELECT 1 FROM json_each(i.scopes) WHERE value=CASE ${event}
    WHEN 'booking.changed' THEN 'roster:read' WHEN 'attendance.changed' THEN 'attendance:read' END)
  AND (${event}<>'attendance.changed' OR i.member_ref_key IS NOT NULL)`

const canShare = (person: string) => `EXISTS (SELECT 1 FROM st_people p WHERE p.id=${person} AND p.erased_at IS NULL)
  AND COALESCE((SELECT json_extract(data,'$.attendanceSharing') FROM st_records WHERE id='member-preference:'||${person}),1)=1`

// Used at both claim and send time. A private appointment is never in either integration scope.
export const liveDelivery = `${liveIntegration} AND w.revision=d.revision
  AND ${permitted('d.event', 'd.location_id')} AND ${canShare('d.person_id')}
  AND EXISTS (SELECT 1 FROM st_records c WHERE c.id=json_extract(d.payload,'$.classId') AND c.kind='class'
    AND json_extract(c.data,'$.privatePersonId') IS NULL AND COALESCE(json_extract(c.data,'$.locationId'),'studio')=d.location_id)`

const bookingData = (b: RecordData) => ({ bookingId: b.id, status: b.status })
const attendanceData = (b: RecordData, p: Person) => attendanceRow(b, p)

/** Capture the externally visible change once, inside the same D1 batch as the booking. */
export function webhookEvents(db: D1Database, state: State, changes: Map<string, RecordData | undefined>) {
  const statements: D1PreparedStatement[] = []
  for (const [id, before] of changes) {
    const after = state.records.get(id)?.data
    if (!after) continue
    const entry = state.records.get(after.classId)
    const person = state.people.find(p => p.id === after.personId && !p.erasedAt)
    if (entry?.kind !== 'class' || entry.data.privatePersonId || !person) continue
    const location = entry.data.locationId ?? 'studio', at = Date.now()
    const add = (event: Event, data: object | null, prior: object | null) => {
      if (!data || (before?.classId === after.classId && before?.personId === after.personId && JSON.stringify(data) === JSON.stringify(prior))) return
      statements.push(db.prepare(`WITH change(event,location,person,at,payload) AS (VALUES(?,?,?,?,?))
        INSERT INTO st_integration_deliveries(id,integration_id,revision,event,occurred_at,location_id,person_id,payload)
        SELECT 'evt_'||lower(hex(randomblob(16))),i.id,w.revision,c.event,c.at,c.location,c.person,c.payload
        FROM change c CROSS JOIN st_integrations i JOIN st_integration_webhooks w ON w.integration_id=i.id
        WHERE ${liveIntegration} AND ${permitted('c.event', 'c.location')} AND ${canShare('c.person')}`)
        .bind(event, location, person.id, at, JSON.stringify({ classId: after.classId, data })))
    }
    add('booking.changed', bookingData(after), before ? bookingData(before) : null)
    add('attendance.changed', attendanceData(after, person), before ? attendanceData(before, person) : null)
  }
  return statements
}
