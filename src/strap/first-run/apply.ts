// Prepare and publish the initial timetable through the ordinary studio
// commands, using a distinct installer actor and one atomic batch.
import type { FirstRunContent as RerFirstRunContent } from '@runeditrun/rer/modules/first-run'
import { Transaction, loadSystem } from '../domain/store'
import { savePerson } from '../domain/people'
import { prepareClasses, publishClasses } from '../domain/classes'
import { saveStudio, studioSettings } from '../domain/studio'
import { FIRST_RUN_PUBLISHER, allowsEmbedding, publishWidgetClass, publishWidgetInstructor, saveWidgetSettings } from '../domain/booking-widget'
import { DomainError, insist, integer, list, type Actor, type Person, type State } from '../domain/types'
import { wallStart } from '../domain/series-model'
import { addDays, localDate, mondayOf } from '../zone'

export interface FirstRunContent extends RerFirstRunContent {
  name?: string; timeZone?: string; address?: string; website?: string
  offers?: { name: string; minutes?: number; capacity?: number; description?: string }[]
  people?: { name: string; email?: string; bio?: string }[]
  timetable?: { day: string; time: string; offer?: string; instructor?: string }[]
  weeks?: number
}

const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const installer: Actor = { id: FIRST_RUN_PUBLISHER, email: '', role: 'owner', isOwner: true }

type Offer = NonNullable<FirstRunContent['offers']>[number]
/** The classes the weekly timetable makes over the next `weeks` weeks (from tomorrow on the studio's clock), by Monday week. */
function firstWeeks(content: FirstRunContent, timeZone: string, now: Date) {
  const { offers, people, timetable } = content
  insist(Array.isArray(offers) && offers.length > 0, 'first_run_offers_required')
  insist(Array.isArray(people) && people.length > 0, 'first_run_people_required')
  insist(Array.isArray(timetable) && timetable.length > 0, 'first_run_timetable_required')
  const offersByName = new Map(offers.map(offer => [offer.name, offer]))
  insist(offersByName.size === offers.length, 'first_run_offer_names_must_be_unique')
  const today = localDate(now, timeZone), weeks = integer(content.weeks ?? 2, 'first_run_weeks', 1, 8)
  const pattern = timetable.map(slot => {
    insist(slot && days.includes(slot.day) && typeof slot.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time), 'first_run_slot_requires_day_and_hh_mm')
    const offer = slot.offer === undefined ? offers[0] : offersByName.get(slot.offer)
    insist(offer, 'first_run_slot_offer_must_name_a_company_offer')
    insist(slot.instructor === undefined || people.some(p => p.name === slot.instructor), 'first_run_slot_instructor_must_name_a_company_person')
    return { ...slot, offer }
  })
  const byWeek = new Map<string, { offer: Offer; start: string; end: string; instructor?: string }[]>()
  for (let n = 1; n <= weeks * 7; n++) {
    const date = addDays(today, n), day = days[(new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7]
    for (const slot of pattern) {
      const { offer } = slot
      if (slot.day !== day) continue
      const start = wallStart(date, slot.time, timeZone)
      byWeek.set(mondayOf(date), [...byWeek.get(mondayOf(date)) ?? [], { offer, start, end: new Date(Date.parse(start) + (offer.minutes ?? 60) * 60_000).toISOString(), instructor: slot.instructor }])
    }
  }
  return { schedule: byWeek, people }
}

async function prepareFirstRun(tx: Transaction, content: FirstRunContent, origin: string) {
  const { state } = tx
  const timeZone = studioSettings(state)?.timeZone ?? content.timeZone ?? 'America/New_York'
  if (!studioSettings(state)) {
    const location = content.address && content.address.length <= 80 ? content.address : content.name ?? 'Studio'
    saveStudio(tx, { location: location.slice(0, 80), timeZone, ...(content.name ? { legalName: content.name } : {}) })
  }
  const { schedule, people } = firstWeeks(content, timeZone, new Date())
  const instructors = new Map<string, Person>()
  const emails = new Set<string>()
  for (const [index, given] of people.entries()) {
    insist(!instructors.has(given.name), 'first_run_instructor_names_must_be_unique')
    const email = (given.email ?? `instructor-${index + 1}@first-run.invalid`).toLowerCase()
    insist(!emails.has(email), 'first_run_instructor_emails_must_be_unique')
    emails.add(email)
    const existing = given.email ? state.people.find(p => p.email?.toLowerCase() === email) : undefined
    insist(!existing || existing.role === 'instructor' && existing.active && !existing.erasedAt, 'first_run_instructor_conflicts_with_existing_person', 409)
    const saved = existing ?? await savePerson(tx, { name: given.name, email, role: 'instructor', active: true }) as Person
    if (!existing) state.people.push(saved)
    instructors.set(given.name, saved)
    if (!state.records.has('widget-instructor:' + saved.id)) {
      publishWidgetInstructor(tx, { instructorId: saved.id, publicName: given.name, bio: given.bio, approved: true })
    }
  }
  const defaultInstructor = instructors.values().next().value
  for (const [week, slots] of schedule) {
    const draft = prepareClasses(tx, { week, classes: slots.map(s => ({
      title: s.offer.name, service: s.offer.name, start: s.start, end: s.end,
      capacity: s.offer.capacity ?? 12,
      instructorId: (s.instructor === undefined ? defaultInstructor : instructors.get(s.instructor))?.id,
    })) })
    for (const [index, entry] of publishClasses(tx, { id: draft.id }).classes.entries()) {
      const offer = slots[index].offer
      publishWidgetClass(tx, { classId: entry.id, description: offer.description ?? `${entry.title}, ${offer.minutes ?? 60} minutes.`, approved: true })
    }
  }
  const own = new URL(origin)
  const website = content.website ? new URL(content.website) : undefined
  const origins = [
    ...(allowsEmbedding(own) ? [own.origin] : []),
    ...(website?.protocol === 'https:' ? [website.origin] : []),
  ]
  saveWidgetSettings(tx, { enabled: true, signupRequests: true, origins, confirm: true })
}

function hasTimetable(state: State) {
  return state.records.has('widget-settings') || list(state, 'class').length > 0 ||
    list(state, 'draft').some(draft => draft.type === 'classes' || draft.type === 'series')
}

export async function applyFirstRun({ DB: db, AUTH_ORIGIN }: { DB: D1Database; AUTH_ORIGIN: string }, content: FirstRunContent) {
  for (let attempt = 0; ; attempt++) {
    const { state, who } = await loadSystem(db)
    if (hasTimetable(state)) return
    const tx = new Transaction(db, state, installer)
    await prepareFirstRun(tx, content, AUTH_ORIGIN)
    // Use the system transaction fence after recording the installer as the author.
    const commit = new Transaction(db, state, who)
    commit.sql = tx.sql
    try {
      await commit.commit()
      return
    } catch (error) {
      if (attempt >= 2 || !(error instanceof DomainError) || error.code !== 'conflict_refresh_and_retry') throw error
      const current = await db.prepare('SELECT version FROM st_meta WHERE id=1').first<number>('version')
      if (current === state.version) throw error
    }
  }
}
