import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { harness, run } from './harness.mjs'
import { privacyDecision, privacyJourney, verifiedPrivacyRequest } from './privacy-journey.mjs'
import { vagaroImport } from './vagaro-import.mjs'

// Future ISO week keeps the actual time-bound booking rules meaningful.
export function week() {
  const day = new Date(Date.now() + 14 * 86400_000)
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7)
  return day.toISOString().slice(0, 10)
}
const expiry = () => new Date(Date.now() + 90 * 86400_000).toISOString()
async function pack(h, personId, credits = 5, amountCents = 12000) {
  const draft = await h.cmd('pack.prepare', { personId, credits, amountCents, expiresAt: expiry() })
  return h.cmd('pack.approve', { id: draft.id })
}
async function timetable(h, instructorId, capacity = 1) {
  const monday = week(), draft = await h.cmd('classes.prepare', { week: monday, classes: [{ title: 'Morning Pilates', start: monday + 'T22:00:00Z', end: monday + 'T23:00:00Z', capacity, instructorId }] })
  await h.cmd('classes.publish', { id: draft.id })
  return (await h.state()).classes[0]
}

test('native invitations, role isolation, CSRF, input validation and immediate revocation', () => run(async h => {
  const alex = await h.person('Alex'), sam = await h.person('Sam')
  await h.state('', 401)
  assert.equal((await h.send('/app/mail', undefined, alex.cookie)).status, 404)
  const setup = await h.mf.dispatchFetch(h.origin + '/setup', {method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes',redirect:'manual'})
  assert.equal(setup.status,303)
  assert.equal((await h.send('/app/mail', undefined, h.owner)).status, 404)
  assert.deepEqual((await h.state(alex.cookie)).people.map(p => p.id), [alex.id])
  await h.cmd('person.save', { name: 'No' }, alex.cookie, 403)
  await h.cmd('pack.approve', { id: 'none' }, alex.cookie, 403)
  const cross = await h.send('/api/strap/command', { name: 'person.erase', input: { id: alex.id } }, h.owner, { origin: 'https://evil.example' })
  assert.equal(cross.status, 403)
  await h.cmd('person.save', { id: alex.id, name: 'Alex', email: alex.email, role: 'member', active: false })
  await h.state(alex.cookie, 403)
  const ended = await h.send('/app', undefined, alex.cookie, { accept: 'text/html' })
  assert.equal(ended.status, 403)
  assert.match(ended.text, /action="\/app\/action\?name=session\.signout"/)
  const signout = await h.mf.dispatchFetch(h.origin + '/app/action?name=session.signout', { method: 'POST', redirect: 'manual', headers: { origin: h.origin, cookie: alex.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: '' })
  assert.equal(signout.status, 303)
  assert.equal(signout.headers.get('location'), '/signin')
  assert.equal((await h.send('/auth/session', undefined, alex.cookie)).status, 401)

  await h.cmd('person.erase', { id: sam.id }, h.owner, 409)
  const malformed = await h.mf.dispatchFetch(h.origin + '/api/strap/command', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/json' }, body: '{' })
  assert.equal(malformed.status, 400)

  // Request-supplied names must select registered commands only, including for signed-in members.
  const unknown = await h.send('/api/strap/command', { name: 'not-a-command', input: {} }, sam.cookie)
  assert.equal(unknown.status, 404)
  assert.equal(JSON.stringify(unknown.value) === JSON.stringify({ error: 'unknown_command' }), true, 'unknown command has only its public error')
  const inherited = await Promise.all(['constructor', '__proto__', 'hasOwnProperty'].map(async name => {
    const response = await h.send('/api/strap/command', { name, input: {} }, sam.cookie)
    assert.equal(['SESSION_SECRET', 'SETUP_TOKEN', 'MFA_KEY', 'OWNER_EMAIL', 'AUTH_ORIGIN'].some(key => response.text.includes(h.auth[key])), false, 'command response excludes binding values')
    return { name, response }
  }))
  const waiver = await h.cmd('waiver.publish', { text: 'Studio safety briefing.' })
  const acknowledged = await h.send('/api/strap/command', { name: 'waiver.acknowledge', input: { id: waiver.id } }, sam.cookie)
  assert.equal(acknowledged.status, 200, 'registered member command still works')
  assert.deepEqual(inherited.map(({ name, response }) => [name, response.status]), inherited.map(({ name }) => [name, unknown.status]))
  assert.equal(inherited.every(({ response }) => response.text === unknown.text), true, 'inherited names have the same public error without response bodies in failures')
}))

test('published week, atomic credit booking, FIFO waitlist promotion and attendance', () => run(async h => {
  const alex = await h.person('Alex'), sam = await h.person('Sam'), coach = await h.person('Priya', 'instructor'), other = await h.person('Taylor', 'instructor')
  await pack(h, alex.id, 1); await pack(h, sam.id)
  const session = await timetable(h, coach.id)
  const book = () => h.send('/api/strap/command', { name: 'booking.book', input: { classId: session.id } }, alex.cookie)
  const attempts = await Promise.all([book(), book()])
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409])
  const booked = attempts.find(response => response.status === 200).value
  let s = await h.state()
  assert.deepEqual(s.bookings.filter(b => b.classId === session.id && b.status === 'booked').map(b => b.id), [booked.id])
  assert.equal(s.packs.find(p => p.personId === alex.id).remaining, 0)
  const joined = await h.mf.dispatchFetch(h.origin + '/app/action?name=booking.book&returnTo=%2Fapp', {method:'POST',headers:{origin:h.origin,cookie:sam.cookie,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({classId:session.id}),redirect:'manual'})
  assert.equal(joined.status,303)
  const waiting = (await h.state(sam.cookie)).bookings.find(b => b.classId === session.id)
  const target = new URL(joined.headers.get('location'),h.origin)
  assert.equal(target.searchParams.get('bookingResult'),waiting.id)
  const resultPage = await h.send(target.pathname+target.search,undefined,sam.cookie)
  assert.match(resultPage.text, /data-app-notice[^>]*role="status"/)
  assert.ok(resultPage.text.includes(waiting.id))
  const otherPage = await h.send(target.pathname+target.search,undefined,alex.cookie)
  assert.doesNotMatch(otherPage.text, /data-app-notice[^>]*role="status"/)
  assert.equal((await h.state()).bookings.filter(b => b.id === waiting.id).length,1)
  s = await h.state()
  assert.equal(s.bookings.find(b => b.id === waiting.id).status, 'waitlisted')
  assert.equal(s.packs.find(p => p.personId === alex.id).remaining, 0)
  assert.equal(s.packs.find(p => p.personId === sam.id).remaining, 5)
  await h.cmd('booking.cancel', { id: booked.id }, sam.cookie, 403)
  await h.cmd('booking.cancel', { id: booked.id }, alex.cookie)
  s = await h.state()
  assert.equal(s.bookings.find(b => b.id === waiting.id).status, 'booked')
  assert.equal(s.packs.find(p => p.personId === alex.id).remaining, 1)
  assert.equal(s.packs.find(p => p.personId === sam.id).remaining, 4)
  await h.cmd('attendance.checkin', { id: waiting.id }, other.cookie, 403)
  await h.cmd('attendance.checkin', { id: waiting.id }, sam.cookie, 403)
  await h.cmd('attendance.checkin', { id: waiting.id }, coach.cookie)
  const before = (await h.state()).packs.find(p => p.personId === sam.id).remaining
  await h.cmd('attendance.checkin', { id: waiting.id }, coach.cookie, 409)
  assert.equal((await h.state()).packs.find(p => p.personId === sam.id).remaining, before)
}))

test('approved pack charges and once-only external payment references keep balances', () => run(async h => {
  const alex = await h.person('Alex')
  const draft = await h.cmd('pack.prepare', { personId: alex.id, credits: 10, amountCents: 20000, expiresAt: expiry() })
  assert.equal((await h.state()).packs.length, 0)
  await h.cmd('pack.approve', { id: draft.id })
  await h.cmd('pack.approve', { id: draft.id }, h.owner, 409)
  await h.cmd('payment.record', { personId: alex.id, amountCents: 7500, reference: 'Processor-1001' })
  await h.cmd('payment.record', { personId: alex.id, amountCents: 7500, reference: 'Processor-1001' }, h.owner, 409)
  await h.cmd('payment.record', { personId: alex.id, amountCents: -1, reference: 'bad' }, h.owner, 400)
  const s = await h.state()
  assert.equal(s.payments.length, 1)
  assert.equal(s.balances.find(p => p.personId === alex.id).balanceCents, 12500)
  assert.ok(s.approvals.some(a => a.draftId === draft.id))
  await h.confirmSetup(h.owner);
  await h.cmd('studio.save',{location:'Catalog studio',timeZone:'America/New_York'});
  const {catalogTerms}=await import('./catalog-cases.mjs');
  const version=await h.cmd('catalog.publish',{...catalogTerms,revision:0});
  const coach=await h.person('CatalogCoach','instructor'),desk=await h.person('CatalogDesk');
  await h.cmd('staff.access.grant',{personId:desk.id,role:'front-desk',enabled:true,rights:{'membership-sale':{enabled:true,scopes:[{memberIds:[alex.id],locationIds:['studio'],doors:['all']}]}}});
  await h.enroll(desk.cookie);
  const key=await h.cmd('agent.create',{label:'Catalog preparation'}),headers={authorization:`Bearer ${key.token}`};
  const agent=(name,input)=>h.send('/api/strap/agent/command',{name,input},'',headers);
  const prepared=await agent('pack.prepare',{personId:alex.id,catalogVersionId:version.id});
  assert.equal(prepared.status,200);
  const before=(await h.state()).version;
  for (const cookie of [alex.cookie,coach.cookie,desk.cookie]) {
    await h.cmd('catalog.publish',{...catalogTerms,revision:1},cookie,403);
    await h.cmd('catalog.retire',{id:version.productId,revision:1},cookie,403);
    await h.cmd('pack.prepare',{personId:alex.id,catalogVersionId:version.id},cookie,403);
    await h.cmd('pack.approve',{id:prepared.value.id},cookie,403);
  }
  for (const [name,input] of [['catalog.publish',{...catalogTerms,revision:1}],['catalog.retire',{id:version.productId,revision:1}],['pack.approve',{id:prepared.value.id}]]) assert.equal((await agent(name,input)).status,403);
  await h.cmd('pack.prepare',{personId:alex.id,catalogVersionId:version.id,amountCents:1},h.owner,400);
  assert.equal((await h.state()).version,before,'denied writes and attempted catalog price override have no effect');
  await h.cmd('agent.revoke',{id:key.id});
  const revokedVersion=(await h.state()).version;
  assert.equal((await agent('pack.prepare',{personId:alex.id,catalogVersionId:version.id})).status,401);
  assert.equal((await h.state()).version,revokedVersion);
  await h.cmd('pack.approve',{id:prepared.value.id});
  const child=await h.person('CatalogChild'),home=await h.cmd('household.save',{name:'Catalog household'});
  const personal=await h.cmd('pack.prepare',{personId:child.id,catalogVersionId:version.id});
  await h.cmd('household.participant.add',{id:home.id,personId:child.id});
  const householdVersion=(await h.state()).version;
  await h.cmd('pack.approve',{id:personal.id},h.owner,409);
  await h.cmd('pack.prepare',{personId:child.id,catalogVersionId:version.id},h.owner,409);
  assert.equal((await h.state()).version,householdVersion,'a changed household cannot redirect a personal sale');
}))

test('waiver acknowledgements bind exact immutable versions before booking', () => run(async h => {
  const alex = await h.person('Alex'), coach = await h.person('Priya', 'instructor')
  await pack(h, alex.id)
  const session = await timetable(h, coach.id)
  const old = await h.cmd('waiver.publish', { text: 'Studio safety briefing version one.' })
  await h.cmd('booking.book', { classId: session.id }, alex.cookie, 409)
  await h.cmd('waiver.acknowledge', { id: old.id }, alex.cookie)
  const current = await h.cmd('waiver.publish', { text: 'Studio safety briefing version two.' })
  await h.cmd('waiver.acknowledge', { id: old.id }, alex.cookie, 409)
  await h.cmd('booking.book', { classId: session.id }, alex.cookie, 409)
  await h.cmd('waiver.acknowledge', { id: current.id }, alex.cookie)
  await h.cmd('booking.book', { classId: session.id }, alex.cookie)
}))

test('agent prepares exact work, native owner approves, agent cannot approve or use human door', () => run(async h => {
  const alex = await h.person('Alex'), key = await h.cmd('agent.create', { label: 'Studio assistant' }), headers = { authorization: `Bearer ${key.token}` }
  const agent = (name, input) => h.send('/api/strap/agent/command', { name, input }, '', headers)
  const draft = await agent('pack.prepare', { personId: alex.id, credits: 5, amountCents: 10000, expiresAt: expiry() })
  assert.equal(draft.status, 200)
  assert.equal((await agent('pack.approve', { id: draft.value.id })).status, 403)
  assert.equal((await h.send('/api/strap/command', { name: 'pack.approve', input: { id: draft.value.id } }, '', headers)).status, 401)
  await h.cmd('pack.approve', { id: draft.value.id })
  const reminder = await agent('reminder.prepare', { personId: alex.id })
  assert.equal(reminder.status, 200)
  const approved = await h.cmd('reminder.approve', { id: reminder.value.id })
  assert.ok(JSON.stringify(approved).includes('100'))
  const download = await h.send('/api/strap/reminders/'+reminder.value.id+'.txt',undefined,h.owner)
  assert.equal(download.status,200); assert.equal(download.text,approved.text)
  assert.equal((await h.send('/api/strap/reminders/'+reminder.value.id+'.txt',undefined,alex.cookie)).status,403)
  await h.cmd('agent.revoke', { id: key.id })
  assert.equal((await agent('reminder.prepare', { personId: alex.id })).status, 401)
}))

test('owner discards a stale balance reminder and approves its current replacement', () => run(async h => {
  const member = await h.person('JordanWhitfield')
  await h.confirmSetup(h.owner)
  await pack(h, member.id, 10, 10500)
  const stale = await h.cmd('reminder.prepare', { personId: member.id })
  await h.cmd('payment.record', { personId: member.id, amountCents: 5000, reference: 'SQ-4471-2318' })
  await h.cmd('reminder.approve', { id: stale.id }, h.owner, 409)
  await h.cmd('reminder.discard', { id: stale.id }, member.cookie, 403)
  const key = await h.cmd('agent.create', { label: 'Reminder preparation' })
  assert.equal((await h.send('/api/strap/agent/command', { name: 'reminder.discard', input: { id: stale.id } }, '', { authorization: `Bearer ${key.token}` })).status, 403)
  const discarded = await h.mf.dispatchFetch(h.origin + '/app/action?name=reminder.discard&returnTo=%2Fapp%2Fpacks', {
    method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: stale.id }), redirect: 'manual',
  })
  assert.equal(discarded.status, 303)
  const saved = (await h.state()).drafts.find(d => d.id === stale.id)
  assert.equal(saved.status, 'discarded')
  assert.equal(saved.body, stale.body)
  assert.ok(saved.discardedBy && saved.discardedAt)
  const packsPage = await h.send('/app/packs', undefined, h.owner)
  const todayPage = await h.send('/app', undefined, h.owner)
  assert.ok(!packsPage.text.includes(`id="draft-${stale.id}"`))
  assert.ok(!todayPage.text.includes(`#draft-${stale.id}`))
  await h.cmd('reminder.discard', { id: stale.id }, h.owner, 409)
  const replacement = await h.cmd('reminder.prepare', { personId: member.id })
  assert.equal(replacement.balanceCents, 5500)
  await h.cmd('reminder.approve', { id: replacement.id })
  await h.cmd('reminder.discard', { id: replacement.id }, h.owner, 409)
  assert.equal((await h.state()).balances.find(b => b.personId === member.id).balanceCents, 5500)
}))

test('Mindbody documented-shape CSV previews, journals originals, applies exact review and preserves edits on undo', () => run(async h => {
  const csv = await readFile('tests/fixtures/members.csv', 'utf8')
  const preview = await h.cmd('import.preview', { csv })
  assert.equal((await h.state()).people.length, 0)
  await h.cmd('import.apply', { csv: csv.replace('Alex', 'Alec'), fingerprint: preview.fingerprint }, h.owner, 409)
  const applied = await h.cmd('import.apply', { csv, fingerprint: preview.fingerprint })
  let job = applied.job
  while (job.state === 'applying') job = (await h.cmd('import.resume', { jobId: job.id })).job
  assert.equal(job.state, 'completed')
  const people = (await h.state()).people
  assert.ok(people.length > 1); assert.ok(people.every(p => !p.active))
  const journal = await h.cmd('import.journal', { jobId: job.id }); assert.ok(journal.originals.length)
  await h.confirmSetup(h.owner)
  const viewJournal = async cookie => h.mf.dispatchFetch(h.origin + '/app/action?name=import.journal&returnTo=%2Fapp%2Fimport', {
    method: 'POST', headers: { origin: h.origin, cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ jobId: job.id }), redirect: 'manual',
  })
  const source = await (await viewJournal(h.owner)).text()
  const original = source.match(/<textarea[^>]*name="originalCsv0"[^>]*>([\s\S]*?)<\/textarea>/)
  assert.ok(original)
  assert.equal(original[1].replace(/&quot;/g, '"'), csv)
  assert.match(original[0], /readonly/)
  const reader = await h.person('JournalReader')
  assert.equal((await viewJournal(reader.cookie)).status, 403)
  await h.cmd('person.save', { id: people[0].id, name: 'Edited by owner', email: people[0].email, role: 'member', active: false })
  await h.cmd('import.undo', { jobId: job.id })
  const after = (await h.state()).people
  const importedAfter = after.filter(p => p.id !== reader.id)
  assert.equal(importedAfter.length, 1); assert.equal(importedAfter[0].name, 'Edited by owner')
  const reversed = await h.cmd('import.journal', { jobId: job.id })
  assert.equal(reversed.undo.dispositions.filter(d => d.disposition === 'retained').length, 1)
  assert.equal(reversed.undo.dispositions.filter(d => d.disposition === 'reversed').length, people.length - 1)
  const report = await (await viewJournal(h.owner)).text()
  assert.ok(report.includes('Edited by owner') || report.includes(people[0].id))
  assert.ok(report.includes('originalCsv0'))
}))

test('Vagaro Customer List imports reviewed member rows once in the owner’s studio', () => run(vagaroImport))

test('MOVE-001: owners can upload the Mindbody Sales List, review skipped rows, and apply it once within their studio', () => run(async h => {
  const fixture = await readFile('tests/fixtures/mindbody-sales-list.xls')
  const report = fixture.toString('base64')
  await h.confirmSetup(h.owner)
  const action = async (name, body, cookie = h.owner, origin = h.origin) => {
    const request = new Request(`${h.origin}/app/action?name=${name}&returnTo=%2Fapp%2Fimport`, {
      method: 'POST', headers: { origin, cookie }, body, redirect: 'manual',
    })
    return h.mf.dispatchFetch(request.url, { method: request.method, headers: request.headers,
      body: await request.arrayBuffer(), redirect: request.redirect })
  }
  const upload = new FormData()
  upload.set('report', new Blob([fixture], { type: 'application/vnd.ms-excel' }), 'MailingLists.xls')
  const page = await h.send('/app/import', undefined, h.owner)
  assert.match(page.text, /enctype="multipart\/form-data"/)
  const denied = await action('import.preview', upload, h.owner, 'https://other.example.test')
  assert.equal(denied.status, 403)
  const previewPage = await action('import.preview', upload)
  assert.equal(previewPage.status, 200)
  const review = await previewPage.text()
  assert.match(review.match(/<section[^>]* id="review"[\s\S]*?<\/section>/)?.[0] ?? review.match(/<div class="notice error"[^>]*>[^<]*/)?.[0] ?? '', /12 member rows from Mindbody Mailing Lists/)
  assert.match(review, /William &quot;Will&quot; Cheng, Jr\./)
  assert.match(review, /Skipped a client without an email address/)
  assert.match(review, /Skipped a repeat of the same client/)
  assert.match(review, /Kept in the original file only: Mobile Phone, Creation Date, Last Contact Date/)
  assert.equal((await h.state()).people.length, 0)
  const preview = await h.cmd('import.preview', { report })
  assert.deepEqual(preview.diagnostics.map(d => d.code), [
    'duplicate_client', 'invalid_client_row', 'ambiguous_client', 'ambiguous_client',
    'ambiguous_client', 'ambiguous_client', 'unused_report_columns',
  ])
  assert.equal(preview.diagnostics[1].location.row, 16)
  assert.equal(review.match(/name="report" value="([^"]+)"/)?.[1], report)
  assert.equal(review.match(/name="fingerprint" value="([^"]+)"/)?.[1], preview.fingerprint)
  await h.cmd('import.preview', { report: Buffer.from('<table><tr><td>Other report</td></tr></table>').toString('base64') }, h.owner, 422)
  const changed = Buffer.from(fixture.toString().replace('9/3/2024', '9/4/2024')).toString('base64')
  await h.cmd('import.apply', { report: changed, fingerprint: preview.fingerprint }, h.owner, 409)
  assert.equal((await h.state()).people.length, 0)
  assert.equal((await action('import.apply', new URLSearchParams({ report, fingerprint: preview.fingerprint }))).status, 303)
  const first = (await h.state()).importJobs[0]
  assert.equal(first.checkpoint, 10)
  const resumed = await h.cmd('import.resume', { jobId: first.id })
  assert.equal(resumed.job.state, 'completed')

  const state = await h.state()
  assert.deepEqual(state.people.map(p => [p.id, p.name, p.email]).sort(), [
    ['00042', 'María Ríos', 'maria.rios@example.test'],
    ['00043', 'William "Will" Cheng, Jr.', 'will.cheng@example.test'],
    ['00044', 'Siobhán O’Connor', 'siobhan.oconnor@example.test'],
    ['00045', 'An Nguyễn', 'an.nguyen@example.test'],
    ['00046', '澪 古川', 'mio.furukawa@example.test'],
    ['00047', 'Amara', 'amara@example.test'],
    ['00048', 'Noa Ben-David', 'noa.bendavid@example.test'],
    ['00049', 'Renée Vos', 'renee.vos@example.test'],
    ['00050', 'Sam James', 'sam.james@example.test'],
    ['00051', 'Jules Mercado', 'jules.mercado@example.test'],
    ['00052', 'Leila Hassan', 'leila.hassan@example.test'],
    ['00053', 'Casey Fox', 'casey.fox@example.test'],
  ])
  assert.ok(state.people.every(p => p.role === 'member' && !p.active))
  assert.equal(state.packs.length + state.charges.length + state.payments.length, 0)
  const replay = await h.cmd('import.apply', { report, fingerprint: preview.fingerprint })
  assert.equal(replay.job.id, first.id)
  assert.equal((await h.state()).version, state.version)
  const replayPage = await action('import.preview', upload)
  assert.match(await replayPage.text(), /already an import for this exact file/)
  const journal = await h.cmd('import.journal', { jobId: first.id })
  assert.equal(journal.originals[0].original.base64, report)
  const journalPage = await action('import.journal', new URLSearchParams({ jobId: first.id }))
  assert.match(await journalPage.text(), /download="mindbody-sales-list.xls"/)
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS count FROM oa_operators').first()).count, 1)

  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 850 }, acceptDownloads: true })
    const split = h.owner.indexOf('=')
    await context.addCookies([{ name: h.owner.slice(0, split), value: h.owner.slice(split + 1), url: h.origin }])
    const page = await context.newPage()
    await page.goto(h.origin + '/app/import')
    await page.getByLabel('Mindbody Sales List (.xls)').setInputFiles('tests/fixtures/mindbody-sales-list.xls')
    await page.getByRole('button', { name: 'Preview export' }).click()
    await page.locator('#review').getByRole('button', { name: 'View journal' }).click()
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('link', { name: 'Download original Mindbody export' }).click(),
    ])
    assert.equal(download.suggestedFilename(), 'mindbody-sales-list.xls')
    assert.deepEqual(await readFile(await download.path()), fixture)
  } finally { await browser.close() }

  const other = await harness({ auth: { OWNER_EMAIL: 'owner@other-studio.example' } })
  try {
    assert.equal((await other.state()).people.length, 0)
    await other.cmd('import.journal', { jobId: first.id }, other.owner, 404)
    await other.cmd('import.resume', { jobId: first.id }, other.owner, 404)
    await other.cmd('import.apply', { report, fingerprint: preview.fingerprint }, other.owner, 409)
    const otherPreview = await other.cmd('import.preview', { report })
    let otherJob = (await other.cmd('import.apply', { report, fingerprint: otherPreview.fingerprint })).job
    while (otherJob.state === 'applying') otherJob = (await other.cmd('import.resume', { jobId: otherJob.id })).job
    assert.equal(otherJob.state, 'completed')
    const otherMember = (await other.state()).people.find(p => p.id === '00042')
    await other.cmd('person.save', { id: otherMember.id, name: 'Other studio member', email: otherMember.email, role: 'member' })
    assert.equal((await other.state()).people.find(p => p.id === '00042').name, 'Other studio member')
    assert.equal((await h.state()).people.find(p => p.id === '00042').name, 'María Ríos')
  } finally { await other.close() }
  const edit = state.people.find(p => p.id === '00042')
  await h.cmd('person.save', { id: edit.id, name: 'Edited after import', email: edit.email, role: 'member', active: false })
  let { job } = await h.cmd('import.undo', { jobId: first.id })
  while (job.state === 'undoing') ({ job } = await h.cmd('import.resume', { jobId: first.id }))
  assert.equal(job.state, 'undone')
  assert.deepEqual((await h.state()).people.map(p => p.name), ['Edited after import'])
}))

