import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from './harness.mjs'
import { fixedClock } from './fixed-clock.mjs'

const links = (html, pattern) => [...html.matchAll(pattern)].map(m => m[1].replaceAll('&amp;', '&'))

test('a fresh install publishes its first week from first-run content: a visitor opens the plain timetable at / and /classes and asks for a place', () => run(async h => {
  // The first request (the owner's claim) applied the content once: seven classes, published and public.
  const classes = (await h.state()).classes
  assert.equal(classes.length, 7)
  assert.ok(classes.every(c => c.status === 'published' && c.timeZone === 'America/Los_Angeles'))
  assert.equal(classes.filter(c => c.title === 'Paddleboard').length, 1)
  const evening = classes.find(c => c.title === 'Paddleboard')
  assert.equal(new Date(evening.start).getUTCDay(), 1)
  assert.equal(new Date(evening.localDate + 'T12:00:00Z').getUTCDay(), 0)
  assert.equal(evening.instructorName, 'Lee Park')

  const home = await h.send('/', undefined, ''), page = await h.send('/classes', undefined, '')
  for (const response of [home, page]) {
    assert.equal(response.status, 200, response.text)
    assert.match(response.text, /Class timetable/)
    assert.match(response.text, /An all-levels flow on the dock/)
    assert.match(response.text, /Ana teaches every morning class/)
    assert.match(response.text, /Lee Park/)
    assert.doesNotMatch(response.text, /@first-run\.invalid/)
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  }
  // A plain visit to the embed address goes to the studio's own page; the embed keeps its exact-origin check.
  const plain = await h.send('/booking/widget', undefined, '')
  assert.equal(plain.status, 303); assert.equal(plain.headers.get('location'), '/classes')
  assert.equal((await h.send('/booking/widget?embeddingOrigin=' + encodeURIComponent('https://elsewhere.example'), undefined, '')).status, 403)
  assert.equal((await h.send('/booking/widget?embeddingOrigin=' + encodeURIComponent('https://lakeside.example'), undefined, '')).status, 200)

  // The visitor picks a class: Select class leads to sign-in; Request an invitation records a request the owner reviews.
  const select = links(page.text, /href="(\/booking\/select\?[^"]+)"/g)
  const chosen = await h.send(select.find(path => !path.includes('join=true')), undefined, '')
  assert.equal(chosen.status, 303); assert.match(chosen.headers.get('location'), /^\/app\/widget\?selection=[0-9a-f]{64}$/)
  const join = await h.send(select.find(path => path.includes('join=true')), undefined, '')
  assert.equal(join.status, 303)
  const form = await h.send(join.headers.get('location'), undefined, '')
  assert.equal(form.status, 200); assert.match(form.text, /Request my invitation/)
  const posted = await h.mf.dispatchFetch(h.origin + join.headers.get('location'), { method: 'POST', redirect: 'manual', headers: { origin: h.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'Visiting Paddler', email: 'paddler@visitor.example', adultConfirmed: 'yes', confirm: 'yes' }).toString() })
  assert.equal(posted.status, 200); assert.match(await posted.text(), /Invitation request recorded/)
  await h.confirmSetup(h.owner)
  assert.match((await h.send('/app/studio', undefined, h.owner)).text, /paddler@visitor\.example/)

  // Applied once: later requests write nothing more, and the owner's own publication replaces the installer's.
  await h.send('/classes', undefined, '')
  assert.equal((await h.state()).classes.length, 7)
  await h.cmd('widget.settings.save', { enabled: false, origins: ['https://lakeside.example'], confirm: true })
  assert.equal((await h.send('/classes', undefined, '')).status, 404)
  assert.match((await h.send('/', undefined, '')).text, /Sign in/)
}, { entry: 'tests/first-run-worker.ts', mailEdge: true }))

test('an unclaimed installation serves the first timetable to visitors and does not republish on restart', () => run(async h => {
  const [home, timetable] = await Promise.all([h.send('/'), h.send('/classes')])
  for (const page of [home, timetable]) {
    assert.equal(page.status, 200)
    assert.match(page.text, /Class timetable/)
    assert.match(page.text, /Dock yoga/)
  }
  assert.equal((await h.send('/setup/state')).value.state, 'unclaimed')
  assert.equal((await h.send('/app/classes')).status, 303)
  const audit = () => h.db.prepare("SELECT data FROM st_records WHERE kind IN ('approval','widgetPublicationEvent') ORDER BY id").all()
  const before = await audit()
  assert.ok(before.results.length >= 10 && before.results.every(row => row.data.includes('"first-run"')))
  await h.setAuth({})
  assert.match((await h.send('/')).text, /Dock yoga/)
  assert.deepEqual((await audit()).results, before.results)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM rer_first_run').first('count'), 1)
}, { entry: 'tests/first-run-worker.ts', unclaimed: true }))

