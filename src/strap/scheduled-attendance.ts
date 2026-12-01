import type { Bindings } from '../auth.server'
import { attendanceReport, validateAttendanceFilters } from './attendance-report'
import { managerSnapshot } from './domain'
import { locationById } from './domain/locations'
import { actor, load } from './domain/store'
import { DomainError, humanOwner, insist, text, type Actor } from './domain/types'
import { memberMailConfigured, noticeSender } from './notice-mail'
import { addDays, localDate, localInstant } from './zone'

export const scheduledAttendanceCommands = ['report.attendance.schedule', 'report.attendance.stop']
export const attendanceFilterNames = ['from','to','time','instructorId','room','service'] as const
export const attendanceDeliveryPath = (id: string) => `/app/reports?delivery=${encodeURIComponent(id)}`

type Schedule = { id: string; operator_id: string; person_id: string; location_id: string; filters: string; time_zone: string; next_at: number }
type Totals = ReturnType<typeof attendanceReport>['totals']
type Delivery = Pick<Schedule, 'filters' | 'location_id' | 'time_zone'> & { id: string; scheduled_at: number; totals: string }

// A link is a record identifier. Access requires the same native operator and a still-current grant.
const sameGrant = `r.person_id=s.person_id AND r.operator_id=s.operator_id
  AND r.location_id=s.location_id AND r.grant_key=s.grant_key`
const atNine = (date: string, zone: string) => Date.parse(localInstant(date,'09:00',zone))

export async function scheduledAttendanceCommand(env: Bindings, who: Actor, name: string, input: Record<string, unknown>) {
  humanOwner(who)
  const db = env.DB
  if (name === 'report.attendance.stop') {
    const result = await db.prepare('UPDATE st_attendance_report_schedules SET stopped_at=coalesce(stopped_at,?) WHERE id=?')
      .bind(Date.now(), text(input.id,'schedule_id',100)).run()
    insist(result.meta.changes === 1,'attendance_schedule_not_found',404)
    return { stopped: true }
  }

  const { state } = await load(db,who)
  const location = locationById(state,input.locationId), personId = text(input.personId,'manager',100)
  const date = text(input.firstDate,'first_report_date',10)
  const filters = new URLSearchParams()
  for (const key of attendanceFilterNames) {
    if (input[key] !== undefined && input[key] !== '') filters.set(key,text(input[key],key,200))
  }
  validateAttendanceFilters(filters)
  validateAttendanceFilters(new URLSearchParams({from:date}))
  const next = atNine(date,location.timeZone), now = Date.now()
  insist(next > now && next <= atNine(addDays(localDate(now,location.timeZone),366),location.timeZone),'attendance_first_run_date')
  const selection = [personId,location.id]
  const savedFilters = JSON.stringify(Object.fromEntries(filters))
  const [, saved] = await db.batch<{ id: string }>([
    db.prepare(`INSERT INTO st_attendance_report_schedules(id,person_id,operator_id,location_id,grant_key,filters,time_zone,first_date,next_at)
      SELECT ?,person_id,operator_id,location_id,grant_key,?,?,?,? FROM st_attendance_report_recipients
      WHERE person_id=? AND location_id=? LIMIT 1 ON CONFLICT DO NOTHING`)
      .bind(crypto.randomUUID(),savedFilters,location.timeZone,date,next,...selection),
    db.prepare(`SELECT s.id FROM st_attendance_report_schedules s JOIN st_attendance_report_recipients r ON ${sameGrant}
      WHERE s.person_id=? AND s.location_id=? AND s.filters=? AND s.first_date=? AND s.stopped_at IS NULL`)
      .bind(...selection,savedFilters,date),
  ])
  insist(saved.results[0],'attendance_manager_location_required',403)
  return { id: saved.results[0].id, nextAt: next }
}

export async function scheduledAttendanceView(db: D1Database, who: Actor, deliveryId: string | null) {
  if (deliveryId !== null) {
    insist(who.role === 'manager','attendance_delivery_unavailable',403)
    const run = await db.prepare(`SELECT d.id,d.scheduled_at,d.totals,s.filters,s.location_id,s.time_zone
      FROM st_attendance_report_runs d JOIN st_attendance_report_schedules s ON s.id=d.schedule_id
      JOIN st_attendance_report_recipients r ON ${sameGrant}
      WHERE d.id=? AND s.operator_id=? AND s.person_id=? AND d.totals IS NOT NULL`)
      .bind(deliveryId,who.id,who.personId).first<Delivery>()
    insist(run,'attendance_delivery_unavailable',404)
    return { delivery: { ...run, totals: JSON.parse(run.totals) as Totals, filters: deliveryFilters(run) } }
  }
  if (who.role === 'owner' && who.isOwner) {
    const [recipients, schedules] = await db.batch([
      db.prepare('SELECT DISTINCT person_id,name,location_id FROM st_attendance_report_recipients ORDER BY name,person_id'),
      db.prepare(`SELECT s.id,s.person_id,s.location_id,s.filters,s.time_zone,s.next_at,s.stopped_at,
        (SELECT email_status FROM st_attendance_report_runs WHERE schedule_id=s.id ORDER BY scheduled_at DESC LIMIT 1) AS email_status
        FROM st_attendance_report_schedules s ORDER BY s.stopped_at IS NOT NULL,s.next_at DESC LIMIT 100`),
    ])
    return { recipients: recipients.results, schedules: schedules.results }
  }
  if (who.role !== 'manager') return {}
  const { results } = await db.prepare(`SELECT d.id,d.scheduled_at,s.location_id,s.time_zone
    FROM st_attendance_report_runs d JOIN st_attendance_report_schedules s ON s.id=d.schedule_id
    JOIN st_attendance_report_recipients r ON ${sameGrant}
    WHERE s.operator_id=? AND s.person_id=? AND d.totals IS NOT NULL ORDER BY d.scheduled_at DESC LIMIT 30`)
    .bind(who.id,who.personId).all()
  return { inbox: results }
}

