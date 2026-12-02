import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fixedClock } from './fixed-clock.mjs'
import { run } from './harness.mjs'

const capture = JSON.parse(await readFile(new URL('./fixtures/mindbody/harborlight-studio.json', import.meta.url)))
const data = capture.clients.flatMap(page => page.Clients)
const classes = capture.classes.flatMap(page => page.Classes)
const preview = 'import.mindbody.preview'
const apply = 'import.mindbody.apply'
const count = (input, carried) => ({in:input, carried, reportedNotCarried:input - carried})

test('moves a paginated Mindbody studio through the owner door and books with the imported credits', t =>
  fixedClock(t, import.meta.url, '2026-12-02T08:15:00Z', () => run(async h => {
    assert.equal((await h.confirmSetup(h.owner)).status, 303)
    await h.cmd(preview, {capture}, '', 401)
    const commands = (await h.send('/api/strap/commands', undefined, h.owner)).value.commands
    assert.deepEqual(commands.filter(command => [preview, apply].includes(command.name)).map(command => command.roles),
      [['owner'], ['owner']])
    const broken = structuredClone(capture)
    broken.clients.pop()
    const missing = await h.cmd(preview, {capture:broken}, h.owner, 422)
    assert.match(missing.error, /Missing result pages for clients/)
    const missingClass = {...capture, classVisits:capture.classVisits.slice(1)}
    assert.match((await h.cmd(preview, {capture:missingClass}, h.owner, 422)).error, /Missing class visit response/)

    const plan = await h.cmd(preview, {capture}, h.owner)
    assert.equal(plan.status, 'preview')
    assert.deepEqual(plan.counts, {
      clients:count(241,238), staff:count(5,5), locations:count(2,2), classes:count(26,25),
      classPacks:count(233,232), bookings:count(199,199), attendance:count(90,90),
      waitlist:count(2,2), balances:count(241,237),
    })
    for (const reason of ['deleted_upstream', 'duplicate_source_row', 'invalid_or_ambiguous_class_time',
      'vendor_media_link_not_transferred', 'missing_or_invalid_usd_balance', 'promotional_opt_in_has_no_email_confirmation_evidence']) {
      assert.ok(plan.issues.some(issue => issue.reason === reason), reason)
    }
    assert.doesNotMatch(JSON.stringify(plan), /@example\.com|https:\/\/example\.com/)
    assert.equal((await h.state()).people.length, 0)
    await h.cmd(apply, {capture, fingerprint:'stale'}, h.owner, 409)
    const start = performance.now()
    const writes = await Promise.all([h.send('/api/strap/command', {name:apply,input:{capture,fingerprint:plan.fingerprint}}, h.owner),
      h.send('/api/strap/command', {name:apply,input:{capture,fingerprint:plan.fingerprint}}, h.owner)])
    const applied = writes.find(result => result.value.status === 'applied')
    assert.ok(applied, JSON.stringify(writes.map(result => ({status:result.status, error:result.value.error}))))
    assert.ok(writes.every(result => [200,409].includes(result.status)))
    assert.deepEqual(applied.value.counts, plan.counts)
    const s = await h.state()
    assert.equal(s.people.filter(person => person.role === 'member').length, plan.counts.clients.carried)
    assert.equal(s.people.filter(person => person.role === 'instructor').length, plan.counts.staff.carried)
    assert.equal(s.locations.length, plan.counts.locations.carried)
    assert.equal(s.classes.length, plan.counts.classes.carried)
    assert.equal(s.packs.length, plan.counts.classPacks.carried)
    assert.equal(s.bookings.filter(booking => booking.status !== 'waitlisted').length, plan.counts.bookings.carried)
    assert.equal(s.bookings.filter(booking => booking.attendance || booking.cancellation === 'late').length, plan.counts.attendance.carried)
    assert.equal(s.bookings.filter(booking => booking.status === 'waitlisted').length, plan.counts.waitlist.carried)
    assert.equal(s.charges.filter(charge => charge.reason === 'mindbody_opening_balance').length, plan.counts.balances.carried)
    assert.equal(s.balances.filter(balance => balance.openingBalanceUnknown).length, 1)
    assert.match((await h.send('/app/packs', undefined, h.owner)).text, /Opening balance unavailable/)
    assert.equal(s.payments.length, 0)
    assert.equal(s.noticeDeliveries.length, 0)
    assert.equal(s.staffNotices.length, 0)
    for (const table of ['oa_tokens','rer_mail_development_outbox']) {
      assert.equal(await h.db.prepare('SELECT COUNT(*) AS count FROM ' + table).first('count'), 0)
    }
    const snapshot = () => h.db.batch(['st_meta', 'st_people', 'st_records', 'oa_operators'].map(table =>
      h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid'))).then(rows => rows.map(row => row.results))
    const beforeReplay = await snapshot()
    const replay = await h.cmd(apply, {capture, fingerprint:plan.fingerprint}, h.owner)
    assert.deepEqual(replay, {...applied.value,status:'already_applied'})
    assert.equal(JSON.stringify(await snapshot()), JSON.stringify(beforeReplay))
    assert.match((await h.cmd(preview, {capture:{...capture,publishTimetable:false}}, h.owner,409)).error, /already_imported/)
    t.diagnostic(`Concurrent apply and owner reconciliation ${Math.round(performance.now() - start)} ms`)

    // Five source records through owner and customer entry points. Sign-in is a
    // normal customer-initiated login through the development sink, after checking import silence.
    const memberSource = data[0]
    const member = s.people.find(person => person.email === memberSource.Email)
    assert.deepEqual([member.name,member.email,member.active,member.role], ['Amélie Nguyễn',memberSource.Email,true,'member'])
    const ownerPeople = await h.send('/app/people?person=' + member.id, undefined, h.owner)
    assert.equal(ownerPeople.status, 200)
    assert.match(ownerPeople.text, /Amélie Nguyễn/)
    const session = await h.signIn(memberSource.Email)
    const mine = await h.state(session)
    assert.equal(mine.actor.personId, member.id)
    assert.equal(mine.messagePreference.optedOut, !memberSource.SendScheduleEmails)
    assert.equal(mine.people.filter(person => person.role === 'member').length, 1)
    assert.match((await h.send('/app/profile', undefined, session)).text, /Amélie Nguyễn/)
    await h.cmd(preview, {capture}, session, 403)

    const pack = s.packs.find(pack => pack.personId === member.id)
    const sourcePack = capture.clientServices[0][0].ClientServices[0]
    assert.deepEqual([pack.name,pack.credits,pack.remaining,pack.expiresAt],
      [sourcePack.Name,sourcePack.Count,sourcePack.Remaining,'2027-07-01T05:00:00.000Z'])
    assert.deepEqual(mine.packs, [pack])
    assert.match((await h.send('/app/packs', undefined, session)).text, /Harbor 10-class pass · otoño/)
    const opening = s.charges.find(charge => charge.personId === member.id)
    assert.equal(opening.amountCents, -memberSource.AccountBalance * 100)
    assert.equal(mine.balances[0].balanceCents, 4725)
    assert.match((await h.send('/app/packs', undefined, session)).text, /\$47\.25/)
    assert.match((await h.send('/app/packs', undefined, h.owner)).text, /\$47\.25/)

    const sourceClass = classes[10]
    const entry = s.classes.find(item => item.start === '2026-12-08T00:15:00.000Z')
    assert.deepEqual([entry.title,entry.room,entry.location,entry.timeZone,entry.capacity,entry.onlineCapacity,entry.description],
      [sourceClass.ClassDescription.Name,'Salle A','Harborlight Chicago','America/Chicago',1,1,sourceClass.ClassDescription.Description])
    assert.match((await h.send('/app/classes', undefined, h.owner)).text, /Staff: chairs belong in the north cupboard/)
    const publicSchedule = await h.send('/classes')
    assert.equal(publicSchedule.status, 200)
    assert.match(publicSchedule.text, /Breathe deeply/)
    assert.doesNotMatch(publicSchedule.text, /Archived Workshop|north cupboard|example\.com\/private/)
    const mineClass = mine.classes.find(item => item.id === entry.id)
    assert.equal(mineClass.description, entry.description)
    assert.ok(!('notes' in mineClass))

    const signed = mine.bookings.find(booking => booking.attendance === 'attended')
    assert.equal(signed.classId, s.classes.find(c => c.start === '2026-11-09T13:00:00.000Z').id)
    assert.equal(signed.packId, pack.id)
    assert.equal(signed.checkinTimeEstimated, true)
    const roster = await h.send('/app?day=2026-11-09&class=' + signed.classId, undefined, h.owner)
    assert.match(roster.text, /Time unavailable/)
    const rosterSeat = mine.bookings.find(booking => booking.classId === entry.id)
    assert.equal(rosterSeat.status, 'booked')
    assert.equal(rosterSeat.packId, pack.id)
    assert.equal(rosterSeat.bookingChannel, 'online')

    const firstWaiter = s.people.find(person => person.email === data[1].Email.toLowerCase())
    const secondWaiter = s.people.find(person => person.email === data[2].Email)
    const waiterSession = await h.signIn(firstWaiter.email)
    const waiterPage = await h.send('/app', undefined, waiterSession)
    assert.match(waiterPage.text, /On the waitlist/)
    await h.cmd('booking.cancel', {id:rosterSeat.id}, session)
    const promoted = await h.state()
    assert.equal(promoted.bookings.find(b => b.classId === entry.id && b.personId === firstWaiter.id).status, 'booked')
    assert.equal(promoted.bookings.find(b => b.classId === entry.id && b.personId === secondWaiter.id).status, 'waitlisted')
    assert.equal(promoted.packs.find(p => p.id === pack.id).remaining, pack.remaining + 1)
    assert.equal(promoted.packs.find(p => p.personId === firstWaiter.id).remaining, s.packs.find(p => p.personId === firstWaiter.id).remaining - 1)
  }, {mfa:false})))
