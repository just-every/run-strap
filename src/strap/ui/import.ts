import { quantity } from '../readable'
// Import members, review the rows and open each import's journal.
import { importJournal } from './import-journal'
import { body, cell, emptyLine, form, h, hidden, panel, result, rows, statusPill, table, textarea } from './shared'
import { wellnessLivingPanel } from './import-wellnessliving'

const reasons: Record<string, string> = { erased_identity: 'This person’s data was erased; they cannot be imported again', existing_member_requires_review: 'Already in Strap: review before importing', existing_access_requires_review: 'Already has sign-in access: review before importing' }
const stateText: Record<string, string> = { completed: 'Imported', applying: 'Importing', queued: 'Waiting to import', failed: 'Stopped', undone: 'Undone', rolled_back: 'Rolled back', undoing: 'Undoing', rolling_back: 'Rolling back' }

function preview(notice: any) {
  const data = result(notice)
  if (!data?.fingerprint || !Array.isArray(data.members) || !Array.isArray(data.conflicts)) return ''
  const conflict = new Map<string, string>(data.conflicts.map((c: any) => [c.memberId, c.reason]))
  const members = data.members.length ? `<div class="table-wrap">${table(['Member ID', 'Name', 'Email', 'Review'], data.members.map((m: any) => `<tr>${cell('Member ID', h(m.id))}${cell('Name', `<strong>${h(m.name)}</strong>`)}${cell('Email', h(m.email))}${cell('Review', conflict.has(m.id) ? `<span class="chip pending">${h(reasons[conflict.get(m.id)!] ?? conflict.get(m.id))}</span>` : '<span class="chip">New member</span>')}</tr>`).join(''))}</div>` : ''
  const notes = (data.diagnostics ?? []).map((d: any) => `<p class="meta">${h(d.message)}</p>`).join('')
  const retained = data.retainedColumns?.length ? `<p>Kept only in the original CSV: ${data.retainedColumns.map(h).join(', ')}.</p>` : ''
  const source = data.csvBase64 ? hidden('csvBase64', data.csvBase64) : hidden('csv', data.csv)
  const format = data.formatKey ? hidden('format', data.formatKey) : ''
  const apply = data.erasedOriginal ? '<p class="notice">This file contains an erased identity. Remove the affected data in the source before uploading it again.</p>'
    : !data.members.length ? '<p class="notice">There are no valid member rows to import.</p>'
    : data.conflicts.length ? '<p class="notice">Resolve the rows marked for review before importing.</p>'
    : form('import.apply', '/app/import', source + format + hidden('fingerprint', data.fingerprint) + `<label class="check"><input type="checkbox" required>I reviewed ${data.members.length === 1 ? 'this' : 'these'} ${quantity(data.members.length, 'member row')} and approve this import.</label>`, 'Import these members')
  return panel('Review the import', `<div class="panel-body"><p>${quantity(data.members.length, 'member row')} from ${h(data.format)}. Imported people start inactive; activate each in People before inviting them.</p>${retained}${notes}</div>${members}${body(apply)}`, { icon: 'upload', id: 'review' })
}

export function importPage(s: any, notice: any) {
  const jobs = rows(s, 'importJobs')
  const jobRows = jobs.map((j, i) => {
    const controls = form('import.journal', '/app/import', hidden('jobId', j.id), 'View journal', 'quiet', 'small')
      + (['queued', 'applying', 'failed', 'undoing', 'rolling_back'].includes(j.state) ? form('import.resume', '/app/import', hidden('jobId', j.id), 'Resume', 'primary', 'small') : '')
    const undo = j.state === 'completed' ? `<details class="more"><summary>Undo this import</summary><div class="panel-body">${form('import.undo', '/app/import', hidden('jobId', j.id) + '<label class="check"><input type="checkbox" required>I reviewed the journal and approve undoing this completed import.</label>', 'Undo import', 'quiet')}</div></details>` : ''
    const rollback = ['queued', 'applying', 'failed'].includes(j.state) ? `<details class="more"><summary>Roll back this import</summary><div class="panel-body">${form('import.rollback', '/app/import', hidden('jobId', j.id) + '<label class="check"><input type="checkbox" required>I reviewed the journal and approve rolling back this unfinished import.</label>', 'Roll back import', 'quiet')}</div></details>` : ''
    return `<article class="record"><span class="approval-mark"><svg class="icon" aria-hidden="true"><use href="#i-upload"/></svg></span><div><h3>${h(j.format ?? `Import ${jobs.length - i}`)}</h3><p>${h(j.checkpoint)} of ${h(j.total)} ${j.total === 1 ? 'member row' : 'member rows'}${j.error ? ` · ${h(String(j.error).replace(/_/g, ' '))}` : ''}</p></div>${statusPill(stateText[j.state] ?? j.state)}<div class="record-body"><div class="actions">${controls}</div>${undo}${rollback}</div></article>`
  }).join('')
  return `<div class="page"><div class="page-main"><div class="page-title"><h1>Import</h1></div>${preview(notice)}${importJournal(notice)}`
    + panel('Preview a CSV', body(`<p>Use these exact column headers: <code>MemberId,FirstName,LastName,Email</code>. Paste 1 to 1,000 member rows (up to 1 MB). Quoted fields are fine.</p>${form('import.preview', '/app/import', textarea('csv', 'Mindbody member CSV', '', 'required spellcheck="false" class="mono"'), 'Preview members')}`), { icon: 'upload' })
    + wellnessLivingPanel()
    + panel('Take your studio records with you', body('<p>Download the portable CSV/JSON bundle with stable IDs, credit and payment histories, waiver acknowledgments and retained import originals. It includes no sign-in sessions, keys or delivery connections. Waiver acknowledgments are receipts, not signed waivers.</p><p><a class="btn" href="/api/strap/exit.json" download>Download exit bundle</a></p><p class="meta">For native backup and recovery, use <code>rer export</code> and <code>rer import</code>. Review and reconnect providers separately before enabling studio billing or delivery.</p>'), { icon: 'report' })
    + `</div><aside class="rail">${panel('Imports', jobRows ? `<div class="records">${jobRows}</div>` : emptyLine('No imports yet. Preview your member CSV to begin.'), { icon: 'report' })}</aside></div>`
}