test('MOVE-001: Sales List previews account for rejected rows and erasure withdraws originals that include skipped clients', () => run(async h => {
  const makeReport = rows => `<table><tr><th>Client ID</th><th>First Name</th><th>Last Name</th><th>Email Address</th><th>Mobile Phone</th></tr>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`
  const skipped = ['404', 'Renée', '', 'rene.person@example.test', '6155550101']
  const empty = makeReport([['501', 'Missing', '', '', ''], ['502', 'Invalid', '', 'invalid', '']])
  const rejected = Buffer.from(empty).toString('base64')
  const review = await h.cmd('import.preview', { report: rejected })
  assert.equal(review.members.length, 0)
  assert.deepEqual(review.diagnostics.map(d => d.code), ['invalid_client_row', 'invalid_client_row', 'unused_report_columns'])
  await h.cmd('import.apply', { report: rejected, fingerprint: review.fingerprint }, h.owner, 422)

  const visible = ['403', 'Inès', '', 'household@example.test', '']
  const source = makeReport([visible, skipped, ['405', 'Rory', '', skipped[3], '']])
  const report = Buffer.from(source, 'latin1').toString('base64')
  const preview = await h.cmd('import.preview', { report })
  assert.deepEqual(preview.members.map(p => p.name), ['Inès'])
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source, 'utf16le')]).toString('base64')
  const utf16Preview = await h.cmd('import.preview', { report: utf16 })
  assert.deepEqual(utf16Preview.members, preview.members)
  assert.notEqual(utf16Preview.fingerprint, preview.fingerprint)
  const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(source, 'utf16le').swap16()]).toString('base64')
  assert.deepEqual((await h.cmd('import.preview', { report: utf16be })).members, preview.members)

  const person = await h.cmd('person.save', { name: 'Renée', email: skipped[3], role: 'member', active: false })
  const { job } = await h.cmd('import.apply', { report, fingerprint: preview.fingerprint })
  assert.equal(job.state, 'completed')
  assert.equal((await h.cmd('import.journal', { jobId: job.id })).originals[0].original.base64, report)
  const unrelated = await h.cmd('person.save', { name: 'Unrelated', email: 'unrelated@example.test', role: 'member', active: false })
  await h.cmd('person.erase', { id: unrelated.id })
  await h.cmd('person.erase', { id: person.id }, h.owner, 409)
  const request = await verifiedPrivacyRequest(h, person, 'erasure', '-sales-list')
  const decision = await h.cmd('privacy.erase.prepare', { id: request.id, ...privacyDecision })
  await h.cmd('privacy.erase.confirm', { id: decision.id, confirm: true })
  const journal = await h.cmd('import.journal', { jobId: job.id })
  assert.equal(journal.originals[0].original.reason, 'unavailable-after-erasure')
  assert.ok((await h.state()).people.some(p => p.id === '403'))
  assert.equal((await h.cmd('import.preview', { report })).blockedOriginal, true)
  await h.cmd('import.apply', { report, fingerprint: preview.fingerprint }, h.owner, 409)
}))

