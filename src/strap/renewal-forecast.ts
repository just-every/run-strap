import { recurringConnectionCurrent, recurringFreezeAtDue, recurringInvoicePrice, recurringInvoiceSourceIssue, recurringInvoiceTermEnd, type BillingConnection } from './domain/contract-billing'
import { locationOf, locations } from './domain/locations'
import { hasStaffRight } from './domain/staff-rights'
import { insist, list, now, type Actor, type State } from './domain/types'
import { reportPlan } from './revenue-report'
import { localDate } from './zone'

export function canReadRenewalForecast(state: State, who: Actor) {
  return (who.role === 'owner' && who.isOwner) || (who.role === 'finance' && (!who.staffAccess || hasStaffRight(state,who,'exports')))
}

/** BILL-013: one next invoice per accepted native agreement, derived without running billing. */
export function renewalForecast(state: State, who: Actor, connection: BillingConnection | null, origin: string, query: URLSearchParams) {
  insist(canReadRenewalForecast(state,who),'finance_report_required',403)
  const generatedAt = now()
  const filters = {
    from: query.get('from') || null, to: query.get('to') || null,
    location: query.get('location') || null, plan: query.get('plan') || null,
  }
  for (const date of [filters.from,filters.to]) {
    insist(!date || (/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date),'invalid_report_date')
  }
  insist(!filters.from || !filters.to || filters.from <= filters.to,'invalid_report_range')
  const placeNames = new Map(locations(state).map(place => [place.id,place.name]))
  const people = new Map(state.people.map(person => [person.id,person]))
  const candidates = list(state,'recurringTerms').flatMap(terms => {
    const dueAt: string = terms.nextRenewalAt
    const person = people.get(terms.personId)
    if (!terms.acceptedAt || !terms.acceptedBy || terms.erased || !person || person.erasedAt || !dueAt) return []

    const cancellation = state.records.get(terms.cancellationId)?.data
    const canceled = cancellation?.termsId === terms.id && ['scheduled','applied'].includes(cancellation.status)
    const timeZone: string = terms.timeZone
    const date = localDate(dueAt,timeZone)
    if (canceled && date < localDate(generatedAt,timeZone)) return []
    if (!canceled && !['active','needs_review','needs_reconnection'].includes(terms.status)) return []
    if (state.records.has(`invoice:${terms.id}:${dueAt}`)) return []

    const currentPack = state.records.get(terms.currentPackId)
    const pack = currentPack?.kind === 'pack' ? currentPack.data : null
    const soldPack = state.records.get(terms.packId)
    const locationId: string = terms.locationId ?? (soldPack?.kind === 'pack' ? locationOf(soldPack.data) : 'unattributed')
    if (who.staffAccess && !hasStaffRight(state,who,'exports',person.id,locationId)) return []

    const price = recurringInvoicePrice(state,terms,terms.currentPackId)
    let status = 'scheduled'
    if (canceled) status = 'canceled'
    else if (terms.status === 'needs_reconnection' || !recurringConnectionCurrent(terms,connection,origin)) status = 'needs_reconnection'
    else if (terms.status === 'needs_review') status = 'needs_review'
    else if (recurringFreezeAtDue(state,terms)) status = 'suspended'
    else if (!pack || !price || recurringInvoiceSourceIssue(state,terms,pack) ||
      (dueAt <= generatedAt && recurringInvoiceTermEnd(terms) <= generatedAt)) status = 'needs_review'

    return [{
      agreementId: terms.id as string, personId: person.id, member: person.name,
      locationId, location: placeNames.get(locationId) ?? (locationId === 'unattributed' ? 'Unattributed' : locationId === 'studio' ? 'Original studio' : 'Former location'),
      plan: reportPlan(terms), date, dueAt, timeZone,
      status, amountCents: (price?.amountCents ?? null) as number | null,
      terminationDate: canceled ? localDate(cancellation.effectiveAt,timeZone) : null,
    }]
  })
  const rows = candidates.filter(row => (!filters.from || row.date >= filters.from) && (!filters.to || row.date <= filters.to)
    && (!filters.location || row.locationId === filters.location) && (!filters.plan || row.plan === filters.plan))
    .sort((a,b) => a.date.localeCompare(b.date) || a.dueAt.localeCompare(b.dueAt) || a.agreementId.localeCompare(b.agreementId))
  const daily = new Map<string,{date: string; invoiceCount: number; expectedCents: number}>()
  const totals = {invoiceCount:0,expectedCents:0}
  for (const row of rows) {
    const day = daily.get(row.date) ?? {date:row.date,invoiceCount:0,expectedCents:0}
    daily.set(row.date,day)
    if (row.status !== 'scheduled' || row.amountCents === null) continue
    day.invoiceCount++
    day.expectedCents += row.amountCents
    totals.invoiceCount++
    totals.expectedCents += row.amountCents
  }
  return {
    generatedAt, filters, rows, totals, dailyTotals:[...daily.values()],
    locations:[...new Map(candidates.map(row => [row.locationId,{id:row.locationId,name:row.location}])).values()].sort((a,b) => a.name.localeCompare(b.name)),
    plans:[...new Set(candidates.map(row => row.plan))].sort(),
  }
}
