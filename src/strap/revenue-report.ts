import { insist, list, type Actor, type State, type RecordData } from './domain/types'
import { nativeRecurringAgreements } from './retention-churn'
import { hasStaffRight } from './domain/staff-rights'
import { locations } from './domain/locations'
import { countsCredits } from './domain/entitlements'
import { localDate } from './zone'
import { ledgerLocation, renewalInvoiceLocation, renewalPackLocations, zoneOfLocation } from './location-scope'

type Row = RecordData
export const reportPlan = (pack: Row) => `${pack.entitlement?.kind ?? 'credits'}: ${pack.entitlement?.name ?? 'Unnamed'}`
const feeReasons = new Set(['late_cancel_fee','no_show_fee','late_move_fee','fee_reversal'])
const sum = (rows: Row[]) => rows.reduce((total,row) => total + row.amountCents,0)
const agingBands = [
  {label:'1–30 days',through:30}, {label:'31–60 days',through:60},
  {label:'61–90 days',through:90}, {label:'91+ days',through:Infinity}
]
const canReadRevenueAt = (state: State, who: Actor, personId: string, locationId: string | null) =>
  who.role === 'owner' && who.isOwner || (locationId !== null && (who.staffAccess
    ? hasStaffRight(state,who,'exports',personId,locationId)
    : who.role === 'finance' || who.role === 'manager' && who.locationIds?.includes(locationId)))

/** Read invoice and allocation evidence from one authorized studio snapshot. */
export function renewalInvoiceSources(state: State, who: Actor) {
  const places = locations(state), erased = new Set(state.people.filter(p => p.erasedAt).map(p => p.id))
  const ledger = {classes:list(state,'class'),bookings:list(state,'booking'),packs:list(state,'pack'),charges:list(state,'charge'),renewalLocations:renewalPackLocations(state)}
  const byCharge = (rows: Row[], key: string) => {
    const grouped = new Map<string,Row[]>()
    for (const row of rows) {
      if (!row[key]) continue
      const group = grouped.get(row[key])
      if (group) group.push(row)
      else grouped.set(row[key],[row])
    }
    return grouped
  }
  const allocations = byCharge(list(state,'contractPrepayment'),'chargeId')
  const adjustments = byCharge(ledger.charges,'reversesChargeId')
  const data = (id: string, kind: string) => {
    const entry = state.records.get(id)
    return entry?.kind === kind ? entry.data : undefined
  }
  return list(state,'recurringInvoice').flatMap(invoice => {
    if (invoice.status !== 'open' || erased.has(invoice.personId)) return []
    const terms = data(invoice.recurringTermsId,'recurringTerms')
    const pack = data(invoice.packId,'pack')
    const charge = data(invoice.chargeId,'charge')
    if (!charge || charge.personId !== invoice.personId || charge.packId !== invoice.packId || terms?.erased) return []
    const locationId = renewalInvoiceLocation(state,invoice)
    if (!canReadRevenueAt(state,who,invoice.personId,locationId)) return []
    const timeZone = terms?.timeZone ?? places.find(l => l.id === locationId)?.timeZone ?? 'UTC'
    const receipts = (allocations.get(charge.id) ?? []).flatMap(allocation => {
      const payment = data(allocation.paymentId,'payment')
      if (!payment || payment.amountCents <= 0 || allocation.packId !== invoice.packId || allocation.personId !== invoice.personId) return []
      const visible = !erased.has(payment.personId) && canReadRevenueAt(state,who,payment.personId,ledgerLocation(payment,ledger))
      return [{id:allocation.id,amountCents:allocation.amountCents,createdAt:allocation.createdAt,paymentAt:payment.createdAt,
        record:{id:allocation.id,invoiceId:invoice.id,chargeId:charge.id,packId:invoice.packId,amountCents:allocation.amountCents,
          createdAt:allocation.createdAt,reference:visible ? allocation.reference : null,
          payment:visible ? {id:payment.id,personId:payment.personId,amountCents:payment.amountCents,createdAt:payment.createdAt,reference:payment.reference ?? null} : null}}]
    })
    const credits = (adjustments.get(charge.id) ?? []).filter(row => row.personId === invoice.personId && row.amountCents < 0)
      .map(({id,amountCents,createdAt,reason}) => ({id,amountCents,createdAt,reason}))
    const {id,personId,packId,previousPackId,recurringTermsId,dueAt,termEndAt,amountCents,priceDisclosureId,chargeId,status,collection,createdAt} = invoice
    return [{invoice:{id,personId,packId,previousPackId,recurringTermsId,dueAt,termEndAt,amountCents,priceDisclosureId,chargeId,status,collection,createdAt},locationId,timeZone,plan:pack ? reportPlan(pack) : terms ? reportPlan(terms) : 'Unallocated',receipts,credits}]
  })
}

