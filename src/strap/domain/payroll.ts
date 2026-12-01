import { sha256 } from '../../modules/import-kit/src/d1/index'
import { localDate } from '../zone'
import { civilDate } from './series-model'
import type { Transaction } from './store'
import { studioSettings } from './studio'
import { teachingPay } from './teaching-pay'
import { sumCents } from './teaching-pay-model'
import { approvedHours } from './time-clock'
import { humanOwner, insist, list, now, text, type Actor, type State } from './types'

type Classification = 'W-2' | '1099'
export type PayrollWorker = { workerId: string; name: string; classification: Classification | null }
const workerKey = (workerId: string) => 'payroll-worker:' + workerId
const periodKey = (from: string, to: string) => 'payroll-period:' + from + ':' + to
const clockWorker = (personId: string | null, operatorId: string) => personId ?? 'operator:' + operatorId

export function payrollWorkers(state: State, who: Actor) {
  humanOwner(who)
  const people = new Map(state.people.filter(p => !p.erasedAt).map(p => [p.id,p]))
  const workers = new Map<string, PayrollWorker>()
  const add = (workerId: string, fallback: string) => {
    if (!workers.has(workerId)) workers.set(workerId, {
      workerId, name: people.get(workerId)?.name ?? fallback,
      classification: state.records.get(workerKey(workerId))?.data.classification ?? null,
    })
  }
  for (const p of people.values()) if (p.role === 'instructor') add(p.id,p.name)
  for (const entry of list(state,'class')) if (entry.instructorId) add(entry.instructorId,entry.instructorName)
  for (const shift of list(state,'clockShift')) add(clockWorker(shift.personId ?? null,shift.actorId),shift.employee)
  return workers
}

export function classifyPayrollWorker(tx: Transaction, input: Record<string, unknown>) {
  const workers = payrollWorkers(tx.state,tx.who)
  const workerId = text(input.workerId,'worker_id',120), classification = input.classification
  insist(workers.has(workerId),'payroll_worker_not_found',404)
  insist(classification === 'W-2' || classification === '1099','invalid_payroll_classification')
  const id = workerKey(workerId), prior = tx.state.records.get(id)?.data
  if (prior?.classification === classification) return prior
  const saved = {id,workerId,classification,revision:(prior?.revision ?? 0)+1,updatedAt:now(),updatedBy:tx.who.id}
  tx.put('payrollWorker',saved)
  return saved
}

export function payrollReport(state: State, who: Actor, dates: { from: unknown; to: unknown }, workers = payrollWorkers(state,who)) {
  humanOwner(who)
  const from = civilDate(dates.from), to = civilDate(dates.to)
  insist(from <= to,'invalid_pay_date_range')
  const timeZone = studioSettings(state)?.timeZone ?? 'UTC'
  const inPeriod = (start: string) => {
    const date = localDate(start,timeZone)
    return from <= date && date <= to
  }
  type TeachingSource = {
    classId: string; totalCents: number | null; ruleId: string | null
    attendedBookingIds: string[]; adjustmentIds: string[]
  }
  type ClockSource = { approvalId: string; shiftId: string; minutes: number }
  const rollups = new Map<string, { teaching: TeachingSource[]; clock: ClockSource[] }>()
  const workerSources = (workerId: string) => {
    let sources = rollups.get(workerId)
    if (!sources) {
      sources = {teaching:[],clock:[]}
      rollups.set(workerId,sources)
    }
    return sources
  }
  for (const row of teachingPay(state,undefined,undefined,undefined,inPeriod).rows) {
    workerSources(row.instructorId).teaching.push({
      classId:row.classId,totalCents:row.totalCents,ruleId:row.ruleId,
      attendedBookingIds:row.attendedBookingIds,adjustmentIds:row.adjustments.map(a => a.id),
    })
  }
  for (const shift of approvedHours(state)) {
    if (inPeriod(shift.startAt)) workerSources(clockWorker(shift.personId,shift.employeeId)).clock.push({
      approvalId:shift.id,shiftId:shift.shiftId,minutes:shift.minutes,
    })
  }
  const rows = [...rollups.keys()].sort().map(workerId => {
    const worker = workers.get(workerId)!, sources = rollups.get(workerId)!
    const amounts = sources.teaching.map(row => row.totalCents)
    return {
      ...worker, ...sources,
      teachingCompensationCents: amounts.every(amount => amount !== null) ? sumCents(amounts) : null,
      approvedClockMinutes: sources.clock.reduce((sum,shift) => sum + shift.minutes,0),
    }
  })
  const basis = {from,to,timeZone,currency:'USD' as const,rows}
  const classificationVersions = rows.map(row => state.records.get(workerKey(row.workerId))?.data.revision ?? null)
  const fingerprint = sha256(JSON.stringify({basis,classificationVersions}))
  const ready = rows.length > 0 && rows.every(row => row.classification !== null && row.teachingCompensationCents !== null)
  const prior = state.records.get(periodKey(from,to))?.data
  const approval = ready && prior?.fingerprint === fingerprint ? prior : null
  return {...basis,fingerprint,ready,approval,changed: !!prior && !approval}
}

export function approvePayrollPeriod(tx: Transaction, input: Record<string, unknown>) {
  const report = payrollReport(tx.state,tx.who,{from:input.from,to:input.to})
  insist(input.fingerprint === report.fingerprint,'payroll_preview_changed',409)
  insist(report.ready,'payroll_preview_incomplete',409)
  if (report.approval) return report.approval
  const {from,to,timeZone,fingerprint} = report
  const saved = {id:periodKey(from,to),from,to,timeZone,fingerprint,approvedAt:now(),approvedBy:tx.who.id}
  tx.put('payrollPeriodApproval',saved)
  return saved
}
