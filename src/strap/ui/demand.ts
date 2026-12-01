import { dayOf, when } from './format'
import { cell, h, hidden, person, select, table } from './shared'

export const addedClassBookingLink = (classId: string) => `<a href="/app#class-${encodeURIComponent(classId)}">Book the added class</a>`

export function recommendationControls(d: any) {
  if (!d.recommendation) return ''
  const labels: Record<string, string> = {
    'in-app-waitlist': 'In-app notice to eligible waitlisted members',
    'in-app-and-email': 'In-app + configured email',
    'no-affected-reservations': d.recommendation.action === 'additional' ? 'No eligible waitlisted members' : 'No affected reservations',
  }
  return select('notification', 'Member notification', [[d.recommendation.notification, labels[d.recommendation.notification]]],
    d.recommendation.notification, 'aria-label="Member notification"') + hidden('impact', d.impact.key)
}

export function recommendationEvidence(s: any, d: any) {
  if (!d.recommendation) return ''
  const evidence = table(['Source class', 'Demand', 'Attendance', 'Coverage history'], d.recommendation.evidence.map((c: any) =>
    `<tr>${cell('Source class', `<a href="/app?day=${encodeURIComponent(dayOf(s, c.start, c.timeZone))}&amp;class=${encodeURIComponent(c.classId)}#class-${h(c.classId)}">${h(c.title)}</a><small>${when(s, c.start, c.timeZone)}</small>`)}${cell('Demand', `${c.reserved} / ${c.capacity} reserved · ${c.waiting} waiting · ${c.offered} offered`)}${cell('Attendance', `${c.attended} attended · ${c.noShows} no-shows`)}${cell('Coverage history', `${c.substitutions.length} substitutions`)}</tr>`).join(''))
  const notices = d.impact.classes.flatMap((c: any) => c.bookings)
  const waitlistNotice = d.impact.waitlistNotice
  const waitlistPreview = waitlistNotice && d.noticeRecipients?.length ? `<div class="panel-body"><strong>${h(waitlistNotice.subject)}</strong><p class="letter">${h(waitlistNotice.body)}</p><p>Link: Book the added class</p><ul class="impact">${d.noticeRecipients.map((id: string) => `<li>${h(person(s,id))}</li>`).join('')}</ul></div>` : ''
  const changesPreview = notices.map((n: any) =>
    `<div class="panel-body" data-notice-booking-id="${h(n.bookingId)}"><strong>${h(person(s,n.personId))} · ${h(n.subject)}</strong><p class="letter">${h(n.body)}</p></div>`).join('')
  const preview = waitlistPreview || changesPreview ? `<details class="more"><summary>Review member notices</summary>${waitlistPreview}${changesPreview}</details>` : ''
  const channel = d.recommendation.action === 'additional' && !d.impact.notices ? '' : h(d.recommendation.email) + ' · '
  return `<p><strong>Demand recommendation: ${h(d.recommendation.action)}</strong> · ${h(d.recommendation.reason)}</p>${evidence}`
    + `<p>${channel}${d.impact.notices} ${d.impact.notices === 1 ? 'notice' : 'notices'} · no money or credits changed.</p>${preview}`
    + (d.stale ? '<p role="alert">Source facts changed. Request a fresh recommendation before approval.</p>' : '')
}
