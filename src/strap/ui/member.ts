import { customization } from '../customization'
import { clientAppointmentsPanel } from './client-appointments'
import { serviceDocuments } from './signing-documents'
import { attendancePlanControls } from './attendance-plan'
import { reservationsPanel } from './reservations'
import { messagePreferencePanel } from './message-settings'
import { memberMove } from './member-move'
// A member's home: the classes they can book, their credits and the waiver.
import { cancellationCredit, eligiblePack, livePacks, offerExpired, packCanSeat, packLeft, packName, planReason, upcoming, waitlistOrigin, waitlistStopped, waiverSigned } from './facts'
import { quantity } from '../readable'
import { countsCredits, planTerms } from '../domain/entitlements'
import { packExpiration } from './pack-history'
import { weekTable } from './classes'
import { profile, scheduleCopy } from '../profile'
import { categorySearch } from './class-category'
import { field, body, emptyLine, emptyState, form, h, hidden, panel, rows } from './shared'
import { memberCancel, waitlistGuidance, windowState } from './booking-rules'
import { when } from './format'
import { packServiceEligible } from '../domain/pack-credits'
import { bookingSpot, ownSpot } from './spots'
import { memberCheckin } from './checkin'
import { noticesPanel } from './closures'
import { memberOffer } from './waitlist'

function bookingPack(s: any, b: any) {
  const pack = rows(s, 'packs').find(p => p.id === b.packId && p.personId === s.actor.personId)
  if (!pack || !countsCredits(pack)) return ''
  const left = quantity(pack.summary.remaining, 'credit')
  return ` <small><a href="/app/packs#pack-${h(pack.id)}">${h(packName(pack))} · ${left} left</a></small>`
}

/** Keep the last outcome beside the current options, even on a fresh visit. */
function cancellation(s: any, b: any) {
  if (!b) return ''
  const label: Record<string, string> = {
    early: 'Booking cancelled', late: 'Late cancellation', waitlist: 'Left the waitlist',
    offer_expired: 'Offer expired', waitlist_closed: 'Waitlist closed', class_cancelled: 'Class cancelled',
  }
  const outcome = label[b.cancellation]
  if (!outcome) return ''
  const spot = b.spot ? ` <small>Released ${h(b.spot)}</small>` : ''
  return `<span class="pill quiet">${outcome}</span>${spot} <small>${cancellationCredit(b)}</small>${bookingPack(s, b)}`
}

function waiting(s: any, c: any, b: any) {
  if (Date.parse(c.start) <= Date.now()) return '<span class="pill quiet">Waitlist ended</span> <small>No credit used</small>'
  const pack = eligiblePack(s, b.personId, c)
  const stopped = waitlistStopped(s, b)
  let next = waitlistGuidance(s, c, b)
  if (!b.moveFromBookingId && !pack) {
    next = (stopped ? next + ' ' : '') + 'You keep your place until class starts, but no available credit covers this class. <a href="/app/packs">Check My packs</a>.'
  } else if (stopped && !b.moveFromBookingId && c.occupancy.onlineOpen && windowState(c, pack.priorityBooking) === 'open') {
    next += ' Leaving gives up your position. You can then choose Book if the spot is still open.'
  } else next += ' Wait for a confirmed booking before coming.'
  return `<span role="status" class="pill pending">On the waitlist</span> <small>Position ${b.waitlistPosition} of ${c.occupancy.waiting} · No credit used</small> <small>${next}</small>`
    + memberCancel(b, '/app')
}

function bookAction(s: any, c: any) {
  if (c.privatePersonId) return c.status === 'cancelled' ? '<span class="pill quiet">Cancelled</span>' : '<span class="pill done">Private appointment</span>' + (rows(s, 'appointments').some(r => r.clientOfferId && r.occurrences.some((o: any) => (o.classId ?? o.id) === c.id)) ? '<small><a href="#client-appointments">Manage appointment</a></small>' : '<small>Contact the desk for changes.</small>')
  const mine = rows(s, 'bookings').filter(b => b.classId === c.id && b.personId === s.actor.personId)
  const own = mine.find(b => b.status !== 'cancelled')
  if (offerExpired(own)) return '<span class="pill quiet">Offer expired</span> <small>No credit used. Refresh Classes for updated availability.</small>'
  if (own?.status === 'offered') return memberOffer(s, own, '/app')
  if (own?.status === 'waitlisted') return waiting(s, c, own)
  if (own) {
    const origin = waitlistOrigin(s, own)
    return `<span role="status" class="pill done">Booked</span> ${ownSpot(c, own, '/app')}${origin ? ` <small>${origin}</small>` : ''}${bookingPack(s, own)}${memberCancel(own, '/app')}${memberMove(s,c,own)}`
  }
  const latest = mine.sort((a, b) => String(b.cancelledAt).localeCompare(String(a.cancelledAt)))[0]
  const prior = cancellation(s, latest)
  if (c.status === 'cancelled') return prior || '<span class="chip quiet">Class cancelled</span>'
  return prior + (prior ? ' ' : '') + bookingOptions(s, c)
}