/** Reporting facts only: no consent tokens, private proposal basis or provider connection travels. */
export function recurringRevenueSources(state: State, who: Actor): Row[] {
  const sources: Row[] = [], places = locations(state)
  for (const {terms,pack,cancellation,endedAt} of nativeRecurringAgreements(state)) {
    if (terms.erased || state.people.some(p => p.id === terms.personId && p.erasedAt)) continue
    const locationId = terms.locationId ?? pack?.locationId ?? null
    if (!canReadRevenueAt(state,who,terms.personId,locationId)) continue
    const timeZone = places.find(l => l.id === locationId)?.timeZone ?? terms.timeZone ?? 'UTC'
    const facts = (row: Row, keys: string[]) => Object.fromEntries(keys.map(key => [key,row[key] ?? null]))
    const agreement = facts(terms,['id','personId','packId','acceptedAt','acceptedBy','stoppedAt','stoppedBy','status','intervalMonths','amountCents','entitlement','accessEndedAt'])
    const metrics: Record<string,string> = {'recurring-start':'recurringStarts','recurring-stop':'recurringStops','recurring-end':'recurringEndings','membership-cancellation':'membershipCancellations'}
    const append = (kind: string, at: string | null, sourceId: string, record: Record<string,any>) => {
      if (at) sources.push({id:kind+':'+sourceId,sourceId,kind,metric:metrics[kind],eventCount:1,at,locationId,timeZone,personId:terms.personId,packId:terms.packId,agreementId:terms.id,
        cancellationId:cancellation?.id ?? null,plan:reportPlan(terms),amountCents:null,record})
    }
    append('recurring-start',terms.acceptedAt,terms.id,agreement)
    append('recurring-stop',terms.stoppedAt ?? terms.stop?.at ?? null,terms.id,{...agreement,stop:terms.stop ? facts(terms.stop,['at','effectiveAt','accessEndsAt','actorId','channel']) : null})
    append('recurring-end',endedAt,terms.id,{...agreement,endedAt,cancellationId:cancellation?.id ?? null})
    if (cancellation) append('membership-cancellation',cancellation.effectiveAt,cancellation.id,
      facts(cancellation,['id','personId','packId','termsId','status','confirmedAt','terminatedBy','effectiveAt','appliedAt','reasonCode','reasonLabel','statementId']))
  }
  return sources
}