test('unused identity erasure clears PII and blocks recreation or CSV reimport', () => run(async h => {
  const p = { name: 'Never joined', email: 'unused@studio.example', role: 'member', active: false }
  const person = await h.cmd('person.save', p)
  await h.cmd('person.erase', { id: person.id })
  assert.ok(!JSON.stringify(await h.state()).includes(p.email))
  await h.cmd('person.save', p, h.owner, 409)
  const csv = 'MemberId,FirstName,LastName,Email\nunused,Never,Joined,unused@studio.example\n'
  const preview = await h.cmd('import.preview', { csv })
  await h.cmd('import.apply', { csv, fingerprint: preview.fingerprint }, h.owner, 409)
  await privacyJourney(h)
  await (await import('./privacy-clock.mjs')).privacyClock()
  await (await import('./privacy-provider.mjs')).privacyProvider()
}))

test('browser forms take dollars, calendar dates and wall times on the studio clock', () => run(async h => {
  const form = async (name, fields, back = '/app') => {
    const r = await h.mf.dispatchFetch(`${h.origin}/app/action?name=${name}&returnTo=${encodeURIComponent(back)}`, { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(), redirect: 'manual' })
    return { status: r.status, text: await r.text() }
  }
  await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
  const chicago = (iso, options) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', ...options }).format(new Date(iso))
  const coach = await h.cmd('person.save', { name: 'Dana Reyes', email: 'dana@studio.example', role: 'instructor', active: true })
  const alex = await h.cmd('person.save', { name: 'Alex Rivera', email: 'alex@studio.example', role: 'member', active: true })
  assert.match((await form('classes.prepare', { week: week(), rows: '1', c0_title: 'Reformer Flow', c0_day: '1', c0_time: '06:00', c0_minutes: '50', c0_capacity: '12', c0_instructorId: coach.id })).text, /time zone/)
  assert.equal((await form('studio.save', { location: 'East Nashville', timeZone: 'America/Chicago' })).status, 303)
  assert.equal((await form('classes.prepare', { week: week(), rows: '2', c0_title: 'Reformer Flow', c0_room: 'Reformer room', c0_day: '1', c0_time: '06:00', c0_minutes: '50', c0_capacity: '12', c0_instructorId: coach.id, c1_title: '' }, '/app/classes')).status, 303)
  const draft = (await h.state()).drafts.find(d => d.type === 'classes')
  assert.equal(draft.classes.length, 1)
  const [entry] = draft.classes
  assert.equal(chicago(entry.start, { weekday: 'short', hour: 'numeric', minute: '2-digit' }), 'Tue 6:00 AM')
  assert.equal(Date.parse(entry.end) - Date.parse(entry.start), 50 * 60_000)
  assert.equal((await form('classes.publish', { id: draft.id }, '/app/classes')).status, 303)
  const day = new Date(Date.parse(week() + 'T12:00:00Z') + 86400_000).toISOString().slice(0, 10)
  const today = await h.send(`/app?day=${day}`, undefined, h.owner)
  assert.match(today.text, /6:00 am/); assert.match(today.text, /Reformer Flow/); assert.doesNotMatch(today.text, /UTC/)
  const expires = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10)
  assert.equal((await form('pack.prepare', { personId: alex.id, credits: '10', amount: '$189.00', expiresOn: expires }, '/app/packs')).status, 303)
  const pack = (await h.state()).drafts.find(d => d.type === 'pack')
  assert.equal(pack.amountCents, 18900)
  const boundary = new Date(Date.parse(expires + 'T12:00:00Z') + 86400_000).toISOString().slice(0, 10)
  assert.equal(chicago(pack.expiresAt, { year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }), `${boundary.slice(5, 7)}/${boundary.slice(8, 10)}/${boundary.slice(0, 4)}, 00:00`)
  assert.match((await form('payment.record', { personId: alex.id, amount: '1,2x', reference: 'SQ-1' }, '/app/packs')).text, /in dollars/)
  assert.equal((await form('payment.record', { personId: alex.id, amount: '75', reference: 'SQ-1' }, '/app/packs')).status, 303)
  assert.equal((await h.state()).payments[0].amountCents, 7500)
}))