function bookingOptions(s: any, c: any) {
  if (Date.parse(c.start) <= Date.now()) return ''
  const priority = rows(s, 'packs').some(p => p.personId === s.actor.personId && p.priorityBooking && packCanSeat(s, p, c) && packServiceEligible(p, c) && p.expiresAt > c.start && Date.parse(p.expiresAt) > Date.now())
  const open = windowState(c, priority)
  if (open === 'closed') return '<span class="chip quiet">Booking closed</span>'
  if (open === 'not-open') return `<span class="chip quiet">Opens&nbsp;${when(s, priority && c.bookingWindow.priorityOpensAt ? c.bookingWindow.priorityOpensAt : c.bookingWindow.opensAt, c.timeZone)}</span>`
  // Joining a full class spends nothing, even when the member cannot be seated yet.
  if (c.occupancy.onlineOpen === 0) {
    const needsCredit = !eligiblePack(s, s.actor.personId, c) ? '<small>You need a credit that covers this class to get a spot.</small>' : ''
    return needsCredit + form('booking.book', '/app', hidden('classId', c.id) + hidden('waitlist', 'true'), 'Join waitlist', 'primary', 'small')
  }
  if (!eligiblePack(s, s.actor.personId, c)) return `<span class="chip quiet">${h(planReason(s, s.actor.personId, c) ?? `No credit for this ${scheduleCopy.item.toLowerCase()}`)}</span>`
  return form('booking.book', '/app', hidden('classId', c.id) + bookingSpot(c), 'Book', 'primary', 'small')
}

export function memberHome(s: any, query: URLSearchParams) {
  const home = customization.customerHome
  const list = upcoming(s).filter(c => Date.parse(c.start) > Date.now() || rows(s, 'bookings').some(b => b.classId === c.id && b.personId === s.actor.personId))
  const results = categorySearch(list, query, '/app')
  const packs = livePacks(s, s.actor.personId), credits = packs.filter(countsCredits).reduce((n, p) => n + p.remaining, 0)
  const signed = waiverSigned(s, s.actor.personId)
  const waiver = s.waiver ? panel('Waiver', body(`<p class="letter">${h(s.waiver.text)}</p>${s.waiver.validDays ? `<p>Completion valid for ${s.waiver.validDays} days.</p>` : ''}${signed ? '<p class="meta" role="status">You completed this current version.</p>' : form('waiver.acknowledge', '/app', hidden('id', s.waiver.id) + (s.waiver.requiresSignature ? hidden('documentHash',s.waiver.documentHash) + field('signerName','Your full name',s.people.find((p: any)=>p.id===s.actor.personId)?.name ?? '', 'text','required maxlength="160"') + '<label class="check"><input type="checkbox" name="confirm" value="yes" required>I personally affirm this exact document. This does not authorize a payment.</label>' : ''), s.waiver.requiresSignature ? 'Sign this document' : 'I acknowledge this waiver version')}`), { id: 'waiver', icon: 'report' }) : ''
  const packLine = (p: any) => `<p class="meta" data-plan="${h(p.id)}">${h(packName(p))}: ${countsCredits(p) ? `${p.remaining} available` : `${h(planTerms(p.entitlement))}; ${h(packLeft(p))}`}; ${packExpiration(s, p.expiresAt)}${p.eligibleServices?.length ? ` · ${h(p.eligibleServices.join(', '))}` : ''}</p>`
  const creditPanel = panel('My credits', body(packs.length ? `${packs.some(countsCredits) ? `<p class="credits-big"><b>${credits}</b> ${credits === 1 ? 'credit' : 'credits'} to use</p>` : ''}${packs.map(packLine).join('')}` : '<p class="meta">You have no class credits. Ask the studio for a pack.</p>'), { icon: 'card' })
  const emptySchedule = results.active ? emptyLine('No upcoming results in this category.')
    : profile.schedule ? emptyState('calendar', `No ${scheduleCopy.title.toLowerCase()} open for booking`, 'Check back for the next published dates.')
      : emptyState('calendar', 'No classes open for booking', 'The studio has not published upcoming classes yet.')
  const schedule = results.entries.length ? `<div class="table-wrap">${weekTable(s, results.entries, c => bookAction(s, c))}</div>` : emptySchedule
  return `<div class="page"><div class="page-main"><div class="page-title"><h1>${h(home?.title ?? scheduleCopy.title)}</h1><p>${h(home?.description ?? scheduleCopy.introduction)}</p></div>${(s.intake?.missing ?? []).some((m: any) => m.personId === s.actor.personId)?'<p class="notice"><a href="/app/intake">Complete the current intake forms</a> before your next relevant enrollment.</p>':''}${noticesPanel(s)}${!signed ? `<p class="notice">Acknowledge the studio’s waiver before you book.</p>` : ''}${attendancePlanControls(s,s.actor.personId,'/app#attendance-plan')}${panel(scheduleCopy.book, (results.form ? body(results.form) : '') + schedule, { id: 'schedule', icon: 'calendar' })}${reservationsPanel(s,s.actor.personId,'/app#recurring-reservations')}${clientAppointmentsPanel(s,s.actor.personId,'/app#client-appointments')}</div><aside class="rail">${memberCheckin(s)}${creditPanel}<p><a href="/app/profile#studio-conversation">Ask the studio a question</a></p>${messagePreferencePanel(s)}${waiver}${serviceDocuments(s,s.actor.personId,'/app')}${rows(s,'acknowledgements').filter(a=>a.personId===s.actor.personId).map(a=>`<p><a href="/api/strap/waiver-evidence.json?id=${h(a.id)}">Download document evidence · ${h(a.signature?.documentVersion ?? a.waiverId)}</a> · <a href="/api/strap/waiver-evidence.html?id=${h(a.id)}">Download readable copy</a></p>`).join('')}${!waiver ? panel('Waiver', emptyLine('The studio has not published a waiver.'), { id: 'waiver' }) : ''}</aside></div>`
}
