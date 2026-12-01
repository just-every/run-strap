// Client invitations are sanitized copies; native owner offers stay private.
import { clock, dayOf, money, when, whenLabel } from './format'
import { body, emptyLine, field, form, h, hidden, owner, panel, rows, select, statusPill, textarea } from './shared'

const request = () => hidden('requestId', crypto.randomUUID())
const staffFields = (s: any, personId: string, channel = 'desk') => s.actor.role === 'member' ? '' : hidden('personId', personId) + select('channel', 'Request received by', [['desk', 'At the desk'], ['phone', 'Phone'], ['inbox', 'Email or inbox']], channel)
const identity = (s: any, personId: string, channel = 'desk') => request() + staffFields(s, personId, channel)
const scope = () => select('scope', 'Occurrences to change', [['this', 'This occurrence'], ['future', 'This and following occurrences']], 'this')

function occurrenceTerms(s: any, o: any) {
  const terms = o.cancelTerms
  return `<p><strong>${h(o.service)}</strong><br>${when(s, o.start, o.timeZone)} – ${clock(s, o.end, o.timeZone)} · ${h(o.timeZone)}<br>${[o.instructorName, o.location, o.room].filter(Boolean).map(h).join(' · ')}</p>`
    + (o.status === 'skipped' ? `<p>Not reserved: ${h(o.reason)}</p>` : '')
    + `<p class="meta">Equipment: ${h(Array.isArray(o.equipment) ? o.equipment.join(', ') || 'None' : o.equipment || 'None')}. Resource buffers: ${h(o.bufferBeforeMinutes)} minutes before, ${h(o.bufferAfterMinutes)} minutes after.</p>`
    + (o.packLabel ? `<p>Funding: ${h(o.packLabel)}</p>` : '')
    + (terms ? `<p>Cancellation cutoff: ${h(terms.cutoffHours)} hours before start. Late cancellation: ${terms.lateReturnsCredit ? 'original credit returns' : 'visit stays used'}, ${money(terms.lateFeeCents)} fee. No-show fee: ${money(terms.noShowFeeCents)}.</p>` : '')
}

export function appointmentPublicationPanel(s: any) {
  const back = '/app/classes#appointment-slots'
  const instructors = rows(s, 'people').filter(p => p.role === 'instructor' && p.active)
  const places = rows(s, 'locations')
  const compose = instructors.length && places.length ? form('appointment.offer.save', back, request()
    + field('service', 'Private service', '', 'text', 'required maxlength="160"')
    + select('locationId', 'Location', places.map(p => [p.id, p.name]))
    + select('instructorId', 'Instructor', instructors.map(p => [p.id, p.name]))
    + field('room', 'Room', '', 'text', 'required maxlength="100"')
    + `<div class="row2">${field('startDate', 'Appointment date', '', 'date', 'required')}${field('time', 'Local start time', '', 'time', 'required')}</div>`
    + field('durationMinutes', 'Length in minutes', 50, 'number', 'required min="5" max="600"')
    + textarea('equipment', 'Equipment (one name per line)', '', 'rows="2"')
    + `<div class="row2">${field('bufferBeforeMinutes', 'Preparation minutes', 0, 'number', 'min="0" max="1440"')}${field('bufferAfterMinutes', 'Cleanup minutes', 0, 'number', 'min="0" max="1440"')}</div>`,
  'Prepare private slot') : emptyLine('Set up a studio location and an active instructor to prepare a slot.')
  const slots = rows(s, 'appointmentSeriesOffers').filter(o => !o.rule && Date.parse(o.start) > Date.now())
    .sort((a, b) => a.start.localeCompare(b.start))
  return panel('Private appointment slots', body(`<details class="more"><summary>Prepare a private slot</summary><div class="panel-body">${compose}</div></details>`
    + slots.map(o => `<article data-owner-appointment-slot="${h(o.id)}">${occurrenceTerms(s, o)}`
      + (o.publishedAt ? '<p>Published for members</p>' : form('appointment.offer.publish', back, hidden('id', o.id), 'Publish slot for members')) + '</article>').join('')),
  { id: 'appointment-slots' })
}

