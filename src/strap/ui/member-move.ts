import { classTitle } from './facts'
import { clock, dayOf, dayShort, money } from './format'
import { form, hidden, select } from './shared'

/** Uses the same cancellation effect and eligibility fences as the staff door. */
export function memberMove(s: any, current: any, booking: any, back = '/app') {
  if (booking.status !== 'booked' || !booking.cancelEffect || booking.attendance || booking.checkedInAt) return ''
  const targets = s.classes.filter((c: any) => c.id !== current.id && !c.privatePersonId && c.status === 'published' && Date.parse(c.start) > Date.now()
    && !s.bookings.some((b: any) => b.personId === booking.personId && b.classId === c.id && b.status !== 'cancelled'))
  if (!targets.length) return ''
  const effect = booking.cancelEffect
  return `<details class="more"><summary>Reschedule</summary><p class="meta">${effect.unpaid ? 'The unpaid visit moves.' : 'The original credit moves with the booking.'} Current move fee: ${money(effect.feeCents)}. For a full class, the original seat stays booked until you claim a vacancy.</p>`
    + form('booking.move', back, hidden('requestId', crypto.randomUUID()) + hidden('id', booking.id) + hidden('sourceClassId', current.id) + hidden('terms', effect.key)
      + select('classId', 'New class', targets.map((c: any) => [c.id, `${classTitle(c)} · ${dayShort(s, dayOf(s, c.start, c.timeZone))} · ${clock(s, c.start, c.timeZone)}`])), 'Confirm reschedule', 'quiet', 'small') + '</details>'
}
