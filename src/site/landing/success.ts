// 02 Member success: why Ana Patel stopped, the consented message offering only
// open classes, and the booking at 11:42 am, joined by arrows (downward at 390).
import { html } from '../html'
import { arrow, avatar, check, heading } from './parts'

const why = ['Usual routine · Tue and Thu 6:00 am Reformer Flow', 'Last attended Tue Sep 29', 'Missed available classes Oct 1, Oct 6 and Oct 8', 'Membership active · no freeze', 'Ana’s recorded availability · evenings']
const booked = ['Barre · Thu Oct 22 · 7:00 pm', 'East Nashville', 'Booked 11:42 am · one eligible credit used', 'Confirmation in her studio conversation']
const joint = html`<span class="flow-arrow" aria-hidden="true">${arrow}</span>`

export const success = html`<section class="band band-sea success" aria-labelledby="success-title"><div class="wrap">
  ${heading('success-title', 'Member success · Mon Oct 19 · 10:05 am', 'Missed for three weeks. Booked by noon.')}
  <p class="lede">The member-success agent flags a change in Ana’s routine. The owner reviews and sends an in-app offer with her permission, and Ana books a class from the message.</p>
  <div class="flow">
    <article class="card flow-card"><header class="card-head"><h3>Ana Patel’s attendance</h3>${avatar('AP')}</header><ul class="rows">${why.map(r => html`<li>${r}</li>`)}</ul><p class="card-foot"><span class="pill pill-plum">No visit in 3 weeks</span></p></article>
    ${joint}
    <article class="card flow-card text-card"><header class="card-head"><h3>Message to Ana <span>· sent 10:05 am</span></h3></header>
      <div class="chat"><p class="bubble out">If you’d like to come back to class, here are available times that fit your preferences. Choose a class below to book with an eligible credit.</p><p class="bubble in">Ana chose Barre · Thu Oct 22 · 7:00 pm</p><p class="chat-time">11:41 am</p></div>
      <p class="card-note">Open classes that fit her availability</p></article>
    ${joint}
    <article class="card flow-card"><header class="card-head"><h3>Booked</h3><span class="head-tick">${check(true)}</span></header><ul class="rows">${booked.map(r => html`<li>${r}</li>`)}</ul></article>
  </div>
</div></section>`
