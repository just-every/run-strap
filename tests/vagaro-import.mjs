import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { run } from './harness.mjs'
import { privacyDecision, verifiedPrivacyRequest } from './privacy-journey.mjs'

export async function vagaroImport(h) {
  const bytes = await readFile('tests/fixtures/vagaro-customer-list.xlsx')
  const input = { format: 'vagaro', workbook: bytes.toString('base64') }
  await h.confirmSetup(h.owner)
  const form = async (name, body, cookie = h.owner) => {
    const request = new Request(h.origin + '/app/action?name=' + name + '&returnTo=%2Fapp%2Fimport',
      { method: 'POST', headers: { origin: h.origin, cookie }, body, redirect: 'manual' })
    return h.mf.dispatchFetch(request.url, { method: request.method, headers: request.headers,
      body: await request.arrayBuffer(), redirect: request.redirect })
  }
  const upload = new FormData()
  upload.set('workbook', new Blob([bytes]), 'Customer List.xlsx')
  const page = await h.send('/app/import', undefined, h.owner)
  assert.match(page.text, /enctype="multipart\/form-data"[^>]*>.*name="workbook"/)
  const reviewPage = await form('import.preview', upload)
  assert.equal(reviewPage.status, 200)
  const html = await reviewPage.text()
  const fingerprint = html.match(/name="fingerprint" value="([^"]+)"/)?.[1]
  assert.ok(fingerprint, html.match(/role="alert"[^>]*>([^<]*)/)?.[1])
  assert.ok(html.includes('Davenport, Riley &quot;RJ&quot;'))
  assert.ok(html.includes('Row 17 skipped: duplicate email'))
  assert.match(html, /stay in the original workbook.*<li>Amount Paid<\/li>.*<li>Birthdate<\/li>/)
  assert.equal((await h.state()).people.length, 0)

  const preview = await h.cmd('import.preview', input)
  assert.equal(preview.fingerprint, fingerprint)
  assert.equal(preview.members.length, 12)
  assert.deepEqual(preview.unmappedColumns, ['Amount Paid', 'Address', 'Mobile', 'Day', 'Night', 'Birthdate', 'Gender', 'Customer Since', 'Last Visited', 'Employees Seen'])
  assert.deepEqual(preview.members.slice(0, 4).map(({ name, email }) => [name, email]), [
    ['Zoë García', 'zoe@example.test'],
    ['Davenport, Riley "RJ"', 'riley@example.test'],
    ['Chloé King', 'chloe@example.test'],
    ['李 明', 'li.ming@example.test'],
  ])
  assert.deepEqual(preview.diagnostics.map(d => [d.location.row, d.message]), [
    [17, 'Row 17 skipped: duplicate email, using the first valid row.'],
    [18, 'Row 18 skipped: missing or invalid email.'],
    [19, 'Row 19 skipped: missing or invalid name.'],
    [20, 'Row 20 skipped: missing or invalid email.'],
  ])
  await h.cmd('import.preview', { ...input, workbook: Buffer.from('not an Excel workbook').toString('base64') }, h.owner, 422)
  const entries = unzipSync(bytes)
  const repacked = Buffer.from(zipSync(entries, { level: 0 })).toString('base64')
  await h.cmd('import.apply', { ...input, workbook: repacked, fingerprint }, h.owner, 409)
  const sheet = 'xl/worksheets/sheet1.xml'
  entries[sheet] = strToU8(strFromU8(entries[sheet]).replace('<row r="1">', '<row r="&#49;000000">'))
  const sparse = Buffer.from(zipSync(entries)).toString('base64')
  await h.cmd('import.preview', { ...input, workbook: sparse }, h.owner, 422)
  const prefixedEntries = unzipSync(bytes)
  prefixedEntries[sheet] = strToU8(strFromU8(prefixedEntries[sheet]).replace(/<row r="1">(.*?)<\/row>/,
    '<s:row xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main" r="1021">$1</s:row>'))
  const prefixed = Buffer.from(zipSync(prefixedEntries)).toString('base64')
  await h.cmd('import.preview', { ...input, workbook: prefixed }, h.owner, 422)
  const applied = await form('import.apply', new URLSearchParams({
    ...input, workbook: html.match(/name="workbook" value="([^"]+)"/)?.[1], fingerprint,
  }))
  assert.equal(applied.status, 303)
  let [job] = (await h.state()).importJobs
  assert.equal(job.checkpoint, 10)
  job = (await h.cmd('import.resume', { jobId: job.id })).job
  assert.equal(job.state, 'completed')
  const state = await h.state()
  const people = state.people.map(({ id, email, name, active, role }) => ({ id, email, name, active, role }))
  assert.deepEqual(people.sort((a, b) => a.id.localeCompare(b.id)), preview.members
    .map(({ id, email, name, role }) => ({ id, email, name, role, active: false })).sort((a, b) => a.id.localeCompare(b.id)))
  assert.deepEqual(state.balances.filter(b => b.balanceCents !== 0), [])

  const replay = await h.cmd('import.apply', { ...input, fingerprint })
  assert.equal(replay.job.id, job.id)
  assert.equal((await h.state()).people.length, 12)
  const journal = await h.cmd('import.journal', { jobId: job.id })
  assert.equal(journal.originals[0].original.base64, input.workbook)
  const journalPage = await form('import.journal', new URLSearchParams({ jobId: job.id }))
  const download = (await journalPage.text()).match(/download="vagaro-customer-list\.xlsx" href="data:[^,]+,([^"]+)"/)
  assert.equal(download?.[1], input.workbook)

  const member = await h.person('WorkbookReader')
  await h.cmd('import.preview', input, member.cookie, 403)
  await h.cmd('import.journal', { jobId: job.id }, member.cookie, 403)
  await run(async other => {
    assert.deepEqual((await other.state()).people, [])
    assert.deepEqual((await other.state()).importJobs, [])
    await other.cmd('import.journal', { jobId: job.id }, other.owner, 404)
    const otherPreview = await other.cmd('import.preview', input)
    assert.deepEqual(otherPreview.conflicts, [])
    await other.cmd('import.apply', { ...input, fingerprint }, other.owner, 409)
    assert.deepEqual((await other.state()).people, [])
  }, { auth: { OWNER_EMAIL: 'owner@other-studio.example' } })

  const skipped = await h.cmd('person.save', { name: 'Existing customer', email: 'no-name@example.test', role: 'member', active: false })
  await h.cmd('person.erase', { id: skipped.id }, h.owner, 409)
  const skippedRequest = await verifiedPrivacyRequest(h, skipped, 'erasure', '-vagaro-skipped')
  const skippedReview = await h.cmd('privacy.erase.prepare', { id: skippedRequest.id, ...privacyDecision })
  await h.cmd('privacy.erase.confirm', { id: skippedReview.id, confirm: true })
  const withdrawn = await h.cmd('import.journal', { jobId: job.id })
  assert.equal(withdrawn.originals[0].original.reason, 'unavailable-after-erasure')
  assert.ok((await h.state()).people.some(p => p.email === 'zoe@example.test'), 'erasure of a skipped row preserves mapped members')
  const repreview = await h.cmd('import.preview', input)
  const blocked = await h.cmd('import.apply', { ...input, fingerprint: repreview.fingerprint }, h.owner, 409)
  assert.match(blocked.error, /workbook contains an erased email address/)

  const edited = state.people.find(p => p.email === 'chloe@example.test')
  await h.cmd('person.save', { id: edited.id, email: edited.email, name: 'Chloé King Updated' })
  const erased = state.people.find(p => p.email === 'zoe@example.test')
  const request = await verifiedPrivacyRequest(h, erased, 'erasure', '-vagaro')
  const erasure = await h.cmd('privacy.erase.prepare', { id: request.id, ...privacyDecision })
  await h.cmd('privacy.erase.confirm', { id: erasure.id, confirm: true })
  const afterErasure = await h.cmd('import.journal', { jobId: job.id })
  assert.equal(afterErasure.originals[0].original.reason, 'unavailable-after-erasure')
  await h.cmd('import.apply', { ...input, fingerprint }, h.owner, 409)

  let reversed = (await h.cmd('import.undo', { jobId: job.id })).job
  while (reversed.state === 'undoing') reversed = (await h.cmd('import.resume', { jobId: job.id })).job
  assert.equal(reversed.state, 'undone')
  const remaining = (await h.state()).people
  assert.deepEqual(new Set(remaining.map(p => p.id)), new Set([member.id, edited.id]))
  assert.equal(remaining.find(p => p.id === edited.id).name, 'Chloé King Updated')
}
