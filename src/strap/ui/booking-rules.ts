// SCHED-006 on screen: the booking window and cancellation rule a member reads
// before booking, the exact effect shown before a cancellation, the owner's
// late-or-early choice at the desk, and the rules editor in Studio settings.
// The no-show fee (ATT-002) is disclosed with the rule and kept in its terms.
import { bookingVersion } from '../domain/booking-policy'
import { offerExpired, waitlistStopped } from './facts'
import { money, when, whenLabel, zoneOf } from './format'
import { body, cell, emptyLine, field, form, h, hidden, owner, panel, rows, select, table } from './shared'

const span = (minutes: number) => minutes % 60 ? `${minutes} min` : `${minutes / 60} hr`
const now = () => Date.now(), time = (value: unknown) => Date.parse(String(value))

/** Whether a member can book this class now, and when that changes. */
export function windowState(c: any, priority: boolean): 'open' | 'not-open' | 'closed' {
  const w = c.bookingWindow, opens = priority && w?.priorityOpensAt ? w.priorityOpensAt : w?.opensAt
  if (w && time(w.closesAt) <= now()) return 'closed'
  return opens && time(opens) > now() ? 'not-open' : 'open'
}

/** At the fall clock change the same hour comes twice. A different location’s
 * abbreviation is already included by when(). */
function cutoffTime(s: any, c: any, at: string) {
  const zone = c.timeZone ?? zoneOf(s)
  if (!zone || zone !== zoneOf(s)) return when(s, at, zone)
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(at))
  const suffix = parts.find(p => p.type === 'timeZoneName')?.value ?? zone
  return `<time datetime="${h(at)}">${h(whenLabel(s, at, zone))} ${h(suffix)}</time>`
}

/** A saved cutoff can change the queue even if the credit always returns. */
export function waitlistGuidance(s: any, c: any, b: any) {
  const policy = s.waitlistPolicy, at = b.cancelEffect?.cutoffAt
  const change = at && b.cancelTerms?.cutoffHours && policy?.lateWindow
  if (waitlistStopped(s, b)) return 'This place is past the cutoff for moving up.'
  if (b.moveFromBookingId || policy?.mode === 'offer' || (change === 'offer' && time(at) <= now())) {
    return change === 'none' ? `Offers stop at ${cutoffTime(s, c, at)}. Claim an offer before its deadline.` : 'An offer must be claimed before its deadline.'
  }
  if (change === 'offer') return `Automatic booking stops at ${cutoffTime(s, c, at)}. After that, a spot requires a claim.`
  if (change === 'none') return `Automatic booking stops at ${cutoffTime(s, c, at)}.`
  return 'Until class starts, an open spot goes to the next eligible person automatically.'
}

/** Show the current rule to a prospective booker and the saved terms to
 * someone who already holds a seat or a place in line. */
export function ruleLine(s: any, c: any) {
  if (!c.bookingWindow || c.status === 'cancelled' || time(c.start) <= now()) return ''
  const mine = rows(s, 'bookings').filter(b => b.classId === c.id && b.personId === s.actor.personId)
  const own = mine.find(b => b.status !== 'cancelled')
  if (own?.cancelEffect?.unpaid || offerExpired(own)) return ''
  // A legacy reservation without saved terms keeps its original free cancellation.
  const w = c.bookingWindow, terms = own ? own.cancelTerms : w
  const local = (at: string) => when(s, at, c.timeZone)
  const cutoff = own ? own.cancelEffect?.cutoffAt : w.cutoffAt
  const hours = own ? terms?.cutoffHours : w.cancelCutoffHours
  const fee = own ? terms?.lateFeeCents : w.lateCancelFeeCents
  const returns = own ? terms?.lateReturnsCredit : w.lateCancelReturnsCredit
  const late = returns ? (fee ? `the credit returns and a ${money(fee)} late fee is added` : '')
    : `the credit is kept${fee ? ` and a ${money(fee)} late fee is added` : ''}`
  const boundary = hours && late && cutoff ? cutoffTime(s, c, cutoff) : ''
  const noShow = terms?.noShowFeeCents ? ` Missing class without cancelling uses the credit and adds a ${money(terms.noShowFeeCents)} no-show fee.${terms.noShowGraceMinutes ? ` No-show marking starts ${terms.noShowGraceMinutes} minutes after class start.` : ''}` : ''
  if (own) {
    const applies = own.status === 'booked' ? 'Cancel' : 'If booked, cancel'
    const rule = !boundary ? `${applies} any time before class for your credit back.`
      : time(cutoff) > now() ? `${applies} before ${boundary} for your credit back. At or after that time, ${late}.`
      : `The cancellation cutoff was ${boundary}.` + (own.status === 'booked' ? '' : ` If you get a spot and cancel, ${late}.`)
    return `<small class="rule">${rule}${noShow}</small>`
  }
  const plan = w.plan ? `Your ${h(w.plan)} plan’s rule: ` : ''
  const opens = w.opensAt ? `Booking opens ${local(w.opensAt)}${w.priorityOpensAt ? ` (priority packs ${local(w.priorityOpensAt)})` : ''}; ` : ''
  const closes = (opens ? '' : 'Booking ') + (time(w.closesAt) === time(c.start) ? 'closes when class starts.' : `closes ${local(w.closesAt)}.`)
  const cancel = !boundary ? ' Cancel any time before class for your credit back.'
    : time(cutoff) <= now() ? ` The cancel cutoff has passed: ${late}.` : ` Cancel by ${boundary} for your credit back; later ${late}. The cutoff itself counts as late.`
  return `<small class="rule">${mine.length ? '<strong>New bookings</strong> · ' : ''}${plan}${opens}${closes}${cancel}${noShow}</small>`
}

