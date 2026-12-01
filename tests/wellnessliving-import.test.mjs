import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from '@playwright/test'
import { run } from './harness.mjs'
import { privacyDecision, verifiedPrivacyRequest } from './privacy-journey.mjs'

const format = 'wellnessliving'
async function action(h, name, body) {
  const request = new Request(h.origin + '/app/action?name=' + name + '&returnTo=%2Fapp%2Fimport', {
    method: 'POST', headers: { origin: h.origin, cookie: h.owner }, body,
  })
  return h.mf.dispatchFetch(request.url, {
    method: request.method, headers: request.headers, body: await request.arrayBuffer(), redirect: 'manual',
  })
}

test('WellnessLiving client upload reviews skipped rows, imports once and isolates studio data', () => run(async studio => {
  assert.equal((await studio.confirmSetup(studio.owner)).status, 303)
  const fixture = await readFile(new URL('./fixtures/wellnessliving-all-clients.csv', import.meta.url), 'utf8')
  const csv = '\uFEFF' + fixture.replaceAll('\n', '\r\n')
  const input = { format, csv }
  const preview = await studio.cmd('import.preview', input)
  assert.equal(preview.format, 'WellnessLiving All Clients CSV')
  assert.equal(preview.counts.mapped, 13)
  assert.deepEqual(preview.retainedColumns, ['Client Since', 'Client Type', 'Home Location'])
  assert.deepEqual(preview.diagnostics.map(d => [d.location.row, d.code]), [
    [14, 'duplicate_row'], [15, 'invalid_client_email'], [16, 'invalid_client_id'], [17, 'invalid_client_email'],
    [18, 'conflicting_client'], [19, 'conflicting_client'], [20, 'conflicting_client'], [21, 'conflicting_client'],
    [22, 'blank_row'], [23, 'invalid_csv_row'],
  ])
  assert.equal((await studio.state()).people.length, 0)
  await studio.cmd('import.apply', { ...input, csv: csv.replace('2024-03-18', '2024-03-19'), fingerprint: preview.fingerprint }, studio.owner, 409)
  await studio.cmd('import.apply', { csv, fingerprint: preview.fingerprint }, studio.owner, 422)
  await studio.cmd('import.preview', { format, csv: 'Client,Email\nNo ID,x@example.test\n' }, studio.owner, 422)

  const page = await studio.send('/app/import', undefined, studio.owner)
  assert.match(page.text, /type="file"[^>]*accept="\.csv,text\/csv"/)
  const upload = new FormData()
  upload.set('wellnessLivingFile', new Blob([csv], { type: 'text/csv' }), 'All Clients.csv')
  const reviewed = await action(studio, 'import.preview', upload)
  assert.equal(reviewed.status, 200)
  const review = await reviewed.text()
  assert.match(review, /Kept only in the original CSV: Client Since, Client Type, Home Location\./)
  assert.ok(review.includes('Line 15 skipped. A valid email is required.'), review.match(/data-app-notice[^>]*>([^<]+)/)?.[1])
  assert.match(review, /Mara Lee, Jr\./)
  assert.match(review, /Gabriela &quot;Gabi&quot; Mora/)
  const submittedCsv = review.match(/name="csvBase64" value="([^"]+)"/)?.[1]
  assert.ok(submittedCsv)
  assert.equal(Buffer.from(submittedCsv, 'base64').toString('utf8'), csv)
  assert.ok(review.includes(`name="format" value="${format}"`))
  assert.ok(review.includes(`name="fingerprint" value="${preview.fingerprint}"`))

  const applied = await action(studio, 'import.apply', new URLSearchParams({ format, csvBase64: submittedCsv, fingerprint: preview.fingerprint }))
  assert.equal(applied.status, 303)
  const history = await studio.send('/app/import', undefined, studio.owner)
  const jobId = history.text.match(/name="jobId" value="([^"]+)"/)?.[1]
  assert.ok(jobId)
  assert.match(history.text, /<h3>WellnessLiving All Clients CSV<\/h3>/)
  const { job } = await studio.cmd('import.journal', { jobId })
  assert.equal(job.state, 'applying')
  assert.equal(job.checkpoint, 10)
  const resumed = await studio.cmd('import.resume', { jobId })
  assert.equal(resumed.job.state, 'completed')

  const state = await studio.state()
  assert.deepEqual(state.people.map(({ id, name, email, role, active }) => [id, name, email, role, active]).sort(), [
    ['000421', 'Ada Reyes', 'ada.reyes'],
    ['000422', 'Mara Lee, Jr.', 'mara.lee'],
    ['000423', 'Gabriela "Gabi" Mora', 'gmora'],
    ['000424', 'João da Silva', 'joao.silva'],
    ['000425', 'Zoë Grøn', 'zoe.gron'],
    ['000426', '小川 葵', 'aoi.ogawa'],
    ['000427', 'Phoenix', 'phoenix'],
    ['000428', 'Alvarez', 'alvarez'],
    ['000430', 'Nia Woods', 'nia.woods'],
    ['000431', 'Sofia Patel', 'sofia.patel'],
    ['000432', 'Jun Park', 'jun.park'],
    ['000439', 'Eli Banks', 'eli.banks'],
    ['WL0429', 'Renée O’Neill', 'renee.oneill'],
  ].map(([id, name, login]) => [`wellnessliving-${id}`, name, `${login}@example.test`, 'member', false]))
  assert.deepEqual(state.packs, [])
  assert.deepEqual(state.payments, [])
  const replay = await studio.cmd('import.apply', { ...input, fingerprint: preview.fingerprint })
  assert.equal(replay.job.id, jobId)
  assert.equal((await studio.state()).people.length, 13)

  const { originals } = await studio.cmd('import.journal', { jobId })
  assert.equal(originals[0].name, 'wellnessliving-all-clients.csv')
  assert.equal(Buffer.from(originals[0].original.base64, 'base64').toString('utf8'), csv)
  await run(async other => {
    assert.deepEqual((await other.state()).people, [])
    await other.cmd('import.journal', { jobId }, other.owner, 404)
    await other.cmd('import.undo', { jobId }, other.owner, 404)
    const otherPreview = await other.cmd('import.preview', input)
    assert.deepEqual(otherPreview.conflicts, [])
    assert.notEqual(otherPreview.fingerprint, preview.fingerprint)
    await other.cmd('import.apply', { ...input, fingerprint: preview.fingerprint }, other.owner, 409)
    assert.deepEqual((await other.state()).people, [])
    const otherJob = await other.cmd('import.apply', { ...input, fingerprint: otherPreview.fingerprint })
    assert.notEqual(otherJob.job.id, jobId)
  }, { auth: { OWNER_EMAIL: 'other-owner@studio.example' } })
  assert.equal((await studio.state()).people.length, 13)
  const member = await studio.person('JournalReader')
  await studio.cmd('import.preview', input, member.cookie, 403)
  await studio.cmd('import.journal', { jobId }, member.cookie, 403)
  let undo = await studio.cmd('import.undo', { jobId })
  while (undo.job.state === 'undoing') undo = await studio.cmd('import.resume', { jobId })
  assert.equal(undo.job.state, 'undone')
  assert.deepEqual((await studio.state()).people.map(person => person.id), [member.id])
}))

