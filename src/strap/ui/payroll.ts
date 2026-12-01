import type { payrollReport, PayrollWorker } from '../domain/payroll'
import { errorText } from './errors'
import { money, when } from './format'
import { body, cell, emptyLine, field, form, h, hidden, panel, select, table } from './shared'

type PayrollView = {
  studio?: {timeZone?: string}
  payroll: ReturnType<typeof payrollReport> | null
  payrollError: string | null
  payrollWorkers: PayrollWorker[]
}

export function payrollPage(state: PayrollView, query: URLSearchParams) {
  const {payroll} = state
  const period = payroll ? new URLSearchParams({from:payroll.from,to:payroll.to}) : null
  const back = period ? '/app/payroll?' + period : '/app/payroll'
  const filters = `<form method="get" action="/app/payroll" class="form">
    ${field('from','Start date',query.get('from'),'date','required')}
    ${field('to','Through date',query.get('to'),'date','required')}
    <button class="btn" type="submit">Review pay period</button></form>`
  const filterError = state.payrollError === 'invalid_date' ? 'Enter valid start and through dates.' : state.payrollError && errorText(state.payrollError)
  const classificationRows = [...state.payrollWorkers].sort((a,b) => a.name.localeCompare(b.name) || a.workerId.localeCompare(b.workerId)).map(worker => {
    const editor = form('pay.worker.classify',back,
      hidden('workerId',worker.workerId) + select('classification',`Classification for ${worker.name}`,[['','Choose classification'],['W-2','W-2'],['1099','1099']],worker.classification ?? ''),
      'Save classification','quiet')
    return `<tr>${cell('Worker',`<strong>${h(worker.name)}</strong><small>${h(worker.workerId)}</small>`)}${cell('Classification',editor)}</tr>`
  }).join('')
  const classifications = classificationRows
    ? `<div class="table-wrap">${table(['Worker','Classification'],classificationRows)}</div>`
    : body(emptyLine('Instructors and workers who clock time will appear here.'))

  let preview = ''
  if (payroll && period) {
    const rows = payroll.rows.map(row => '<tr>'
      + cell('Worker',`<strong>${h(row.name)}</strong><small>${h(row.workerId)}</small>`)
      + cell('Classification',h(row.classification ?? 'Unclassified'))
      + cell('Teaching compensation',`${row.teachingCompensationCents === null ? 'Unavailable' : h(money(row.teachingCompensationCents))}<small>${row.teaching.length} teaching entries</small>`)
      + cell('Approved clock time',`${row.approvedClockMinutes} min<small>${row.clock.length} approved shifts</small>`) + '</tr>').join('')
    const download = new URLSearchParams(period)
    download.set('fingerprint',payroll.fingerprint)
    const action = payroll.approval
      ? `<p>Approved ${when(state,payroll.approval.approvedAt)}.</p><a class="btn" href="/api/strap/payroll.csv?${h(download)}">Download payroll CSV</a>`
      : payroll.ready
        ? form('pay.period.approve',back,hidden('from',payroll.from)+hidden('to',payroll.to)+hidden('fingerprint',payroll.fingerprint),'Approve pay period')
        : rows ? '<p>Set each worker’s classification and resolve unavailable teaching pay before approving this period.</p>' : ''
    const changed = payroll.changed ? '<p role="status">This period changed after approval. Review it again before downloading.</p>' : ''
    preview = panel('Pay period preview',
      rows ? `<div class="table-wrap">${table(['Worker','Classification','Teaching compensation','Approved clock time'],rows)}</div>${body(changed+action)}`
        : body(changed+emptyLine('No earned teaching compensation or approved clock time in this period.')))
  }

  return `<div class="page single"><div class="page-main"><div class="page-title"><h1>Payroll</h1><p>Review teaching compensation and approved clock time for your payroll provider.</p></div>
    ${panel('Pay period',body(`<p>Dates are inclusive in ${h(state.studio?.timeZone ?? 'UTC')}. Classes and shifts are assigned by their start date. Only approved shifts without a pending correction are included.</p>`
      +(filterError ? `<p class="notice error" role="alert">${h(filterError)}</p>` : '')+filters))}
    ${preview}${panel('Worker classifications',classifications)}</div></div>`
}