test('first content skips demo mode and preserves an existing owner timetable draft', () => run(async h => {
  assert.equal((await h.send('/classes')).status, 404)
  await h.confirmSetup(h.owner)
  const teacher = await h.cmd('person.save', { name: 'Owner-selected instructor', email: 'teacher@studio.example', role: 'instructor' })
  const monday = new Date()
  monday.setUTCDate(monday.getUTCDate() + 14 - ((monday.getUTCDay() + 6) % 7))
  const week = monday.toISOString().slice(0, 10)
  await h.cmd('classes.prepare', { week, classes: [{ title: 'Owner-selected class', start: week + 'T11:00:00Z', end: week + 'T12:00:00Z', capacity: 5, instructorId: teacher.id }] })
  const before = await h.db.prepare('SELECT id, kind, data FROM st_records ORDER BY id').all()
  await h.setAuth({ RER_DEMO: '0' })
  assert.equal((await h.send('/classes')).status, 404)
  assert.deepEqual((await h.db.prepare('SELECT id, kind, data FROM st_records ORDER BY id').all()).results, before.results)
  assert.equal(await h.db.prepare('SELECT count(*) AS count FROM st_people').first('count'), 1)
}, { entry: 'tests/first-run-worker.ts', auth: { RER_DEMO: '1' }, mailEdge: true }))

test('local front door can publish a timetable without allowing another site to embed it', () => run(async h => {
  const page = await h.send('/classes')
  assert.equal(page.status, 200)
  assert.match(page.text, /Dock yoga/)
  assert.equal((await h.send('/booking/widget?embeddingOrigin=https://other.example')).status, 403)
  const settings = await h.db.prepare("SELECT data FROM st_records WHERE id='widget-settings'").first('data')
  assert.deepEqual(JSON.parse(settings).origins, [])
}, { entry: 'tests/first-run-worker.ts', unclaimed: true, hostname: 'strap-review.localhost', auth: { STRAP_FIRST_RUN_CASE: 'noWebsite' } }))

test('first content publishes the supplied public name for an existing instructor', () => run(async h => {
  await h.confirmSetup(h.owner)
  const teacher = await h.cmd('person.save', { name: 'Private legal name', email: 'ana@lakeside.example', role: 'instructor' })
  await h.setAuth({ RER_DEMO: '0' })
  const page = await h.send('/classes')
  assert.equal(page.status, 200)
  assert.match(page.text, /Ana Cruz/)
  assert.doesNotMatch(page.text, /Private legal name|ana@lakeside\.example/)
  const state = await h.state()
  assert.equal(state.people.find(person => person.id === teacher.id).name, 'Private legal name')
  assert.ok(state.classes.some(entry => entry.instructorId === teacher.id))
}, { entry: 'tests/first-run-worker.ts', auth: { RER_DEMO: '1' }, mailEdge: true }))

test('first content does not assign a class to a pre-existing namesake without a matching email', () => run(async h => {
  await h.confirmSetup(h.owner)
  const namesake = await h.cmd('person.save', { name: 'Lee Park', email: 'different-lee@studio.example', role: 'instructor' })
  await h.setAuth({ RER_DEMO: '0' })
  const state = await h.state()
  const taught = state.classes.find(entry => entry.title === 'Paddleboard')
  assert.equal(taught.instructorName, 'Lee Park')
  assert.notEqual(taught.instructorId, namesake.id)
  assert.equal(state.people.filter(person => person.name === 'Lee Park').length, 2)
}, { entry: 'tests/first-run-worker.ts', auth: { RER_DEMO: '1' }, mailEdge: true }))

const invalidContent = async scenario => run(async h => {
  assert.equal((await h.send('/classes')).status, 500)
  for (const table of ['st_people', 'st_records', 'rer_first_run']) {
    assert.equal(await h.db.prepare('SELECT count(*) AS count FROM ' + table).first('count'), 0, table)
  }
}, { entry: 'tests/first-run-worker.ts', unclaimed: true, auth: { STRAP_FIRST_RUN_CASE: scenario } })

test('first content rejects an empty schedule or ambiguous identity without partial writes', async t => {
  for (const scenario of ['noOffers', 'noPeople', 'noTimetable', 'duplicateOffer', 'duplicateEmail']) {
    await t.test(scenario, () => invalidContent(scenario))
  }
})

test('first content rejects a class time skipped by daylight saving', t =>
  fixedClock(t, new URL(import.meta.url), '2027-03-12T12:00:00Z', () => invalidContent('clockChange')))