function publishedSlots(s: any, personId: string, back: string, query?: URLSearchParams) {
  const slots = rows(s, 'publishedAppointmentSlots').filter(o => !o.memberIds || o.memberIds.includes(personId))
  if (!slots.length) return ''
  const service = query?.get('appointmentService') ?? '', location = query?.get('appointmentLocation') ?? ''
  const selected = slots.filter(o => (!service || o.service === service) && (!location || o.locationId === location))
  const filters = query ? `<form class="form" method="get" action="/app#client-appointments"><div class="row2">`
    + select('appointmentService', 'Service', [['', 'All services'], ...[...new Set(slots.map(o => o.service))].sort().map(v => [v, v] as [unknown, unknown])], service, '')
    + select('appointmentLocation', 'Location', [['', 'All locations'], ...new Map(slots.map(o => [o.locationId, o.location] as [unknown, unknown]))], location, '')
    + '</div><button class="btn-quiet" type="submit">Filter slots</button></form>' : ''
  const reviewed = rows(s, 'clientAppointmentSlotPreviews').filter(o => o.personId === personId)
  return '<h3>Book a private appointment</h3>' + filters + (selected.length ? selected.map(slot => {
    const review = reviewed.findLast(o => o.slotId === slot.id)
    const anchor = `appointment-slot-${slot.id}`
    const previewBack = `${back.split('#')[0]}#${anchor}`
    return `<article id="${h(anchor)}" data-appointment-slot="${h(slot.id)}">${occurrenceTerms(s, review?.occurrences[0] ?? slot)}`
      + (review ? '<p>Uses one visit from this pack.</p>' + form('appointment.client.accept', back,
        hidden('id', review.id) + hidden('key', review.key) + hidden('confirm', 'yes') + identity(s, personId), 'Book private appointment') : '')
      + form('appointment.client.slot.preview', previewBack, hidden('id', slot.id) + identity(s, personId), review ? 'Refresh appointment preview' : 'Preview appointment', 'quiet')
      + '</article>'
  }).join('') : emptyLine('No private slots match these filters.'))
}

function delivery(s: any, personId: string, back: string) {
  if (!owner(s)) return ''
  const offers = rows(s, 'appointmentSeriesOffers')
  if (!offers.length) return emptyLine('Prepare a private appointment offer before sending an invitation.')
  return `<details class="more"><summary>Send an appointment invitation</summary><div class="panel-body"><p>The member receives an in-app copy of these appointment terms. Sending an invitation holds no resources.</p>`
    + form('appointment.client.deliver', back, hidden('personId', personId) + request()
      + select('offerId', 'Private owner offer', [['', 'Choose a prepared offer'], ...offers.map(o => [o.id, `${o.occurrences[0].service} · ${whenLabel(s, o.occurrences[0].start, o.occurrences[0].timeZone)} · ${o.occurrences.length} dates`] as [unknown, unknown])])
      + field('depositAmount', 'Deposit owed externally ($)', '0.00', 'number', 'required min="0" step="0.01"'), 'Send in-app invitation') + '</div></details>'
}

function invitation(s: any, personId: string, back: string, offer: any) {
  return `<details class="more" open data-client-appointment-offer="${h(offer.id)}"><summary>Appointment invitation · ${h(offer.status)}</summary><div class="panel-body">`
    + offer.occurrences.map((o: any) => occurrenceTerms(s, o)).join('')
    + `<p>Deposit owed externally: <strong>${money(offer.depositCents)}</strong>. Strap does not charge a payment method.</p>`
    + (offer.status === 'delivered' ? form('appointment.client.accept', back, hidden('id', offer.id) + hidden('key', offer.key) + identity(s, personId)
      + '<label class="check"><input type="checkbox" name="confirm" value="yes" required>I accept these exact appointment terms and the deposit owed externally. This does not authorize a processor charge.</label>', 'Accept exact appointment terms') : '<p>Accepted. See the saved appointment below.</p>') + '</div></details>'
}

function changeControls(s: any, personId: string, back: string, reservation: any, o: any) {
  if (o.status !== 'booked' || !o.bookingId || Date.parse(o.start) <= Date.now()) return ''
  const ids = () => hidden('reservationId', reservation.id) + hidden('classId', o.classId ?? o.id) + identity(s, personId)
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: o.timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(o.start))
  return `<details class="more"><summary>Move this appointment</summary><div class="panel-body">`
    + form('appointment.client.move.prepare', back, ids() + scope() + `<div class="row2">${field('startDate', 'New appointment date', dayOf(s, o.start, o.timeZone), 'date', 'required')}${field('time', 'New local start time', time, 'time', 'required')}</div>` + `<p class="meta">Time zone: ${h(o.timeZone)}. Review policy fees before confirming.</p>`, 'Preview appointment move', 'quiet')
    + '</div></details><details class="more"><summary>Cancel this appointment</summary><div class="panel-body">'
    + form('appointment.client.cancel.prepare', back, ids() + scope() + textarea('reason', 'Cancellation reason', '', 'required maxlength="500" rows="2"'), 'Preview appointment cancellation', 'quiet') + '</div></details>'
}

