// Prepare and publish the initial timetable through the ordinary studio
// commands, using a distinct installer actor and one atomic batch.
import type { FirstRunContent as RerFirstRunContent } from '@runeditrun/rer/modules/first-run'
import { Transaction, loadSystem } from '../domain/store'
import { savePerson } from '../domain/people'
import { prepareClasses, publishClasses } from '../domain/classes'
import { saveStudio, studioSettings } from '../domain/studio'
import { FIRST_RUN_PUBLISHER, publishWidgetClass, publishWidgetInstructor, saveWidgetSettings } from '../domain/booking-widget'
import { DomainError, insist, integer, list, type Actor, type Person, type State } from '../domain/types'
import { addDays, localDate, localInstant, mondayOf } from '../zone'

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
  const offers = content.offers ?? [], people = content.people ?? []
  const today = localDate(now, timeZone), weeks = integer(content.weeks ?? 2, 'first_run_weeks', 1, 8)
  insist(Array.isArray(content.timetable), 'first_run_timetable_must_be_a_list')
  const pattern = content.timetable.map(slot => {
    insist(slot && days.includes(slot.day) && /^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time), 'first_run_slot_requires_day_and_hh_mm')
    const offer = slot.offer === undefined ? offers[0] : offers.find(o => o.name === slot.offer)
    insist(slot.offer === undefined || offer, 'first_run_slot_offer_must_name_a_company_offer')
    insist(slot.instructor === undefined || people.some(p => p.name === slot.instructor), 'first_run_slot_instructor_must_name_a_company_person')
    return { ...slot, offer }
  })
  const byWeek = new Map<string, { offer: Offer; start: string; end: string; instructor?: string }[]>()
  if (!people.length) return byWeek
  for (let n = 1; n <= weeks * 7; n++) {
    const date = addDays(today, n), day = days[(new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7]
    for (const slot of pattern) {
      const { offer } = slot
      if (slot.day !== day || !offer) continue
      const start = localInstant(date, slot.time, timeZone)
      byWeek.set(mondayOf(date), [...byWeek.get(mondayOf(date)) ?? [], { offer, start, end: new Date(Date.parse(start) + (offer.minutes ?? 60) * 60_000).toISOString(), instructor: slot.instructor }])
    }
  }
  return byWeek
}

async function prepareFirstRun(tx: Transaction, content: FirstRunContent, origin: string) {
  const { state } = tx
  const timeZone = studioSettings(state)?.timeZone ?? content.timeZone ?? 'America/New_York'
  if (!studioSettings(state)) {
    const location = content.address && content.address.length <= 80 ? content.address : content.name ?? 'Studio'
    saveStudio(tx, { location: location.slice(0, 80), timeZone, ...(content.name ? { legalName: content.name } : {}) })
  }
  const schedule = firstWeeks(content, timeZone, new Date())
  const instructors = new Map<string, Person>()
  for (const [index, given] of (content.people ?? []).entries()) {
    insist(!instructors.has(given.name), 'first_run_instructor_names_must_be_unique')
    const email = (given.email ?? `instructor-${index + 1}@first-run.invalid`).toLowerCase()
    const existing = given.email
      ? state.people.find(p => p.email?.toLowerCase() === email)
      : state.people.find(p => p.role === 'instructor' && p.name === given.name)
    insist(!existing || existing.role === 'instructor' && existing.active && !existing.erasedAt, 'first_run_instructor_conflicts_with_existing_person', 409)
    const saved = existing ?? await savePerson(tx, { name: given.name, email, role: 'instructor', active: true }) as Person
    if (!existing) state.people.push(saved)
    instructors.set(given.name, saved)
    if (!state.records.has('widget-instructor:' + saved.id)) {
      publishWidgetInstructor(tx, { instructorId: saved.id, publicName: saved.name, bio: given.bio, approved: true })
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
  const website = content.website ? new URL(content.website) : undefined
  const origins = website?.protocol === 'https:' ? [origin, website.origin] : [origin]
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