export const revenueDefinitions = [
  'Native recurring starts count personally accepted agreement identities at acceptedAt, not pack creation, renewal packs or previews. Invoice stops count accepted agreements at stoppedAt, even when access continues. Agreement endings count the effective access-end instant, not the stop request. Applied membership cancellations count applied native cancellation identities at effectiveAt, never previews, scheduled or withdrawn cancellations. These are agreement events, not unique lost members; retained or replacement agreements may preserve membership. Unique member churn remains the separate retention report.',
  'Recurring event location comes only from the agreement or its original retained sale pack. Missing historical locations stay Unattributed and never inherit the current studio label. Inclusive date filters use that recorded location’s time zone, or the agreement’s retained time zone when unattributed. Plan filters use the accepted agreement’s entitlement. Source IDs distinguish start, stop, ending and applied cancellation even when they refer to the same agreement. Each recurring CSV source carries its metric and an eventCount of one; summing those counts reproduces the selected totals. Reporting facts omit consent tokens and provider connection details.',
  'Gift card funding is a liability charge and an actual cash or external receipt. Gift redemption is a noncash payment against the retail sale; restoring a redemption returns value to that card, never a cash refund. Both retain distinct source kinds and do not inflate cash collections or gross sales.',
  'Amounts are exact USD cents. Event dates use the studio time zone with inclusive date bounds. Gross sales sum positive non-fee charges; sales credits are negative non-fee charges; net sales is their signed sum. Fees are signed attendance and late-move assessments including reversals, not processor costs. Total assessed is net sales plus fees.',
  'Collections are positive external receipts; refunds are the magnitude of negative external payments; net collections is their signed sum. A charge credit is not a cash refund. No processor collection, ACH return or provider verification is claimed. Unallocated receipts stay Unallocated when filtering by plan; they are never apportioned across packs.',
  'New plans counts packs created in the period, including explicitly accepted renewals, not people or drafts. Active members is a current snapshot of active member identities with an unexpired pack and available credits or period/unlimited entitlement; it is independent of the event date window. Booking cancellations count retained cancel action identities even after restoration, not membership churn.',
  'Overdue renewal invoices show the current unpaid amount after linked charge credits and explicitly allocated receipts. Paid, void and due-today invoices are excluded. Date filters select inclusive invoice due dates on the agreement’s clock. Calendar days past due are measured as of the current date on that clock, regardless of the selected period. Location follows the recorded invoice, charge, renewal pack or original agreement sale; missing locations stay Unattributed. Receipt allocations reduce only the linked invoice, including when recorded outside the selected period.',
  'Outstanding balances sum positive member balances across all time and plans; member credit sums the magnitude of negative balances separately. Both are unavailable under a plan filter because receipts can be unallocated. Historical active-member trends, ACH returns and processor fees remain unavailable. Each ledger charge, receipt and plan belongs to one location: the one named on it, else its class, else the pack’s sale location, else the original location. A ledger source’s date is its own location’s local date; the report’s time zone is the original location’s. Filtering by location narrows ledger totals, balances and active-member counts to that location. Balances are a member’s balance from that location’s rows when filtered.'
]

