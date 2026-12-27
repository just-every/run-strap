// One class's people for the front desk: booked in order, then the waitlist and
// cancellations, each with their state, the pack that pays for the spot and
// anything owed. Check in, and a no-show once class starts, are the desk's
// actions here; the owner corrects a no-show or late cancel below the row.
import { attendance, balance, cancellationCredit, eligiblePack, livePacks, offerExpired, packName, shortLeft, waitlistOrigin, waitlistStopped, waiverSigned } from './facts'
import { countsCredits } from '../domain/entitlements'
import { quantity } from '../readable'
import { clock, dayOf, datePlain, money } from './format'
import { icon } from './icons'
import { avatar, form, h, hidden, owner, person, rows, select } from './shared'
import { staffCancel, waitlistGuidance } from './booking-rules'
import { bookingActionRow, bulkCancel } from './booking-actions'
import { correctionNote, correctionRow } from './attendance'
import { deskSpot, spotLine, staffSpotRow } from './spots'
import { alertNotes } from './checkin'
import { checkinMessage, checkinQueueScript, queuedCheckin } from './checkin-queue'
import { acceptForMember, offerLine } from './waitlist'
import { deskForm, deskNote } from './desk'

// Instructors see who is in their class and their check-in alerts (waiver and
// pack), never members' balances.
function state(s: any, c: any, b: any, started: boolean) {
  const signed = (yes: string, no: string) => owner(s) ? (waiverSigned(s, b.personId) ? yes : no) : ''
  const line = (tone: string, glyph: string, title: string, sub: string) => `<div class="state ${tone}"><span class="mark">${icon(glyph)}</span><div><strong>${h(title)}</strong><span>${sub}</span></div></div>`
  if (b.cancellation === 'waitlist_closed') return line('', 'cross', 'Class cancelled', 'Waitlist closed · No credit used')
  if (b.cancellation === 'class_cancelled') return line('', 'cross', 'Class cancelled', cancellationCredit(b))
  if (['move_replaced','move_completed'].includes(b.cancellation)) return line('', 'dot', 'Move request closed', b.cancellation === 'move_completed' ? 'Moved to this class' : 'Moved elsewhere')
  if (b.cancellation === 'offer_expired' || offerExpired(b)) return line('', 'cross', 'Offer expired', 'Not claimed in time · No credit used')
  if (b.status === 'cancelled') {
    const fee = owner(s) && b.feeCents ? ` · ${money(b.feeCents)} fee` : ''
    const waiver = owner(s) && b.waiver ? ` · Waived: ${h(b.waiver.reason)}` : ''
    return line('', 'cross', b.cancellation === 'late' ? 'Late cancel' : 'Cancelled', cancellationCredit(b, fee) + waiver)
  }
  if (b.status === 'offered') return line('pending', 'wait', 'Spot offered', owner(s) ? offerLine(s, b) : 'Waiting for them to claim it')
  if (b.status === 'waitlisted') {
    if (started) return line('', 'dot', 'Waitlist ended', 'No credit used')
    const detail = !owner(s) ? 'Waiting for a spot'
      : waitlistStopped(s, b) ? waitlistGuidance(s, c, b)
      : !waiverSigned(s, b.personId) ? 'Waiver not signed'
      : !b.moveFromBookingId && !eligiblePack(s, b.personId, c) ? 'No credit that covers this class'
      : waitlistGuidance(s, c, b)
    return line('pending', 'wait', 'Waitlist', detail)
  }
  if (b.attendance === 'excused') return line('', 'dot', 'Excused', 'Credit returned')
  if (b.attendance === 'no_show') return line('pending', 'cross', 'No-show', `Credit used${owner(s) && b.noShowFeeCents ? ` · ${money(b.noShowFeeCents)} fee` : ''}`)
  if (b.checkedInAt) return line('done', 'check', 'Checked in', h(clock(s, b.checkedInAt)))
  if (started) return line('pending', 'alert', 'Not checked in', signed('Waiver signed', 'Waiver not signed'))
  return line('', 'dot', 'Booked', signed('Waiver signed', 'Waiver not signed'))
}

function packChip(s: any, c: any, b: any) {
  if (!owner(s)) return ''
  const pack = rows(s, 'packs').find(p => p.id === b.packId) ?? (b.status !== 'booked' ? eligiblePack(s, b.personId, c) : null)
  if (!pack) {
    const available = livePacks(s, b.personId).filter(countsCredits).reduce((sum, p) => sum + p.remaining, 0)
    return `<span class="chip quiet">${b.unpaid ? 'Unpaid visit' : available ? `${available} left for other classes` : 'No credit'}</span>`
  }
  const left = countsCredits(pack) ? `${pack.summary.remaining} left` : shortLeft(pack)
  return `<a class="chip" href="/app/packs#pack-${h(pack.id)}">${h(packName(pack))} · ${h(left)}</a>`
}

function note(s: any, b: any) {
  if (b.alerts) return alertNotes(s, b)
  if (!owner(s)) return '<span class="note none">—</span>'
  const owed = balance(s, b.personId)
  if (owed > 0) return `<span class="note owes">Owes ${money(owed)}</span>`
  const pack = rows(s, 'packs').find(p => p.id === b.packId)
  if (pack && Date.parse(pack.expiresAt) - Date.now() < 7 * 86_400_000) return `<span class="note">Pack ends ${h(datePlain(dayOf(s, pack.expiresAt)).replace(/, \d{4}$/, ''))}</span>`
  return '<span class="note none">—</span>'
}

