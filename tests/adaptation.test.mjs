import assert from 'node:assert/strict'
import { test } from 'node:test'
import profile from '../examples/juniper-legal/profile.json' with { type: 'json' }
import { run } from './harness.mjs'

const hour = 3_600_000
function mondayOf(instant) {
  const date = new Date(instant)
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  return date.toISOString().slice(0, 10)
}

function postForm(h, name, back, fields) {
  return h.mf.dispatchFetch(h.origin + `/app/action?name=${name}&returnTo=${encodeURIComponent(back)}`, {
    method: 'POST',
    headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  })
}

test('Juniper Legal profile creates, finds and exports training topics and uses a native booking rule', () => run(async h => {
  await h.confirmSetup(h.owner)
  const studio = await h.send('/app/studio', undefined, h.owner)
  assert.match(studio.text, /option value="America\/Toronto"/)
  assert.equal((await postForm(h, 'studio.save', '/app/studio', {
    location: 'Toronto · Financial District', timeZone: 'America/Toronto',
  })).status, 303)
  assert.equal((await postForm(h, 'bookingRule.save', '/app/studio', {
    closesMinutesBefore: '1440', lateCancelReturnsCredit: 'true',
  })).status, 303)

  const instructor = await h.person('Avery', 'instructor')
  const member = await h.person('Morgan')
  const pack = await h.cmd('pack.prepare', { personId: member.id, credits: 2, amountCents: 0, expiresAt: '2099-12-31T00:00:00Z' })
  await h.cmd('pack.approve', { id: pack.id })

  const [category, otherCategory] = profile.classCategory.options
  const week = mondayOf(Date.now() + 14 * 24 * hour)
  const page = await h.send('/app/classes', undefined, h.owner)
  assert.match(page.text, /Workshops · Juniper Legal/)
  assert.match(page.text, /name="c0_category"/)
  assert.match(page.text, /\/brand\/installation\.css/)
  assert.equal((await postForm(h, 'classes.prepare', '/app/classes', {
    week, rows: '1', c0_title: 'Conducting a fair investigation', c0_category: category,
    c0_day: '0', c0_time: '10:00', c0_minutes: '60', c0_capacity: '12', c0_instructorId: instructor.id,
  })).status, 303)
  const draft = (await h.state()).drafts.find(record => record.type === 'classes')
  assert.equal(draft.classes[0].category, category)
  const review = await h.send('/app/classes', undefined, h.owner)
  assert.match(review.text, /Training topic: Workplace investigations/)
  const published = (await h.cmd('classes.publish', { id: draft.id })).classes[0]

  const seriesDate = new Date(Date.parse(week) + 2 * 24 * hour).toISOString().slice(0, 10)
  const seriesDraft = await h.cmd('series.prepare', {
    startDate: seriesDate, endDate: seriesDate, time: '14:00', minutes: 60, intervalWeeks: 1,
    title: 'Accommodation roundtable', capacity: 12, instructorId: instructor.id, category: profile.classCategory.options[2],
  })
  const series = await h.cmd('series.publish', { id: seriesDraft.id })
  assert.equal(series.classes[0].category, profile.classCategory.options[2])

  const start = new Date(Date.now() + 6 * hour).toISOString()
  const otherWeek = mondayOf(start)
  const other = {
    title: 'Respect at work', start, end: new Date(Date.parse(start) + hour).toISOString(),
    capacity: 12, instructorId: instructor.id, category: otherCategory,
  }
  const invalid = await h.cmd('classes.prepare', { week: otherWeek, classes: [{ ...other, category: 'Unknown' }] }, h.owner, 400)
  assert.equal(invalid.error, 'invalid_class_category')
  const otherDraft = await h.cmd('classes.prepare', { week: otherWeek, classes: [other] })
  const closing = (await h.cmd('classes.publish', { id: otherDraft.id })).classes[0]

  const query = `?category=${encodeURIComponent(category)}`
  for (const [route, cookie] of [['/app/classes', h.owner], ['/app', member.cookie]]) {
    const filtered = await h.send(route + query, undefined, cookie)
    const schedule = filtered.text.match(/<section[^>]+id="schedule"[\s\S]*?<\/section>/)?.[0] ?? ''
    assert.ok(schedule.includes('Conducting a fair investigation'), 'the selected topic appears in the schedule')
    assert.ok(!schedule.includes('Respect at work'), 'other topics are absent from the schedule')
  }
  const memberPage = await h.send('/app', undefined, member.cookie)
  assert.match(memberPage.text, /Reserve a workshop/)
  assert.match(memberPage.text, /Respect at work[\s\S]*Booking closed/)
  const denied = await h.cmd('booking.book', { classId: closing.id }, member.cookie, 409)
  assert.equal(denied.error, 'booking_window_closed')
  assert.equal((await h.cmd('booking.book', { classId: published.id }, member.cookie)).status, 'booked')

  const exported = await h.send('/api/strap/exit.json', undefined, h.owner)
  assert.equal(exported.status, 200)
  const row = exported.value.tables.st_records.find(record => record.id === published.id)
  assert.equal(JSON.parse(row.data).category, category)
  assert.ok(exported.value.csv['st_records.csv'].includes(JSON.stringify(row.data).replaceAll('"', '""')))
  assert.equal((await h.send('/api/strap/exit.json', undefined, member.cookie)).status, 403)
}, { profile }))
