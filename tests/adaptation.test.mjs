import assert from 'node:assert/strict'
import { test } from 'node:test'
import profile from '../examples/juniper-legal/profile.json' with { type: 'json' }
import { validateProfile } from '../src/strap/profile.ts'
import { addDays, localDate, mondayOf } from '../src/strap/zone.ts'
import { run } from './harness.mjs'

const hour = 3_600_000
const torontoWeek = instant => mondayOf(localDate(instant, profile.timeZone))

function postForm(h, name, back, fields) {
  return h.mf.dispatchFetch(h.origin + `/app/action?name=${name}&returnTo=${encodeURIComponent(back)}`, {
    method: 'POST',
    headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  })
}

test('Juniper Legal profile creates, finds and exports training topics and uses a native booking rule', () => run(async h => {
  assert.deepEqual(validateProfile(profile), profile)
  assert.throws(() => validateProfile({ ...profile, unrelated: 'extra input' }), /only brand, schedule, classCategory and timeZone/)
  assert.throws(() => validateProfile({ brand: { ...profile.brand, unrelated: 'extra input' } }), /Use a brand name/)
  const setup = await h.send('/setup', undefined, h.owner)
  assert.match(setup.text, /Juniper Legal/)
  await h.confirmSetup(h.owner)
  const lobby = await h.send('/')
  assert.match(lobby.text, /Juniper Legal runs practical workplace training/)
  assert.match(lobby.text, /<title>Juniper Legal · Strap<\/title>/)
  assert.match(lobby.text, /Powered by <a href="https:\/\/run-strap\.com">Strap<\/a>/)
  assert.match((await h.send('/signin')).text, /Juniper Legal/)
  const theme = await h.send('/brand/installation.css')
  assert.match(theme.headers.get('content-type'), /^text\/css/)
  assert.match(theme.text, /--rer-accent: #205647/)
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
  const week = torontoWeek(Date.now() + 14 * 24 * hour)
  const page = await h.send('/app/classes', undefined, h.owner)
  assert.match(page.text, /Workshops · Juniper Legal/)
  assert.match(page.text, /name="c0_category"/)
  assert.match(page.text, /\/brand\/installation\.css/)
  assert.equal((await postForm(h, 'classes.prepare', '/app/classes', {
    week, rows: '1', c0_title: 'Conducting a fair investigation', c0_category: category,
    c0_day: '6', c0_time: '22:00', c0_minutes: '60', c0_capacity: '12', c0_instructorId: instructor.id,
  })).status, 303)
  const draft = (await h.state()).drafts.find(record => record.type === 'classes')
  assert.equal(draft.classes[0].category, category)
  assert.equal(draft.classes[0].localDate, addDays(week, 6))
  assert.equal(draft.classes[0].start.slice(0, 10), addDays(week, 7), 'a Sunday evening workshop belongs to the reviewed Toronto week')
  const review = await h.send('/app/classes', undefined, h.owner)
  assert.match(review.text, /Training topic: Workplace investigations/)
  const published = (await h.cmd('classes.publish', { id: draft.id })).classes[0]

  const seriesDate = addDays(week, 2)
  const seriesCategory = profile.classCategory.options[2]
  assert.match(page.text, /name="category"/)
  assert.equal((await postForm(h, 'series.prepare', '/app/classes#timetable', {
    startDate: seriesDate, endDate: seriesDate, time: '14:00', minutes: '60', intervalWeeks: '1',
    title: 'Accommodation roundtable', capacity: '12', instructorId: instructor.id, category: seriesCategory,
  })).status, 303)
  const seriesDraft = (await h.state()).seriesChanges.find(record => record.type === 'series')
  assert.match((await h.send('/app/classes', undefined, h.owner)).text, /Training topic: Accommodation and return to work/)
  const series = await h.cmd('series.publish', { id: seriesDraft.id })
  const seriesClass = series.classes[0]
  assert.equal(seriesClass.category, seriesCategory)
  const change = await h.cmd('series.change.prepare', { classId: seriesClass.id, scope: 'this', reason: 'Room availability', change: { time: '15:00' } })
  await h.cmd('series.change.approve', { id: change.id, impact: change.impact.key })
  assert.equal((await h.state()).classes.find(record => record.id === seriesClass.id).category, seriesCategory)

  const start = new Date(Date.now() + 6 * hour).toISOString()
  const otherWeek = torontoWeek(start)
  const other = {
    title: 'Respect at work', start, end: new Date(Date.parse(start) + hour).toISOString(),
    capacity: 12, instructorId: instructor.id, category: otherCategory,
  }
  const invalid = await h.cmd('classes.prepare', { week: otherWeek, classes: [{ ...other, category: 'Unknown' }] }, h.owner, 400)
  assert.equal(invalid.error, 'invalid_class_category')
  const otherDraft = await h.cmd('classes.prepare', { week: otherWeek, classes: [other] })
  const closing = (await h.cmd('classes.publish', { id: otherDraft.id })).classes[0]
  const anotherInstructor = await h.person('Casey', 'instructor')
  const restrictedDraft = await h.cmd('classes.prepare', { week: otherWeek, classes: [{ ...other, title: 'Different instructor workshop', category, instructorId: anotherInstructor.id }] })
  await h.cmd('classes.publish', { id: restrictedDraft.id })

  const query = `?category=${encodeURIComponent(category)}`
  for (const [route, cookie] of [['/app/classes', h.owner], ['/app/classes', instructor.cookie], ['/app', member.cookie]]) {
    const filtered = await h.send(route + query, undefined, cookie)
    const schedule = filtered.text.match(/<section[^>]+id="schedule"[\s\S]*?<\/section>/)?.[0] ?? ''
    assert.ok(schedule.includes('Conducting a fair investigation'), 'the selected topic appears in the schedule')
    assert.ok(!schedule.includes('Respect at work'), 'other topics are absent from the schedule')
    if (cookie === instructor.cookie) assert.ok(!schedule.includes('Different instructor workshop'), 'the filter cannot widen instructor access')
  }
  const memberPage = await h.send('/app', undefined, member.cookie)
  assert.match(memberPage.text, /Reserve a workshop/)
  assert.match(memberPage.text, /<span data-rer-name>Juniper Legal<\/span>/, 'the signed-in shell names the company')
  assert.match(memberPage.text, /<title>[^<]*· Juniper Legal<\/title>/, 'the signed-in title names the company')
  const closingRow = memberPage.text.match(/<tr\b[^>]*>(?:(?!<\/tr>)[\s\S])*Respect at work[\s\S]*?<\/tr>/)?.[0] ?? ''
  assert.match(closingRow, /Booking closed/)
  const denied = await h.cmd('booking.book', { classId: closing.id }, member.cookie, 409)
  assert.equal(denied.error, 'booking_window_closed')
  assert.equal((await h.cmd('booking.book', { classId: published.id }, member.cookie)).status, 'booked')

  const exported = await h.send('/api/strap/exit.json', undefined, h.owner)
  assert.equal(exported.status, 200)
  const row = exported.value.tables.st_records.find(record => record.id === published.id)
  assert.equal(JSON.parse(row.data).category, category)
  assert.ok(exported.value.csv['st_records.csv'].includes(JSON.stringify(row.data).replaceAll('"', '""')))
  assert.equal((await h.send('/api/strap/exit.json', undefined, member.cookie)).status, 403)
  await run(async fresh => {
    await fresh.confirmSetup(fresh.owner)
    const lobby = await fresh.send('/')
    assert.match(lobby.text, /Strap/)
    assert.doesNotMatch(lobby.text, /Juniper Legal/)
    assert.equal((await fresh.send('/brand/installation.css')).status, 404)
    assert.deepEqual((await fresh.state()).classes, [])
    assert.equal((await fresh.cmd('classes.prepare', { week: otherWeek, classes: [{ ...other, instructorId: (await fresh.person('Riley', 'instructor')).id }] }, fresh.owner, 400)).error, 'invalid_class_category')
  })
}, { profile }))