export function roster(s: any, c: any, back: string) {
  const { booked, offered, waiting, cancelled } = attendance(s, c.id)
  const started = Date.parse(c.start) <= Date.now()
  const open = c.status === 'published' && !started
  const canRecord = c.status === 'published' && (owner(s) || s.actor.personId === c.instructorId)
  const line = (b: any, n: string) => {
    const actionable = owner(s) && open && b.status !== 'cancelled' && !offerExpired(b)
    const origin = waitlistOrigin(s, b)
    const spot = b.spot ? `<div><small>${b.status === 'booked' ? 'Spot:' : 'Released'} ${h(b.spot)}</small></div>` : ''
    const needsAttendance = canRecord && b.status === 'booked' && !b.checkedInAt && !b.attendance
    const canQueue = needsAttendance && c.status === 'published' && b.canCheckIn !== false
    const checkin = canQueue ? queuedCheckin(s.actor.id, c.id, b.id, b.checkinVersion, back, 'Check in', '', 'small') : ''
    const noShow = needsAttendance && Date.parse(c.start) + (b.cancelTerms?.noShowGraceMinutes ?? 0)*60_000 <= Date.now()
      ? `<div data-checkin-alternative>${form('attendance.noshow', back, hidden('id', b.id), 'No-show', 'quiet', 'small')}</div>` : ''
    return `<tr id="booking-${h(b.id)}" data-checkin-row><td class="n">${n}</td><td class="who-cell"><div class="who">${avatar(person(s, b.personId))}${owner(s) ? `<a href="/app/people?person=${encodeURIComponent(b.personId)}#person">${h(person(s, b.personId))}</a>` : `<span>${h(person(s, b.personId))}</span>`}</div></td>`
      + `<td data-label="Status"><div data-checkin-current>${state(s, c, b, started)}</div>${canQueue ? checkinMessage : ''}${origin ? `<div><small>${origin}</small></div>` : ''}${spot}${owner(s) ? correctionNote(b) : ''}${owner(s) && b.status === 'booked' ? `<small>${b.capacityPool === 'held' ? 'Desk-held' : 'Online'} spot · ${h(b.bookingChannel ?? 'online')}${deskNote(b)}</small>` : ''}</td><td data-label="Pack">${packChip(s, c, b)}</td><td data-label="Notes">${note(s, b)}</td>`
      + `<td class="act">${actionable && b.status === 'offered' ? acceptForMember(s, b, back) : ''}${checkin}${noShow}</td></tr>${actionable ? staffCancel(s, person(s, b.personId), b, back) : ''}${bookingActionRow(s, c, b, back)}${owner(s) ? staffSpotRow(s, c, b, back) : ''}${correctionRow(s, person(s, b.personId), b, back)}`
  }
  const body = [...booked.map((b, i) => line(b, String(i + 1))), ...offered.map(b => line(b, '—')), ...waiting.map((b, i) => line(b, `W${i + 1}`)), ...cancelled.map(b => line(b, '—'))].join('')
  const table = `<div class="roster" id="roster"><table><thead><tr><th>#</th><th>Member</th><th>Status</th><th>Pack</th><th>Notes</th><th><span class="visually-hidden">Action</span></th></tr></thead><tbody>${body || `<tr><td colspan="6" class="note">No one has booked this class yet.</td></tr>`}</tbody></table>`
  if (c.status === 'cancelled') {
    const seats = cancelled.filter(b => b.cancellation === 'class_cancelled').length
    const places = cancelled.filter(b => b.cancellation === 'waitlist_closed').length
    return table + `<p class="roster-foot"><span>Class closed · ${quantity(seats, 'booking')} cancelled · ${quantity(places, 'waitlist place')} closed</span></p></div>`
  }
  const queue = started && waiting.length ? `${quantity(waiting.length, 'waitlist place')} ended` : `${waiting.length} waiting`
  return table
    + bulkCancel(s, c, booked, back)
    + spotLine(s, c)
    + `<p class="roster-foot"><span>${c.occupancy.booked - c.occupancy.offered} / ${c.occupancy.total} booked${c.occupancy.offered ? ` · ${c.occupancy.offered} held for an offer` : ''} · ${c.occupancy.onlineBooked} / ${c.occupancy.online} online · ${c.occupancy.heldBooked} / ${c.occupancy.held} desk-held</span></p>`
    + (owner(s) && open ? deskForm(s, c, back) : '')
    + (owner(s) && open ? `<p class="roster-foot"><a href="/app/retail?cartClass=${encodeURIComponent(c.id)}#desk-cart">Start a drop-in and merchandise cart</a></p>` : '')
    + `<p class="roster-foot"><span>${booked.length} booked · <span data-checked-in-count>${booked.filter(b => b.checkedInAt).length}</span> checked in · ${booked.filter(b => b.attendance === 'no_show').length} no-show · ${queue} · ${cancelled.length} cancelled</span></p></div>`
    + (canRecord ? checkinQueueScript : '')
}