test('WellnessLiving CSV uses named columns and refuses approval when every row is skipped', () => run(async studio => {
  const csv = 'Home Location,Client,Email Address,Client ID,First Name\nDowntown,Leaf Stone,leaf@example.test,001,Leaf\n'
  const preview = await studio.cmd('import.preview', { format, csv })
  assert.deepEqual(preview.members.map(({ id, name, email }) => [id, name, email]), [['wellnessliving-001', 'Leaf Stone', 'leaf@example.test']])
  assert.deepEqual(preview.retainedColumns, ['Home Location', 'First Name'])
  const limits = await studio.cmd('import.preview', {
    format, csv: `Client ID,Name,Email\n${'0'.repeat(85)},${'N'.repeat(160)},valid@example.test\n${'0'.repeat(86)},Long ID,id@example.test\n002,${'N'.repeat(161)},name@example.test\n`,
  })
  assert.equal(limits.members[0].id.length, 100)
  assert.deepEqual(limits.diagnostics.map(row => row.code), ['invalid_client_id', 'invalid_client_name'])
  const empty = { format, csv: csv.replace('leaf@example.test', '') }
  const rejected = await studio.cmd('import.preview', empty)
  assert.deepEqual(rejected.members, [])
  assert.equal(rejected.diagnostics[0].code, 'invalid_client_email')
  await studio.cmd('import.apply', { ...empty, fingerprint: rejected.fingerprint }, studio.owner, 422)
  assert.deepEqual((await studio.state()).people, [])

  assert.equal((await studio.confirmSetup(studio.owner)).status, 303)
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const split = studio.owner.indexOf('=')
    await context.addCookies([{ name: studio.owner.slice(0, split), value: studio.owner.slice(split + 1), url: studio.origin }])
    const page = await context.newPage()
    await page.goto(studio.origin + '/app/import')
    await page.getByLabel('WellnessLiving All Clients CSV').setInputFiles({ name: 'All Clients.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await page.getByRole('button', { name: 'Preview WellnessLiving clients' }).click()
    const review = page.locator('#review')
    assert.match(await review.textContent(), /Leaf Stone/)
    await review.getByRole('checkbox').check()
    await review.getByRole('button', { name: 'Import these members' }).click()
    await page.getByRole('button', { name: 'View journal' }).click()
    assert.equal(await page.getByLabel(/Original CSV/).inputValue(), csv)
    const [member] = (await studio.state()).people
    assert.equal(member.active, false)
    assert.equal(member.email, 'leaf@example.test')
  } finally {
    await browser.close()
  }
}))

test('WellnessLiving conflicts cannot start a new import, and erasure removes skipped identities from originals', () => run(async studio => {
  const address = 'wl-erasure@example.test'
  const heading = 'Client ID,Client Name,Email,Alternate Email\n'
  const importCsv = csv => ({ format, csv: heading + csv })
  const first = importCsv(`0001,Former Client,${address},\n`)
  const firstPreview = await studio.cmd('import.preview', first)
  await studio.cmd('import.apply', { ...first, fingerprint: firstPreview.fingerprint })
  const [member] = (await studio.state()).people

  const overlap = importCsv(`0002,Peer One,peer-one@example.test,\n0003,Duplicate,${address},\n`)
  const overlappingPreview = await studio.cmd('import.preview', overlap)
  assert.deepEqual(overlappingPreview.conflicts, [{ memberId: 'wellnessliving-0003', reason: 'existing_member_requires_review' }])
  assert.match((await studio.cmd('import.apply', { ...overlap, fingerprint: overlappingPreview.fingerprint }, studio.owner, 409)).error, /Resolve the rows/)
  assert.equal((await studio.state()).importJobs.length, 1)

  const skipped = importCsv(`0002,Peer One,peer-one@example.test,\n0004,Peer Two,peer-two@example.test,${address.toUpperCase()}\n,Skipped,${address},\n`)
  const skippedPreview = await studio.cmd('import.preview', skipped)
  const { job } = await studio.cmd('import.apply', { ...skipped, fingerprint: skippedPreview.fingerprint })
  assert.equal(job.state, 'completed')
  const request = await verifiedPrivacyRequest(studio, member, 'erasure', '-wellnessliving')
  const erasure = await studio.cmd('privacy.erase.prepare', { id: request.id, ...privacyDecision })
  await studio.cmd('privacy.erase.confirm', { id: erasure.id, confirm: true })
  const journal = await studio.cmd('import.journal', { jobId: job.id })
  assert.equal(journal.originals[0].original.status, 'unavailable')
  assert.equal(journal.originals[0].original.reason, 'unavailable-after-erasure')
  assert.equal((await studio.cmd('import.undo', { jobId: job.id })).job.state, 'undone')

  const blocked = await studio.cmd('import.preview', skipped)
  assert.equal(blocked.erasedOriginal, true)
  assert.deepEqual(blocked.conflicts, [])
  assert.match((await studio.cmd('import.apply', { ...skipped, fingerprint: blocked.fingerprint }, studio.owner, 409)).error, /Remove erased identities/)
  assert.equal((await studio.state()).importJobs.length, 2)
}))

test('WellnessLiving originals also respect the unused identity erasure shortcut', () => run(async studio => {
  const email = 'unused-wl@example.test'
  const member = await studio.cmd('person.save', { name: 'Unused Client', email, role: 'member', active: false })
  const input = { format, csv: `Client ID,Name,Email\n,Unused Client,${email}\n001,Peer,peer@example.test\n` }
  const preview = await studio.cmd('import.preview', input)
  const { job } = await studio.cmd('import.apply', { ...input, fingerprint: preview.fingerprint })
  await studio.cmd('person.erase', { id: member.id })
  const { originals } = await studio.cmd('import.journal', { jobId: job.id })
  assert.equal(originals[0].original.reason, 'unavailable-after-erasure')
  const retry = await studio.cmd('import.preview', input)
  assert.equal(retry.erasedOriginal, true)
  await studio.cmd('import.apply', { ...input, fingerprint: retry.fingerprint }, studio.owner, 409)
}))