/** The exact effect of cancelling now, as the domain will apply it. */
export function effectText(e: any, waitlisted: boolean) {
  if (waitlisted) return 'Leaving the waitlist costs nothing.'
  if (e.unpaid) return `Cancel now: the unpaid visit is released${e.feeCents ? `, ${money(e.feeCents)} late fee added` : ''}.`
  if (e.timing === 'early') return 'Cancel now: your credit returns.'
  return `Late cancel: ${e.creditReturned ? 'credit returns' : 'credit kept'}${e.feeCents ? `, ${money(e.feeCents)} fee added` : ''}.`
    + (e.creditReturned ? '' : ' The reserved credit counts as used.')
}

export const bookingFields = (b: any) => hidden('id', b.id) + hidden('expectedBookingVersion', bookingVersion(b))
const cancelFields = (b: any) => bookingFields(b) + hidden('terms', b.cancelEffect.key)

/** A member's own cancel button with its effect beside it. */
export function memberCancel(b: any, back: string) {
  const e = b.cancelEffect, waitlisted = b.status !== 'booked'
  if (!e) return ''
  return ` <small class="effect">${h(effectText(e, waitlisted))}</small> ${form('booking.cancel', back, cancelFields(b), waitlisted ? 'Leave waitlist' : 'Cancel', 'quiet', 'small')}`
}

/** Staff records how the request arrived and an explicit notice suppression. */
export const actionChannel = (selected = 'desk') => select('channel', 'Request channel', [['desk', 'Front desk'], ['phone', 'Phone'], ['inbox', 'Inbox']], selected)
export const actionNotice = () => '<label class="check"><input name="suppressNotice" type="checkbox" value="true"> Suppress the member notice</label>'
  + field('suppressionReason', 'Suppression reason (required when suppressing)', '', 'text', 'maxlength="500"')
export const cancellationReason = (s: any) => select('cancelReason', 'Cancellation reason', [['', 'Choose a reason'], ...rows(s, 'cancellationReasons').map(reason => [reason, reason] as [unknown, unknown])])

/** The same recorded policy effect appears before either desk choice. */
export function staffCancelControls(s: any, b: any, back: string) {
  const e = b.cancelEffect
  if (!owner(s) || !e) return ''
  const waitlisted = b.status !== 'booked'
  const fields = cancelFields(b) + cancellationReason(s) + actionChannel()
  const choice = !e.waivable ? form('booking.cancel', back, fields + (e.timing === 'early' ? actionNotice() : ''), waitlisted ? 'Remove from waitlist' : 'Cancel booking', 'quiet', 'small')
    : form('booking.cancel', back, fields + hidden('mode', 'late'), 'Late cancel', 'quiet', 'small')
      + form('booking.cancel', back, fields + hidden('mode', 'early') + actionNotice() + field('reason', 'Waiver reason (early cancel)', '', 'text', 'required maxlength="500"'), 'Early cancel: credit back, no fee', 'quiet', 'small')
  return `<p class="meta">${h(effectText(e, waitlisted))}${e.waivable ? ' Or waive it: an early cancel returns the credit with no fee and records your reason.' : ''}</p>${choice}`
}