function saved(s: any, personId: string, back: string, reservation: any) {
  const deposit = reservation.deposit
  const receipt = deposit && owner(s) && deposit.status === 'due' ? `<details class="more"><summary>Record received deposit</summary><div class="panel-body"><p>Record only money actually received through your external processor. This records a receipt; it does not charge or refund.</p>`
    + form('appointment.client.deposit.record', back, hidden('reservationId', reservation.id) + request()
      + field('depositAmount', 'Deposit received ($)', (deposit.amountCents / 100).toFixed(2), 'number', 'required readonly min="0.01" step="0.01"')
      + field('reference', 'External receipt reference', '', 'text', 'required maxlength="160"'), 'Record external deposit receipt') + '</div></details>' : ''
  return `<details class="more" open data-client-appointment="${h(reservation.id)}"><summary>Accepted appointments · ${h(reservation.status)}</summary><div class="panel-body">`
    + (deposit ? `<p>External deposit: ${money(deposit.amountCents)} · ${deposit.status === 'recorded' ? 'Receipt recorded' : deposit.status === 'not_required' ? 'No deposit required' : 'Owed externally'}${deposit.reference ? ' · ' + h(deposit.reference) : ''}</p>` : '')
    + reservation.occurrences.map((o: any) => `<article>${occurrenceTerms(s, o)}<p>${statusPill(o.status)}</p>${changeControls(s, personId, back, reservation, o)}</article>`).join('') + receipt + '</div></details>'
}

function preview(s: any, personId: string, back: string, entry: any) {
  const moving = entry.operation === 'move'
  return `<details class="more" open data-client-appointment-preview="${h(entry.id)}"><summary>Review appointment ${moving ? 'move' : 'cancellation'}</summary><div class="panel-body">`
    + entry.occurrences.map((o: any) => (o.before ? `<p>Originally: ${when(s, o.before.start, o.timeZone)}</p>` : '') + occurrenceTerms(s, o)).join('')
    + (entry.policy ?? []).map((p: any) => `<p>${when(s, entry.occurrences.find((o: any) => o.id === p.id)?.start, entry.occurrences.find((o: any) => o.id === p.id)?.timeZone)} · Policy fee: ${money(p.effect.feeCents)}. Fee owed: ${money(p.feeCents)}. ${moving ? 'Original funding allocation carries to the new time.' : p.creditReturned ? 'Original funding allocation returns.' : 'Original visit stays used; no allocation returns.'}</p>`).join('')
    + '<p>No payment is charged or refunded by this confirmation.</p>'
    + form('appointment.client.change.confirm', back, hidden('id', entry.id) + hidden('key', entry.key) + identity(s, personId, entry.channel), moving ? 'Confirm appointment move' : 'Confirm appointment cancellation') + '</div></details>'
}

export function clientAppointmentsPanel(s: any, personId: string, back: string, query?: URLSearchParams) {
  const ownMember = s.actor.role === 'member' && s.actor.personId === personId
  const scopedStaff = s.appointmentGrant?.enabled && s.appointmentGrant.memberIds.includes(personId)
  if (!personId || !ownMember && !owner(s) && !scopedStaff) return ''
  const offers = rows(s, 'clientAppointmentOffers').filter(o => o.personId === personId)
  const reservations = rows(s, 'appointments').filter(r => r.personId === personId && r.clientOfferId)
  const previews = rows(s, 'clientAppointmentPreviews').filter(p => p.personId === personId && p.status === 'preview')
  return panel('My appointments', body(publishedSlots(s, personId, back, query) + delivery(s, personId, back)
    + offers.map(o => invitation(s, personId, back, o)).join('')
    + previews.slice().reverse().map(p => preview(s, personId, back, p)).join('')
    + reservations.slice().reverse().map(r => saved(s, personId, back, r)).join('')
    + (!offers.length && !reservations.length ? emptyLine('No appointment invitations or bookings yet.') : '')), { id: 'client-appointments' })
}