function deliveryFilters(run: Pick<Schedule,'filters' | 'location_id'>) {
  return new URLSearchParams({...JSON.parse(run.filters), location: run.location_id})
}

async function scheduledTotals(db: D1Database, schedule: Schedule) {
  const recipient = await db.prepare(`SELECT r.email FROM st_attendance_report_schedules s
    JOIN st_attendance_report_recipients r ON ${sameGrant} WHERE s.id=? AND s.stopped_at IS NULL`)
    .bind(schedule.id).first<{ email: string }>()
  if (!recipient) return null
  const who = await actor(db,{userId:schedule.operator_id,email:recipient.email,isOwner:false})
  if (who.role !== 'manager' || who.personId !== schedule.person_id) return null
  return attendanceReport(await managerSnapshot(db,who),deliveryFilters(schedule)).totals
}

export async function deliverScheduledAttendance(env: Bindings) {
  const db = env.DB, now = Date.now(), mail = memberMailConfigured(env)
  const { results: due } = await db.prepare(`SELECT * FROM st_attendance_report_schedules
    WHERE stopped_at IS NULL AND next_at<=? ORDER BY next_at,id LIMIT 50`).bind(now).all<Schedule>()
  for (const schedule of due) {
    let totals: Totals | null
    try { totals = await scheduledTotals(db,schedule) }
    catch (error) {
      // A changed actor is checked again on the next tick under the new grant state.
      if (error instanceof DomainError && [401,403].includes(error.status)) continue
      throw error
    }
    const zone = schedule.time_zone
    // If the Worker missed several weeks, publish the most recent due slot and resume the weekly cadence.
    const firstDueDay = localDate(schedule.next_at,zone), today = localDate(now,zone)
    const weeks = Math.floor((Date.parse(today)-Date.parse(firstDueDay))/(7*86_400_000))
    const latest = atNine(addDays(firstDueDay,weeks*7),zone)
    const runAt = latest <= now ? latest : atNine(addDays(firstDueDay,(weeks-1)*7),zone)
    const next = atNine(addDays(localDate(runAt,zone),7),zone), id = crypto.randomUUID()
    const snapshot = totals ? JSON.stringify(totals) : null
    await db.batch([
      db.prepare(`INSERT INTO st_attendance_report_runs(id,schedule_id,scheduled_at,totals,email_status)
        SELECT ?,s.id,?,CASE WHEN r.person_id IS NOT NULL THEN ? END,
          CASE WHEN r.person_id IS NULL OR ? IS NULL THEN 'blocked' ELSE ? END
        FROM st_attendance_report_schedules s LEFT JOIN st_attendance_report_recipients r ON ${sameGrant}
        WHERE s.id=? AND s.next_at=? AND s.stopped_at IS NULL`).bind(id,runAt,snapshot,snapshot,mail ? 'queued' : 'not_configured',schedule.id,schedule.next_at),
      db.prepare(`UPDATE st_attendance_report_schedules SET next_at=?,
        stopped_at=CASE WHEN (SELECT email_status FROM st_attendance_report_runs WHERE id=?)='blocked' THEN ? END
        WHERE id=? AND EXISTS (SELECT 1 FROM st_attendance_report_runs WHERE id=?)`).bind(next,id,now,schedule.id,id),
    ])
  }

  const { results: pending } = await db.prepare(`SELECT id FROM st_attendance_report_runs
    WHERE email_status='queued' ORDER BY scheduled_at,id LIMIT 50`).all<{id:string}>()
  if (!pending.length) return
  const send = mail ? noticeSender(env) : null
  for (const { id } of pending) {
    // Claim once and resolve the current email against the same grant in the same D1 batch.
    const [claim, address] = await db.batch<{email:string}>([
      db.prepare(`UPDATE st_attendance_report_runs SET email_status='sending' WHERE id=? AND email_status='queued'`).bind(id),
      db.prepare(`SELECT r.email FROM st_attendance_report_runs d JOIN st_attendance_report_schedules s ON s.id=d.schedule_id
        JOIN st_attendance_report_recipients r ON ${sameGrant} WHERE d.id=? AND s.stopped_at IS NULL`).bind(id),
    ])
    if (!claim.meta.changes) continue
    const recipient = address.results[0]?.email
    const status = !recipient ? 'blocked' : !send ? 'not_configured' : (await send({
      id, recipient, subject: 'Weekly attendance report',
      body: `Open your private attendance report in Strap: ${new URL(attendanceDeliveryPath(id),env.AUTH_ORIGIN)}\nSign in with your manager account to view it.`,
    })).status
    await db.prepare("UPDATE st_attendance_report_runs SET email_status=? WHERE id=? AND email_status='sending'").bind(status,id).run()
  }
}