/** Front desk, in a full-width roster row. */
export function staffCancel(s: any, name: string, b: any, back: string) {
  const controls = staffCancelControls(s, b, back)
  return controls ? `<tr class="cancel-row"><td colspan="6"><details class="more"><summary>Cancel for ${h(name)}</summary><div class="panel-body">${controls}</div></details></td></tr>` : ''
}

const ruleRow = (r: any) => `<tr>${cell('Applies to', h(r.plan ? `Plan: ${r.plan}` : r.service ?? 'All services (studio rule)'))}${cell('Booking opens', r.opensHoursBefore ? `${r.opensHoursBefore} hr before${r.priorityOpensHoursBefore ? `<small>Priority packs ${r.priorityOpensHoursBefore} hr before</small>` : ''}` : 'Any time')}${cell('Closes', r.closesMinutesBefore ? `${span(r.closesMinutesBefore)} before` : 'At start')}`
  + `${cell('Cancel cutoff', r.cancelCutoffHours ? `${r.cancelCutoffHours} hr before` : 'None')}${cell('Late cancel', `${r.lateCancelReturnsCredit ? 'Credit returns' : 'Credit kept'}${r.lateCancelFeeCents ? ` · ${money(r.lateCancelFeeCents)} fee` : ''}`)}${cell('No-show', (r.noShowFeeCents ? `${money(r.noShowFeeCents)} fee` : 'No fee') + ` · ${r.noShowGraceMinutes ?? 0} min grace`)}${cell('', form('bookingRule.remove', '/app/studio', hidden('id', r.id), 'Remove', 'quiet', 'small'), 'right')}</tr>`

export function rulesPanel(s: any) {
  const order = (r: any) => r.plan ? `2${r.plan}` : r.service === null ? '0' : `1${r.service}`
  const rules = rows(s, 'bookingRules').sort((a, b) => order(a).localeCompare(order(b)))
  const list = rules.length ? `<div class="table-wrap">${table(['Applies to', 'Booking opens', 'Closes', 'Cancel cutoff', 'Late cancel', 'No-show', ''], rules.map(ruleRow).join(''))}</div>` : emptyLine('No rules yet: booking stays open until class starts and every cancellation before class returns the credit.')
  const editor = form('bookingRule.save', '/app/studio', `<div class="row2">${field('service', 'Service (blank = all services)', '', 'text', 'maxlength="160" placeholder="Reformer"')}${field('plan', 'Or a plan name', '', 'text', 'maxlength="80" placeholder="Off-peak unlimited"')}</div><div class="row2">${field('opensHoursBefore', 'Booking opens (hours before; blank = any time)', '', 'number', 'min="1" max="8760" step="1"')}${field('priorityOpensHoursBefore', 'Priority packs open (hours before; blank = none)', '', 'number', 'min="1" max="8760" step="1"')}</div>`
    + `<div class="row2">${field('closesMinutesBefore', 'Booking closes (minutes before)', '0', 'number', 'required min="0" max="10080" step="1"')}${field('cancelCutoffHours', 'Cancel cutoff (hours before)', '0', 'number', 'required min="0" max="720" step="1"')}</div>`
    + `<div class="row2">${select('lateCancelReturnsCredit', 'After the cutoff', [['false', 'Credit is kept'], ['true', 'Credit returns']], 'false')}${field('lateFee', 'Late-cancel fee', '0.00', 'text', 'required inputmode="decimal"')}</div>`
    + `<div class="row2">${field('noShowFee', 'No-show fee', '0.00', 'text', 'required inputmode="decimal"')}${field('noShowGraceMinutes', 'No-show grace (minutes after start)', '0', 'number', 'required min="0" max="600" step="1"')}</div>`, 'Save booking rule')
  return panel('Booking and cancellation rules', `${list}${body(`<p class="meta">A plan’s rule replaces the service and studio rules for the bookings that plan pays for; a service’s rule replaces the studio rule for that service. Hours count back from the class start, so a daylight-saving change moves the clock time. A booking keeps the cancellation rule in force when it was made.</p>${editor}`)}`, { id: 'booking-rules', icon: 'clock' })
}