test('SCHED-003: instructor, room and named equipment conflicts include buffers, normalized identity, exact boundaries and readable occupied intervals', () => run(async h => {
  const coach = await h.cmd('person.save', { name: 'Priya', email: 'priya@studio.example', role: 'instructor', active: true })
  const other = await h.cmd('person.save', { name: 'Taylor', email: 'taylor@studio.example', role: 'instructor', active: true })
  const monday = week(), at = (hour, minute = 0) => `${monday}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`
  const entry = (title, start, end, extra = {}) => ({ title, start, end, capacity: 10, instructorId: other.id, ...extra })
  const prepare = classes => h.cmd('classes.prepare', { week: monday, classes })
  const first = await prepare([entry('Published reformer class', at(10), at(11), { instructorId: coach.id, room: ' Main   Studio ', equipment: [' Reformer   2 ', 'Shared   Tower', 'shared tower'], bufferBeforeMinutes: 10, bufferAfterMinutes: 15 })])
  await h.cmd('classes.publish', { id: first.id })
  const published = (await h.state()).classes[0]
  assert.equal(published.room, 'Main Studio')
  assert.equal(published.equipment.length, 2)
  for (const [label, resource] of [
    ['instructor', { instructorId: coach.id }], ['room', { room: 'mAIN\t studio' }],
    ['reformer', { equipment: ['reformer 2'] }], ['shared equipment', { equipment: ['SHARED tower'] }],
  ]) {
    // Both sides are buffered for every allocation, including a candidate's prep/cleanup.
    for (const [start, end, buffer] of [
      [at(10, 15), at(10, 45), {}], [at(11, 14), at(12), {}], [at(9), at(9, 51), {}],
      [at(11, 20), at(12), { bufferBeforeMinutes: 6 }], [at(9), at(9, 45), { bufferAfterMinutes: 6 }],
    ]) {
      const before = await h.state()
      const refused = await h.cmd('classes.prepare', { week: monday, classes: [entry(`Conflicting ${label}`, start, end, { ...resource, ...buffer }), entry('Must not partially save', at(18), at(19))] }, h.owner, 409)
      assert.match(refused.error, /Published reformer class/)
      assert.ok(refused.error.includes(published.title)); assert.ok(!refused.error.includes(published.id))
      const bufferedStart = new Date(Date.parse(published.start)-published.bufferBeforeMinutes*60_000), bufferedEnd = new Date(Date.parse(published.end)+published.bufferAfterMinutes*60_000)
      const clock = value => new Intl.DateTimeFormat('en-US',{timeZone:'UTC',hour:'numeric',minute:'2-digit'}).format(value).toLowerCase()
      assert.match(refused.error,new RegExp(clock(bufferedStart).replace(/ [ap]m$/,'')+'.*'+clock(bufferedEnd)))
      assert.ok(!refused.error.includes(bufferedStart.toISOString()) && !refused.error.includes(bufferedEnd.toISOString()))
      const after = await h.state()
      assert.equal(after.version, before.version)
      assert.equal(after.drafts.length, before.drafts.length)
    }
    // Exact contact at either buffered boundary is available, also with ISO offsets.
    const boundary = await prepare([entry(`Boundary ${label}`, at(8), at(9, 45), { ...resource, bufferAfterMinutes: 5 }), entry(`After ${label}`, `${monday}T12:20:00+01:00`, at(13), { ...resource, bufferBeforeMinutes: 5 })])
    assert.equal(boundary.classes.length, 2)
  }
  // Conflicts within one proposed week are refused before any draft exists.
  for (const resource of [{ instructorId: coach.id }, { room: 'Side Room' }, { equipment: ['Reformer 7'] }]) {
    const left = entry('First proposed class', at(15), at(16), { ...resource, instructorId: coach.id })
    const right = entry('Second proposed class', at(15, 30), at(16, 30), resource)
    const before = (await h.state()).drafts.length
    const refused = await h.cmd('classes.prepare', { week: monday, classes: [left, right] }, h.owner, 409)
    assert.ok(refused.error.includes(left.title) && refused.error.includes(right.title))
    assert.equal((await h.state()).drafts.length, before)
  }
  for (const invalid of [{ bufferBeforeMinutes: -1 }, { bufferAfterMinutes: 1.5 }, { equipment: 'Reformer 2' }, { room: 42 }]) {
    await h.cmd('classes.prepare', { week: monday, classes: [entry('Invalid allocation', at(20), at(21), invalid)] }, h.owner, 400)
  }
}))

