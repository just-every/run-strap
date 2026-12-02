// The studio's first published timetable, from the company's first-run content
// (src/first-run.json "content": `rer setup --answers FILE` with a `company`
// object, or `node scripts/first-week.mjs --answers FILE` until rer ships that).
// It runs Strap's own owner commands in memory as the installer, then writes
// their records in one atomic batch, the way the demo studio is built. It never
// touches a studio that already has classes or a public schedule: that is the
// owner's, so a later run, or another isolate's at the same moment, writes nothing.
import { Transaction, loadSystem } from '../domain/store'
import { savePerson } from '../domain/people'
import { prepareClasses, publishClasses } from '../domain/classes'
import { saveStudio, studioSettings } from '../domain/studio'
import { FIRST_RUN_PUBLISHER, embeddingOrigins, publishWidgetClass, publishWidgetInstructor } from '../domain/booking-widget'
import { list, type Actor, type Person } from '../domain/types'
import { addDays, isZone, localDate, localInstant, mondayOf } from '../zone'

export interface FirstRunContent {
  name?: string; timeZone?: string; email?: string; address?: string; website?: string
  offers?: { name: string; minutes?: number; capacity?: number; description?: string }[]
  people?: { name: string; email?: string; bio?: string }[]
  timetable?: { day: string; time: string; offer?: string; instructor?: string }[]
  weeks?: number
}

const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const installer: Actor = { id: FIRST_RUN_PUBLISHER, email: '', role: 'owner', isOwner: true }

type Offer = NonNullable<FirstRunContent['offers']>[number]
/** The classes the weekly timetable makes over the next `weeks` weeks (from tomorrow on the studio's clock), by Monday week. */
export function firstWeeks(content: FirstRunContent, timeZone: string, now: Date) {
  const offers = content.offers ?? [], today = localDate(now, timeZone), weeks = Math.min(Math.max(content.weeks ?? 2, 1), 8)
  const byWeek = new Map<string, { offer: Offer; start: string; end: string; instructor?: string }[]>()
  for (let n = 1; n <= weeks * 7; n++) {
    const date = addDays(today, n), day = days[(new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7]
    for (const slot of content.timetable ?? []) {
      const offer = offers.find(o => o.name === slot.offer) ?? offers[0]
      if (slot.day !== day || !offer) continue
      const start = localInstant(date, slot.time, timeZone)
      if (Date.parse(start) <= now.getTime() + 60 * 60_000) continue
      byWeek.set(mondayOf(date), [...byWeek.get(mondayOf(date)) ?? [], { offer, start, end: new Date(Date.parse(start) + (offer.minutes ?? 60) * 60_000).toISOString(), instructor: slot.instructor }])
    }
  }
  return byWeek
}

export async function applyFirstRun(env: { DB: D1Database; AUTH_ORIGIN: string }, content: FirstRunContent) {
  const db = env.DB, { state } = await loadSystem(db)
  if (list(state, 'class').length || state.records.has('widget-settings')) return
  const tx = new Transaction(db, state, installer)
  const timeZone = studioSettings(state)?.timeZone ?? (isZone(content.timeZone) ? content.timeZone : 'America/New_York')
  if (!studioSettings(state)) {
    const location = content.address && content.address.length <= 80 ? content.address : content.name ?? 'Studio'
    saveStudio(tx, { location: location.slice(0, 80), timeZone, ...(content.name ? { legalName: content.name } : {}) })
  }
  // Instructors: the content's people, each with a mailbox (theirs, the company's, or one that never delivers).
  const instructors: Person[] = []
  for (const [index, given] of (content.people ?? []).entries()) {
    let email = (given.email ?? (index === 0 && content.email ? content.email : `instructor-${index + 1}@first-run.invalid`)).toLowerCase()
    if (state.people.some(p => p.email?.toLowerCase() === email && p.role !== 'instructor')) email = `instructor-${index + 1}@first-run.invalid`
    const existing = state.people.find(p => p.email?.toLowerCase() === email && p.active && !p.erasedAt)
    const saved = existing ?? await savePerson(tx, { name: given.name, email, role: 'instructor', active: true }) as Person
    if (!existing) state.people.push(saved)
    instructors.push(saved)
  }
  if (!instructors.length) return
  const teacher = (name?: string) => instructors.find(p => p.name === name) ?? instructors[0]
  const published = []
  for (const [week, slots] of firstWeeks(content, timeZone, new Date())) {
    const draft = prepareClasses(tx, { week, classes: slots.map(s => ({ title: s.offer.name, service: s.offer.name, start: s.start, end: s.end, capacity: s.offer.capacity ?? 12, instructorId: teacher(s.instructor).id })) })
    published.push(...publishClasses(tx, { id: draft.id }).classes)
  }
  if (!published.length) return
  // The public schedule: on the studio's own page (/classes), embeddable on the company's website, and open to adults asking for an invitation.
  const origins = [content.website, env.AUTH_ORIGIN].flatMap(origin => { try { return embeddingOrigins([origin]) } catch { return [] } })
  const settings = { id: 'widget-settings', publicationId: crypto.randomUUID(), enabled: true, signupRequests: true, origins: [...new Set(origins)], revision: 1, publishedAt: new Date().toISOString(), publishedBy: FIRST_RUN_PUBLISHER }
  tx.put('widgetSettings', settings); tx.put('widgetPublicationEvent', { ...settings, id: crypto.randomUUID(), settingsId: settings.id })
  for (const entry of published) {
    const offer = (content.offers ?? []).find(o => o.name === entry.service)
    publishWidgetClass(tx, { classId: entry.id, description: offer?.description ?? `${entry.title}, ${Math.round((Date.parse(entry.end) - Date.parse(entry.start)) / 60_000)} minutes.`, approved: true })
  }
  for (const [index, given] of (content.people ?? []).entries()) if (given.bio && instructors[index]) publishWidgetInstructor(tx, { instructorId: instructors[index].id, publicName: given.name, bio: given.bio, approved: true })
  try {
    await db.batch([
      // Nothing is written when the owner (or another isolate) changed the studio since it was read.
      tx.statement('INSERT INTO st_assert(value) SELECT CASE WHEN version=? THEN 1 ELSE 0 END FROM st_meta WHERE id=1', state.version),
      ...tx.sql,
      tx.statement('INSERT INTO st_widget_connections(id,publication_id) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET publication_id=excluded.publication_id', settings.publicationId),
      tx.statement('UPDATE st_meta SET version=version+1 WHERE id=1'), tx.statement('DELETE FROM st_assert'),
    ])
  } catch (error) {
    if (/st_assert|CHECK constraint|UNIQUE constraint/.test(String(error))) return
    throw error
  }
}