/** RPT-001: all totals are projections of retained public ledger records. */
export function revenueReport(s: any, query: URLSearchParams) {
  const generatedAt = new Date().toISOString(), timeZone = s.studio?.timeZone ?? 'UTC', places: Row[] = s.locations ?? []
  const wanted = query.get('location')?.trim().toLowerCase(), chosen = wanted ? places.find(l => l.id.toLowerCase() === wanted || l.name.trim().toLowerCase() === wanted) : undefined
  const unattributed = wanted === 'unattributed'
  const unknown = !!wanted && !unattributed && !chosen && !(!places.length && wanted === (s.studio?.location ?? 'Studio').trim().toLowerCase())
  const location = unattributed ? 'Unattributed' : chosen?.name ?? (unknown ? query.get('location')!.trim() : wanted ? (s.studio?.location ?? 'Studio') : places.length > 1 ? 'All locations' : places[0]?.name ?? s.studio?.location ?? 'Studio')
  const ledger = {classes:s.classes,bookings:s.bookings,packs:s.packs,charges:s.charges,renewalLocations:s.renewalLocations}, place = (row: Row) => ledgerLocation(row,ledger)
  for (const name of ['from','to']) {
    const value = query.get(name)
    insist(!value || (/^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value),'invalid_report_date')
  }
  insist(!query.get('from') || !query.get('to') || query.get('from')! <= query.get('to')!,'invalid_report_range')
  const byId = (rows: Row[], id: string) => rows.find(row => row.id === id)
  const packFor = (row: Row): Row | undefined => {
    const charge = row.chargeId ? byId(s.charges,row.chargeId) : row.reversesChargeId ? byId(s.charges,row.reversesChargeId) : row
    const packId = row.packId ?? charge?.packId ?? byId(s.bookings,row.bookingId ?? charge?.bookingId)?.packId
    return byId(s.packs,packId)
  }
  const matchesPlan = (pack?: Row) => !query.get('plan') || (pack ? reportPlan(pack) : 'Unallocated') === query.get('plan')
  const matchesLocation = (row: Row) => !unknown && (unattributed ? place(row) === null : !chosen || place(row) === chosen.id)
  const inPeriod = (at: string, zone = timeZone) => {
    const date = localDate(at,zone)
    return at <= generatedAt && (!query.get('from') || date >= query.get('from')!) && (!query.get('to') || date <= query.get('to')!)
  }
  const sources: Row[] = []
  const append = (row: Row,kind: string,at: string,amountCents: number | null,pack?: Row) => {
    const locationId = place(row), zone = zoneOfLocation(places,locationId,timeZone)
    if (matchesLocation(row) && matchesPlan(pack) && inPeriod(at,zone)) sources.push({id:row.id,kind,at,date:localDate(at,zone),locationId,timeZone:zone,personId:row.personId,packId:pack?.id ?? null,plan:pack ? reportPlan(pack) : 'Unallocated',amountCents,
      record:row,sourceUrl:`/app/revenue?sourceId=${encodeURIComponent(row.id)}#source-record`,memberUrl:`/app/people?person=${encodeURIComponent(row.personId)}#person`})
  }
  for (const row of s.charges) append(row,row.reason==='gift_card_issue' ? 'gift-liability' : feeReasons.has(row.reason) ? 'fee' : 'sale',row.createdAt,row.amountCents,packFor(row))
  for (const row of s.payments) append(row,row.reason==='gift_card_redemption' ? 'gift-redemption' : row.amountCents < 0 ? 'refund' : 'receipt',row.createdAt,row.amountCents,packFor(row))
  for (const row of s.packs) append(row,'new-plan',row.createdAt,null,row)
  for (const row of s.bookingActions.filter((row: Row) => row.action === 'cancel')) append(row,'booking-cancellation',row.at,null,packFor(row))
  for (const event of s.recurringRevenueSources ?? []) {
    if (!unknown && (unattributed ? event.locationId === null : !chosen || event.locationId === chosen.id) && (!query.get('plan') || event.plan === query.get('plan')) && inPeriod(event.at,event.timeZone)) {
      sources.push({...event,date:localDate(event.at,event.timeZone),sourceUrl:`/app/revenue?${new URLSearchParams({...Object.fromEntries(query),sourceId:event.id})}#source-record`,memberUrl:`/app/people?person=${encodeURIComponent(event.personId)}#person`})
    }
  }
  const agingBuckets = agingBands.map(({label}) => ({label,invoiceCount:0,overdueCents:0}))
  const agingSources: Row[] = []
  const renewalInvoices: ReturnType<typeof renewalInvoiceSources> = s.renewalInvoiceSources
  const agingUrl = (sourceId: string) => {
    const filters = new URLSearchParams(query)
    filters.set('sourceId',sourceId)
    return `/app/revenue?${filters}#source-record`
  }
  for (const {invoice,locationId,timeZone:zone,plan,receipts,credits} of renewalInvoices) {
    if (unknown || (unattributed ? locationId !== null : chosen && locationId !== chosen.id) || query.get('plan') && query.get('plan') !== plan) continue
    if (invoice.createdAt > generatedAt || !inPeriod(invoice.dueAt,zone)) continue
    const date = localDate(invoice.dueAt,zone), daysPastDue = (Date.parse(localDate(generatedAt,zone)) - Date.parse(date)) / 86_400_000
    if (daysPastDue <= 0) continue
    const applied = receipts.filter(row => row.createdAt <= generatedAt && row.paymentAt <= generatedAt)
    const appliedCredits = credits.filter(row => row.createdAt <= generatedAt)
    const allocatedCents = sum(applied), creditedCents = 0 - sum(appliedCredits)
    const amountCents = invoice.amountCents - allocatedCents - creditedCents
    if (amountCents <= 0) continue
    const bucket = agingBuckets[agingBands.findIndex(band => daysPastDue <= band.through)]
    bucket.invoiceCount++
    bucket.overdueCents += amountCents
    const common = {invoiceId:invoice.id,chargeId:invoice.chargeId,at:invoice.dueAt,date,locationId,timeZone:zone,personId:invoice.personId,
      packId:invoice.packId,agreementId:invoice.recurringTermsId,plan,daysPastDue,agingBucket:bucket.label}
    agingSources.push({...common,id:invoice.id,kind:'overdue-invoice',metric:'overdueCents',amountCents,allocatedCents,creditedCents,
      invoicedCents:invoice.amountCents,sourceUrl:agingUrl(invoice.id),record:{...invoice,credits:appliedCredits}})
    for (const receipt of applied) {
      agingSources.push({...common,id:receipt.id,kind:'overdue-receipt',sourceId:receipt.record.payment?.id ?? null,
        amountCents:null,allocatedCents:receipt.amountCents,receiptReference:receipt.record.payment?.reference ?? null,sourceUrl:agingUrl(receipt.id),record:receipt.record})
    }
  }
  sources.push(...agingSources)
  sources.sort((a,b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const sales = sources.filter(row => row.kind === 'sale'), fees = sources.filter(row => row.kind === 'fee'), receipts = sources.filter(row => row.kind === 'receipt'), refunds = sources.filter(row => row.kind === 'refund')
  const rowsHere = [...s.charges,...s.payments].filter(matchesLocation)
  const balances: Row[] = unknown ? [] : chosen || unattributed ? [...new Set(rowsHere.map(r => r.personId))].sort().map(personId => ({personId,balanceCents:s.charges.filter((r: Row) => matchesLocation(r) && r.personId === personId).reduce((n: number,r: Row) => n+r.amountCents,0)-s.payments.filter((r: Row) => matchesLocation(r) && r.personId === personId).reduce((n: number,r: Row) => n+r.amountCents,0)})) : s.balances
  const balanceRows = !query.get('plan') ? balances.map((row: Row) => ({...row,sourceIds:rowsHere.filter((r: Row) => r.personId === row.personId).map((r: Row) => r.id)})) : []
  const activePacks = s.packs.filter((pack: Row) => matchesLocation(pack) && matchesPlan(pack) && pack.createdAt <= generatedAt && pack.expiresAt > generatedAt && (!countsCredits(pack) || pack.remaining > 0))
  const activeMemberIds = s.people.filter((p: Row) => p.role === 'member' && p.active && activePacks.some((pack: Row) => pack.personId === p.id)).map((p: Row) => p.id)
  const totals = {grossSalesCents:sum(sales.filter(row => row.amountCents > 0)),salesCreditsCents:sum(sales.filter(row => row.amountCents < 0)),netSalesCents:sum(sales),feesCents:sum(fees),assessedCents:sum(sales)+sum(fees),
    collectionsCents:sum(receipts),refundsCents:0-sum(refunds),netCollectionsCents:sum(receipts)+sum(refunds),newPlans:sources.filter(row => row.kind === 'new-plan').length,bookingCancellations:sources.filter(row => row.kind === 'booking-cancellation').length,activeMembers:activeMemberIds.length,
    outstandingCents:query.get('plan') ? null : balanceRows.reduce((n: number,row: Row) => n+Math.max(0,row.balanceCents),0),memberCreditCents:query.get('plan') ? null : balanceRows.reduce((n: number,row: Row) => n+Math.max(0,-row.balanceCents),0),overdueCents:agingBuckets.reduce((total,bucket) => total + bucket.overdueCents,0),recurringStarts:sources.filter(row => row.kind === 'recurring-start').length,recurringStops:sources.filter(row => row.kind === 'recurring-stop').length,recurringEndings:sources.filter(row => row.kind === 'recurring-end').length,membershipCancellations:sources.filter(row => row.kind === 'membership-cancellation').length,returnedAchCents:null,processorFeesCents:null}
  const locationTotals = (places.length > 1 && !chosen && !unattributed ? [...places,...(sources.some(row => row.locationId === null) ? [{id:null,name:'Unattributed',timeZone:null}] : [])] : []).map(l => {
    const mine = sources.filter(row => row.locationId === l.id), kinds = (kind: string) => mine.filter(row => row.kind === kind)
    return {locationId:l.id,name:l.name,timeZone:l.timeZone,netSalesCents:sum(kinds('sale')),feesCents:sum(kinds('fee')),collectionsCents:sum(kinds('receipt')),refundsCents:0-sum(kinds('refund')),overdueCents:sum(kinds('overdue-invoice')),newPlans:kinds('new-plan').length,recurringStarts:kinds('recurring-start').length,recurringStops:kinds('recurring-stop').length,recurringEndings:kinds('recurring-end').length,membershipCancellations:kinds('membership-cancellation').length}
  })
  return {generatedAt,timeZone,location,locationId:chosen?.id ?? null,locations:places.map(l => ({id:l.id,name:l.name})),locationTotals,plans:[...new Set([...s.packs.map(reportPlan),...(s.recurringRevenueSources ?? []).map((row: Row) => row.plan),...renewalInvoices.map(row => row.plan)])].filter(plan => plan !== 'Unallocated').sort(),totals,agingBuckets,activeMemberIds,balanceRows,sources,selectedSource:query.get('sourceId') ? sources.find(row => row.id === query.get('sourceId')) ?? null : null,definitions:revenueDefinitions}
}