test('SCHED-003: owner availability forms block stale drafts, protect published allocations and keep private reasons from members and instructors', () => run(async h => {
  const setup = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
  assert.equal(setup.status, 303)
  const coach = await h.person('Priya', 'instructor'), member = await h.person('Alex')
  const monday = week()
  await h.cmd('studio.save', { location: 'Chicago', timeZone: 'America/Chicago' })
  const form = async (name, fields) => {
    const response = await h.mf.dispatchFetch(`${h.origin}/app/action?name=${name}&returnTo=%2Fapp%2Fclasses`, { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(), redirect: 'manual' })
    return { status: response.status, text: await response.text() }
  }
  // The existing class-week form sends structured resources and preparation buffers.
  assert.equal((await form('classes.prepare', { week: monday, rows: '1', c0_title: 'Future review', c0_room: 'Main Room', c0_equipment: 'Reformer 2\n Shared Tower ', c0_bufferBeforeMinutes: '10', c0_bufferAfterMinutes: '15', c0_day: '0', c0_time: '09:00', c0_minutes: '50', c0_capacity: '10', c0_instructorId: coach.id })).status, 303)
  const draft = (await h.state()).drafts.find(d => d.type === 'classes'), session = draft.classes[0]
  assert.equal(session.title, 'Future review')
  assert.equal(session.room, 'Main Room')
  assert.deepEqual(session.equipment, ['Reformer 2', 'Shared Tower'])
  assert.equal(session.bufferBeforeMinutes, 10)
  assert.equal(session.bufferAfterMinutes, 15)
  const secret = 'Private medical time off <not public>'
  for (const [kind, resourceId] of [['instructor', coach.id], ['room', ' MAIN   room '], ['equipment', ' reformer  2 ']]) {
    const fields = { resourceKind: kind, resourceId, instructorId: coach.id, startDate: monday, startTime: '08:55', endDate: monday, endTime: '09:00', reason: secret }
    const before = await h.state()
    assert.equal((await form('scheduling.unavailable.save', fields)).status, 303)
    const unavailable = (await h.state()).unavailability.find(r => r.status === 'active')
    assert.equal(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(new Date(unavailable.start)), '8:55 AM')
    assert.equal((await h.state()).classes.length, 0)
    let page = await h.send('/app/classes', undefined, h.owner)
    assert.match(page.text, /Resolve these scheduling conflicts before publication/)
    assert.ok(page.text.includes(unavailable.id))
    assert.match(page.text, /Private medical time off &lt;not public&gt;/)
    const refused = await h.cmd('classes.publish', { id: draft.id }, h.owner, 409)
    assert.ok(refused.error.toLowerCase().includes(unavailable.resourceName.toLowerCase())); assert.ok(!refused.error.includes(unavailable.id))
    assert.equal((await h.state()).approvals.length, before.approvals.length)
    assert.equal((await h.state()).drafts.find(d => d.id === draft.id).status, 'draft')
    assert.match((await form('classes.publish', { id: draft.id })).text, /Scheduling conflict/)
    await h.cmd('classes.prepare', { week: monday, classes: [{ ...session, title: 'Also unavailable' }] }, h.owner, 409)
    for (const cookie of [member.cookie, coach.cookie]) {
      const privateState = await h.state(cookie)
      assert.deepEqual(privateState.unavailability, [])
      assert.ok(!JSON.stringify(privateState).includes(secret))
      assert.ok(!(await h.send('/app/classes', undefined, cookie)).text.includes('Private medical'))
      await h.cmd('scheduling.unavailable.save', { resourceKind: kind, resourceId, start: unavailable.start, end: unavailable.end, reason: 'Unauthorized' }, cookie, 403)
      await h.cmd('scheduling.unavailable.remove', { id: unavailable.id }, cookie, 403)
    }
    const changed = await h.cmd('scheduling.unavailable.save', { id: unavailable.id, resourceKind: kind, resourceId, start: new Date(Date.parse(session.end) + 60 * 60_000).toISOString(), end: new Date(Date.parse(session.end) + 120 * 60_000).toISOString(), reason: 'Changed unavailable time' })
    assert.equal(changed.id, unavailable.id)
    assert.doesNotMatch((await h.send('/app/classes', undefined, h.owner)).text, /Resolve these scheduling conflicts before publication/)
    await h.cmd('scheduling.unavailable.save', { id: unavailable.id, resourceKind: kind, resourceId, start: unavailable.start, end: unavailable.end, reason: secret })
    assert.match((await h.send('/app/classes', undefined, h.owner)).text, /Resolve these scheduling conflicts before publication/)
    assert.equal((await form('scheduling.unavailable.remove', { id: unavailable.id })).status, 303)
    page = await h.send('/app/classes', undefined, h.owner)
    assert.doesNotMatch(page.text, /Resolve these scheduling conflicts before publication/)
  }
  assert.equal((await form('classes.publish', { id: draft.id })).status, 303)
  const published = (await h.state()).classes[0]
  for (const [resourceKind, resourceId] of [['instructor', coach.id], ['room', 'MAIN room'], ['equipment', 'REFORMER 2']]) {
    const before = (await h.state()).unavailability.length
    const rejected = await h.cmd('scheduling.unavailable.save', { resourceKind, resourceId, start: new Date(Date.parse(session.end) + 14 * 60_000).toISOString(), end: new Date(Date.parse(session.end) + 20 * 60_000).toISOString(), reason: 'Cannot invalidate class cleanup' }, h.owner, 409)
    assert.ok(rejected.error.includes(published.title)); assert.ok(!rejected.error.includes(published.id))
    assert.equal((await h.state()).unavailability.length, before)
    // An exception touching the exact cleanup boundary does not block the class.
    await h.cmd('scheduling.unavailable.save', { resourceKind, resourceId, start: new Date(Date.parse(session.end) + 15 * 60_000).toISOString(), end: new Date(Date.parse(session.end) + 20 * 60_000).toISOString(), reason: 'After cleanup' })
  }
  const privateException = await h.cmd('scheduling.unavailable.save', { resourceKind: 'instructor', resourceId: coach.id, start: monday + 'T20:00:00Z', end: monday + 'T21:00:00Z', reason: secret })
  const key = await h.cmd('agent.create', { label: 'Preparation only' }), headers = { authorization: `Bearer ${key.token}` }
  assert.equal((await h.send('/api/strap/agent/command', { name: 'scheduling.unavailable.save', input: {} }, '', headers)).status, 403)
  const context = await h.send('/api/strap/agent/context', undefined, '', headers)
  assert.equal(context.status, 200)
  assert.deepEqual(context.value.unavailability, [])
  assert.ok(!context.text.includes(secret))
  const agentConflict = await h.send('/api/strap/agent/command', { name: 'classes.prepare', input: { week: monday, classes: [{ title: 'Unavailable agent proposal', start: monday + 'T20:10:00Z', end: monday + 'T20:30:00Z', capacity: 10, instructorId: coach.id }] } }, '', headers)
  assert.equal(agentConflict.status, 409)
  assert.ok(agentConflict.text.includes(privateException.resourceName)); assert.ok(!agentConflict.text.includes(privateException.id))
  assert.ok(!agentConflict.text.includes(secret))
}))

test('SCHED-003: concurrent publication commits one complete allocation and displays the conflicting records before retry', () => run(async h => {
  const setup = await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
  assert.equal(setup.status, 303)
  const coach = await h.cmd('person.save', { name: 'Priya', email: 'priya@studio.example', role: 'instructor', active: true })
  const other = await h.cmd('person.save', { name: 'Taylor', email: 'taylor@studio.example', role: 'instructor', active: true })
  const monday = week(), at = hour => `${monday}T${String(hour).padStart(2, '0')}:00:00Z`
  for (const [index, kind] of ['instructor', 'room', 'equipment'].entries()) {
    const hour = 1 + index * 4, shared = kind === 'instructor' ? {} : kind === 'room' ? { room: 'Shared Studio' } : { equipment: ['Reformer 3', 'Shared Chair'] }
    const make = (label, instructorId) => h.cmd('classes.prepare', { week: monday, classes: [
      { title: `${kind} ${label} allocation`, start: at(hour), end: at(hour + 1), capacity: 10, instructorId, ...shared },
      { title: `${kind} ${label} extra`, start: at(hour + 2), end: at(hour + 3), capacity: 10, instructorId, room: `${kind} ${label} exclusive` },
    ] })
    const left = await make('left', coach.id), right = await make('right', kind === 'instructor' ? coach.id : other.id)
    const before = await h.state()
    const outcomes = await Promise.all([left, right].map(d => h.send('/api/strap/command', { name: 'classes.publish', input: { id: d.id } }, h.owner)))
    assert.deepEqual(outcomes.map(r => r.status).sort(), [200, 409])
    const winner = [left, right][outcomes.findIndex(r => r.status === 200)], loser = winner.id === left.id ? right : left
    const state = await h.state()
    assert.equal(state.classes.length, before.classes.length + 2)
    assert.equal(state.approvals.length, before.approvals.length + 1)
    assert.equal(state.classes.filter(c => c.draftId === winner.id).length, 2)
    assert.equal(state.classes.filter(c => c.draftId === loser.id).length, 0)
    assert.equal(state.drafts.find(d => d.id === loser.id).status, 'draft')
    const page = await h.send('/app/classes', undefined, h.owner)
    assert.match(page.text, /Resolve these scheduling conflicts before publication/)
    assert.ok(page.text.includes(winner.classes[0].id))
    assert.ok(page.text.includes(winner.classes[0].title))
    assert.match(page.text, /Occupied interval/)
    const retry = await h.cmd('classes.publish', { id: loser.id }, h.owner, 409)
    assert.ok(retry.error.includes(winner.classes[0].title)); assert.ok(!retry.error.includes(winner.classes[0].id))
    assert.equal((await h.state()).classes.length, state.classes.length)
    assert.equal((await h.state()).approvals.length, state.approvals.length)
  }
}))


test('Private appointment offers retain overlapping alternatives and recheck live resources without reservations or money', () => run(async h => {
  await h.cmd('studio.save',{location:'Park Slope',timeZone:'America/New_York'});
  const coach = await h.person('Priya','instructor'), member = await h.person('Alex');
  const monday = week(), at = (hour,minute=0) => `${monday}T${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00Z`;
  const input = {service:'Private Mat',start:at(10),durationMinutes:60,instructorId:coach.id,room:' Main   Studio ',equipment:[' Tower ','tower'],bufferAfterMinutes:15,requestId:'synthetic-strap-appointment-1'};
  const left = await h.cmd('appointment.offer.save',input);
  const right = await h.cmd('appointment.offer.save',{...input,start:at(10,30),requestId:'synthetic-strap-appointment-2'});
  assert.deepEqual([left.end,left.room,left.equipment,left.capacity,left.locationId,left.timeZone],[at(11).replace('Z','.000Z'),'Main Studio',['tower'],1,'studio','America/New_York']);
  assert.equal((await h.cmd('appointment.offer.save',input)).id,left.id);
  await h.cmd('appointment.offer.save',{...input,durationMinutes:30},h.owner,409);
  for (const offer of [left,right]) {
    const preview = await h.cmd('appointment.offer.preview',{id:offer.id});
    assert.deepEqual([preview.available,preview.reserved,preview.paymentCollected,preview.bookingAvailable],[true,false,false,false]);
  }
  const unavailable = await h.cmd('scheduling.unavailable.save',{resourceKind:'instructor',resourceId:coach.id,start:at(11,10),end:at(12),reason:'Private absence'});
  let preview = await h.cmd('appointment.offer.preview',{id:left.id});
  assert.equal(preview.available,false,'cleanup buffer blocks the offer');
  assert.equal(preview.blockers.find(b=>b.id===unavailable.id).reason,'Private absence');
  const conflictedInput = {...input,requestId:'synthetic-strap-appointment-conflict'};
  const conflicted = await h.cmd('appointment.offer.save',conflictedInput);
  assert.equal(conflicted.availabilityAtCreation.blockers.find(b=>b.id===unavailable.id).reason,'Private absence');

  await h.cmd('scheduling.unavailable.remove',{id:unavailable.id});
  assert.equal((await h.cmd('appointment.offer.preview',{id:left.id})).available,true);
  const retained = await h.cmd('appointment.offer.preview',{id:conflicted.id});
  assert.equal(retained.available,true);
  assert.equal(retained.offer.availabilityAtCreation.blockers.find(b=>b.id===unavailable.id).reason,'Private absence','original conflict reason survives exception removal');
  assert.deepEqual(await h.cmd('appointment.offer.save',conflictedInput),conflicted,'replay preserves the original review');

  const draft = await h.cmd('classes.prepare',{week:monday,classes:[{title:'Allocated class',start:at(10,15),end:at(11,15),capacity:4,instructorId:coach.id,room:'MAIN studio'}]});
  await h.cmd('classes.publish',{id:draft.id});
  preview = await h.cmd('appointment.offer.preview',{id:right.id});
  assert.equal(preview.available,false,'a later publication invalidates prior availability');
  assert.ok(preview.blockers.some(b=>b.id===draft.classes[0].id && b.resource.kind==='room'));
  const overnight = await h.cmd('appointment.offer.save',{...input,start:at(2),requestId:'synthetic-strap-appointment-3'});
  assert.equal(overnight.localDate,new Date(Date.parse(monday+'T12:00:00Z')-86400_000).toISOString().slice(0,10),'offer date follows its location clock');
  const closure = await h.cmd('closure.prepare',{scope:'location',start:at(2),end:at(3),reason:'Private studio closure'});
  await h.cmd('closure.confirm',{id:closure.id,impact:closure.impact.key});
  assert.ok((await h.cmd('appointment.offer.preview',{id:overnight.id})).blockers.some(b=>b.kind==='location_closed' && b.id===closure.id));
  const snapshot = (await h.db.prepare('SELECT id,kind,data FROM st_records ORDER BY id').all()).results;
  for (const cookie of [member.cookie,coach.cookie,'']) {
    for (const [name,fields] of [['appointment.offer.save',input],['appointment.offer.preview',{id:left.id}]]) {
      await h.cmd(name,fields,cookie,cookie ? 403 : 401);
    }
  }
  const key = await h.cmd('agent.create',{label:'Appointment preparation denied'});
  for (const name of ['appointment.offer.save','appointment.offer.preview']) {
    assert.equal((await h.send('/api/strap/agent/command',{name,input:{id:left.id}},'',{authorization:`Bearer ${key.token}`})).status,403);
  }
  assert.deepEqual((await h.db.prepare('SELECT id,kind,data FROM st_records ORDER BY id').all()).results,snapshot,'denials never change product records');
  const state = await h.state();
  assert.equal(state.bookings.length,0);
  assert.equal(state.charges.length,0);
  assert.equal(state.payments.length,0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM st_notice_deliveries').first()).n,0);
  assert.equal((await h.db.prepare("SELECT COUNT(*) AS n FROM st_records WHERE kind='appointmentOffer'").first()).n,4);
  assert.ok(!(await h.state(member.cookie)).classes.some(c=>c.id===left.id),'private offers are not published classes');

  const p = await pack(h,member.id,10);
  const change = await h.cmd('plan.change.prepare',{packId:p.id,mode:'now',effectiveAt:new Date(Date.now()+86400_000).toISOString().replace(/\.\d{3}Z$/,'.000Z'),credits:12,amountCents:15000,requestId:'synthetic-strap-due-change'});
  await h.cmd('plan.change.accept',{id:change.id,key:change.key},member.cookie);
  // Move the approved record across its due boundary; no production clock override.
  await h.db.prepare("UPDATE st_records SET data=json_set(data,'$.effectiveAt',?) WHERE id=?").bind(new Date(Date.now()-86400_000).toISOString(),change.id).run();
  const rows = async () => (await h.db.prepare("SELECT id,kind,data FROM st_records WHERE kind NOT IN ('appointmentOffer','appointmentSeriesOffer') ORDER BY id").all()).results;
  const pending = await rows(), outbox = await h.db.prepare('SELECT COUNT(*) AS n FROM rer_mail_development_outbox').first();
  const single = await h.cmd('appointment.offer.save',{...input,requestId:'synthetic-strap-no-effects'});
  await h.cmd('appointment.offer.preview',{id:single.id});
  await h.cmd('appointment.offer.save',{...input,requestId:'synthetic-strap-no-effects'});
  const seriesInput={...input,startDate:monday,endDate:monday,time:'09:00',minutes:60,requestId:'synthetic-strap-series-no-effects'};
  const series=await h.cmd('appointment.series.offer.save',seriesInput);
  await h.cmd('appointment.series.offer.preview',{id:series.id});
  await h.cmd('appointment.series.offer.save',seriesInput);
  assert.deepEqual(await rows(),pending,'save, read and replay do not execute due billing or entitlement work');
  assert.deepEqual(await h.db.prepare('SELECT COUNT(*) AS n FROM rer_mail_development_outbox').first(),outbox);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM st_notice_deliveries').first()).n,0);

}));

test('Scoped staff booking rights enforce capacity, waivers, check-in, member and location boundaries, private downloads and immediate revocation',()=>run(async h=>{
  await (await import('./staff-rights-cases.mjs')).staffBookingRights(h);
}));

test('Separate membership-sale and contract-change rights preserve personal acceptance and refuse revoked termination previews',()=>run(async h=>{
  await (await import('./staff-rights-cases.mjs')).staffContractRights(h);
}));


test('Manager and assigned-instructor private grants preserve personal views and revoke reviewed changes and replays immediately',()=>run(async h=>{
  await (await import('./staff-rights-cases.mjs')).staffAppointmentRoles(h);
}));

test('Public schedule publishes approved details and preserves private booking authority through expiring top-level sign-in',async()=>{
  const {paymentAuth,paymentEdge}=await import('./payment-fixtures.mjs'),edge=paymentEdge();
  await run(async h=>{await (await import('./booking-widget-journey.mjs')).widgetJourney(h,week(),edge);},{auth:paymentAuth,outbound:edge.outbound});
});

test('Public schedule frames on exact approved origins and returns to private booking at desktop and phone widths',async()=>{
  const {paymentAuth,paymentEdge}=await import('./payment-fixtures.mjs'),edge=paymentEdge();
  await run(async h=>{await (await import('./booking-widget-browser.mjs')).widgetBrowser(h,week(),edge);},{auth:paymentAuth,outbound:edge.outbound});
});

test('a studio with mail off (MAIL_PROVIDER=none) refuses the document-copy mail review as mail_off', () => run(async h => {
  await h.setAuth({ MAIL_PROVIDER: 'none', MAIL_FROM: '', MAIL_API_KEY: '' })
  const refused = await h.cmd('waiver.copy.mail.review', { confirm: true }, h.owner, 409)
  assert.match(JSON.stringify(refused), /mail_off/)
}))

test('reply agent prepares from the requesting member’s records for native owner review', () => run(async h => {
  const alex = await h.person('ReplyAlex'), sam = await h.person('ReplySam')
  const alexPack = await pack(h, alex.id, 3), samPack = await pack(h, sam.id, 7)
  const key = await h.cmd('agent.create', { label: 'Member replies', scope: 'member-replies' })
  const headers = { authorization: `Bearer ${key.token}` }
  const context = () => h.send('/api/strap/agent/context', undefined, '', headers)
  const agent = (name, input) => h.send('/api/strap/agent/command', { name, input }, '', headers)
  const request = await h.cmd('member.message.send', { topic: 'credits', requestId: 'credit-question' }, alex.cookie)
  assert.deepEqual((await context()).value, { inquiries: [{ id: request.id, topic: 'credits' }] })
  const draft = await agent('member.reply.prepare', { id: request.id })
  assert.equal(draft.status, 200)
  assert.match(draft.value.draft.text, /3 class credits/)
  assert.deepEqual(draft.value.draft.sources.packs.map(p => p.id), [alexPack.id])
  assert.equal(draft.text.includes(samPack.id), false)
  assert.equal((await agent('member.reply.prepare', { id: request.id, personId: sam.id })).status, 400)
  assert.equal((await agent('pack.prepare', { personId: sam.id })).status, 403)
  assert.equal((await agent('member.reply.send', { id: request.id })).status, 403)
  assert.equal((await h.state(alex.cookie)).memberMessages.length, 1)
  assert.deepEqual((await h.state(sam.cookie)).memberMessages, [])
  const review = (await h.state()).memberReplyQueue.find(m => m.id === request.id)
  const send = { id: request.id, key: review.draft.key, requestId: 'reviewed-credit-reply' }
  await h.cmd('member.reply.send', send, sam.cookie, 403)
  const reply = await h.cmd('member.reply.send', send)
  const retry = await h.cmd('member.reply.send', send)
  assert.equal(retry.id, reply.id)
  assert.equal((await h.state(alex.cookie)).memberMessages.filter(m => m.inReplyTo === request.id).length, 1)
  assert.deepEqual(reply.citations, draft.value.draft.sources)
  assert.deepEqual((await h.state(sam.cookie)).memberMessages, [])
  const followUp = await h.cmd('member.message.send', { topic: 'credits', requestId: 'credit-follow-up' }, alex.cookie)
  assert.equal((await agent('member.reply.prepare', { id: samPack.id })).status, 404)
  assert.equal((await agent('member.reply.handoff', { id: followUp.id })).value.status, 'staff')
  assert.deepEqual((await context()).value.inquiries, [])
  assert.equal((await h.state(alex.cookie)).memberMessages.find(m => m.id === followUp.id).inquiry.status, 'staff')
  await h.cmd('agent.revoke', { id: key.id })
  assert.equal((await context()).status, 401)
}))

test('SUCCESS-008: a changed class requires a fresh draft and a refund goes straight to staff', () => run(async h => {
  assert.equal((await h.confirmSetup(h.owner)).status, 303)
  const member = await h.person('ReplyMember'), other = await h.person('ReplyOther')
  const coach = await h.person('ReplyCoach', 'instructor')
  await h.cmd('studio.save', { location: 'Reply Studio', timeZone: 'America/New_York' })
  const series = await h.cmd('series.prepare', {
    startDate: week(), endDate: week(), time: '09:00', minutes: 50, intervalWeeks: 1,
    title: 'Morning Flow', capacity: 6, instructorId: coach.id,
  })
  const [entry] = (await h.cmd('series.publish', { id: series.id })).classes
  assert.ok(entry)
  const key = await h.cmd('agent.create', { label: 'Member replies', scope: 'member-replies' })
  const headers = { authorization: `Bearer ${key.token}` }
  const agent = (name, input) => h.send('/api/strap/agent/command', { name, input }, '', headers)
  const context = () => h.send('/api/strap/agent/context', undefined, '', headers)
  const post = (name, back, fields, cookie) => h.mf.dispatchFetch(
    h.origin + '/app/action?' + new URLSearchParams({ name, returnTo: back }), {
      method: 'POST', headers: { origin: h.origin, cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields), redirect: 'manual',
    },
  )
  const profile = '/app/profile#studio-conversation', people = '/app/people#member-replies'
  const memberPage = () => h.send('/app/profile', undefined, member.cookie)
  const reviewPage = () => h.send('/app/people', undefined, h.owner)
  const review = id => h.state().then(s => s.memberReplyQueue.find(m => m.id === id))
  assert.match((await memberPage()).text, /Ask about my credits/)
  assert.match((await memberPage()).text, /Ask about class time/)
  assert.match((await h.send('/app/agent', undefined, h.owner)).text, /<option value="member-replies">Member replies<\/option>/)
  const ask = await post('member.message.send', profile, { topic: 'class-time', classId: entry.id, requestId: 'class-question' }, member.cookie)
  assert.equal(ask.status, 303)
  assert.equal(ask.headers.get('location'), profile)
  const [inquiry] = (await context()).value.inquiries
  const draft = await agent('member.reply.prepare', { id: inquiry.id })
  assert.equal(draft.status, 200)
  assert.equal(draft.value.draft.sources.id, entry.id)
  assert.match(draft.value.draft.text, /9:00 AM/)
  assert.match((await reviewPage()).text, /Send reviewed reply/)
  assert.doesNotMatch((await memberPage()).text, /Draft reply|9:00 AM/)
  const original = await review(inquiry.id)
  const change = await h.cmd('series.change.prepare', { classId: entry.id, scope: 'this', reason: 'Instructor availability', change: { time: '10:00' } })
  await h.cmd('series.change.approve', { id: change.id, impact: change.impact.key })
  assert.equal((await review(inquiry.id)).stale, true)
  assert.match((await reviewPage()).text, /The cited records changed/)
  assert.doesNotMatch((await reviewPage()).text, /Send reviewed reply/)
  const oldSend = { id: inquiry.id, key: original.draft.key, requestId: 'send-original' }
  assert.deepEqual(await h.cmd('member.reply.send', oldSend, h.owner, 409), { error: 'reply_source_changed' })
  assert.equal((await h.state(member.cookie)).memberMessages.length, 1)
  assert.deepEqual((await context()).value.inquiries, [inquiry])
  const revised = await agent('member.reply.prepare', { id: inquiry.id })
  assert.equal(revised.status, 200)
  assert.match(revised.value.draft.text, /10:00 AM/)
  const ready = await review(inquiry.id)
  assert.notEqual(ready.draft.key, original.draft.key)
  const sent = await post('member.reply.send', people, { id: inquiry.id, key: ready.draft.key, requestId: 'send-revised' }, h.owner)
  assert.equal(sent.status, 303)
  assert.match((await memberPage()).text, /starts .*10:00 AM/)
  assert.match((await memberPage()).text, new RegExp(entry.id))
  assert.doesNotMatch((await h.send('/app/profile', undefined, other.cookie)).text, /starts .*10:00 AM/)
  assert.equal(await review(inquiry.id), undefined)

  const closedClass = await h.cmd('series.cancel.prepare', { scope: 'this', classId: entry.id, reason: 'Studio closure' })
  await h.cmd('series.cancel.confirm', { id: closedClass.id, impact: closedClass.impact.key })
  const originalQuestion = { topic: 'class-time', classId: entry.id, requestId: 'class-question' }
  const replay = await h.cmd('member.message.send', originalQuestion, member.cookie)
  assert.equal(replay.id, inquiry.id)
  assert.equal(replay.inquiry.status, 'answered')
  await h.cmd('member.message.send', { ...originalQuestion, requestId: 'new-question' }, member.cookie, 404)

  const memberPack = await pack(h, member.id)
  const changePreview = await h.cmd('plan.change.prepare', {
    packId: memberPack.id, mode: 'now', credits: 6, amountCents: 13000,
    effectiveAt: new Date(Math.ceil((Date.now() + 60_000) / 1000) * 1000).toISOString(),
    requestId: 'independent-pack-change',
  })
  await h.cmd('plan.change.accept', { id: changePreview.id, key: changePreview.key }, member.cookie)
  // Advance the accepted change to its due boundary without waiting for the clock.
  await h.db.prepare("UPDATE st_records SET data=json_set(data,'$.effectiveAt',?) WHERE id=?")
    .bind(new Date(Date.now() - 1000).toISOString(), changePreview.id).run()
  const beforeRefund = await h.state()
  const refundText = 'I would like a refund for my last purchase.'
  assert.equal((await post('member.message.send', profile, { text: refundText, requestId: 'refund-request' }, member.cookie)).status, 303)
  assert.match((await memberPage()).text, /With studio staff/)
  const afterRefund = await h.state()
  assert.deepEqual(afterRefund.charges, beforeRefund.charges)
  assert.deepEqual(afterRefund.packs, beforeRefund.packs)
  assert.equal(afterRefund.planChanges.changes.find(c => c.id === changePreview.id).status, 'accepted')
  const refund = afterRefund.memberReplyQueue.find(m => m.text === refundText)
  assert.equal(refund.topic, 'staff')
  assert.deepEqual((await context()).value.inquiries, [])
  assert.equal((await agent('member.reply.prepare', { id: refund.id })).status, 404)
  assert.doesNotMatch((await h.send('/app/profile', undefined, other.cookie)).text, /refund for my last purchase/)
  assert.equal((await h.send('/app/people', undefined, other.cookie)).status, 403)
  assert.match((await reviewPage()).text, /I would like a refund for my last purchase\./)
  const moneyBefore = (await h.state()).payments
  const reply = await post('member.reply.send', people, {
    id: refund.id, text: 'We will review your refund request.', requestId: 'refund-follow-up',
  }, h.owner)
  assert.equal(reply.status, 303)
  assert.match((await memberPage()).text, /We will review your refund request\./)
  assert.equal(await review(refund.id), undefined)
  assert.deepEqual((await h.state()).payments, moneyBefore)
}))
