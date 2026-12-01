import { localDate } from './zone'
import { studioSettings } from './domain/studio'
import { humanOwner, insist, list, now, type Actor, type RecordData, type State } from './domain/types'

export const leadReportDefinitions = [
  'Acquisition means the first retained inquiry for each member, ordered by creation instant then ID. Its owner-recorded source is retained with that inquiry; absent sources stay unknown. Later inquiries and their events remain linked but do not count the member or visits again.',
  'Recorded intro bookings and external membership outcomes come only from retained lead events. An intro booking is not an intro purchase. An external membership outcome is not a native membership conversion, collected payment or permission to contact.',
  'Visits are current corrected attended bookings in confirmed status, with class start at or after the first retained inquiry and at or before this report instant. Two or more visits mean repeat attendance. Future check-ins, no-shows, excused and canceled bookings do not count. Corrections can reduce these counts without deleting the recorded pipeline history.',
  'Incomplete follow-up means a current inquiry that is neither membership nor lost; overdue means its recorded due instant is before the report instant. Lost is an owner-recorded pipeline outcome, not an inferred membership lapse. Source filters use the exact recorded source after trimming.',
  'Intro purchases are confirmed sales since the first inquiry. A confirmed membership conversion is a purchased membership offer linked to that intro or a non-void first recurring invoice directly following its pack. Accepted recurring terms awaiting an invoice are shown separately. An intro has lapsed once it expires without a conversion or an accepted agreement awaiting its first invoice.',
  'Billed is the original amount on the linked intro and conversion charges. Collected is the gross amount of external receipts explicitly allocated to those charges. Unallocated receipts, gift tender, refunds and later renewal invoices are outside these totals. Campaign spending and campaign-attributed revenue are unavailable.'
]

const revenueUrl = (id: string) => '/app/revenue?sourceId='+encodeURIComponent(id)+'#source-record'
const sumCents = (records: {amountCents: number}[]) => records.reduce((sum,record) => sum+record.amountCents,0)
type IntroStatus = 'active' | 'awaiting-invoice' | 'lapsed' | 'converted'

function introEvidence(state: State, asOf: string) {
  const sales = list(state,'introSale').filter(sale => sale.createdAt <= asOf)
  const offers = list(state,'nurtureOffer').filter(offer => offer.status === 'purchased' && offer.purchasedAt <= asOf)
  const invoices = list(state,'recurringInvoice').filter(invoice => invoice.createdAt <= asOf && invoice.status !== 'void')
  const terms = list(state,'recurringTerms').filter(terms => terms.acceptedAt <= asOf)
  const allocations = list(state,'contractPrepayment').filter(allocation => allocation.createdAt <= asOf)
  const ledger = (charge: RecordData) => {
    const receipts = allocations.filter(allocation => {
      const payment = state.records.get(allocation.paymentId)
      return allocation.chargeId === charge.id && allocation.packId === charge.packId
        && payment?.kind === 'payment' && payment.data.amountCents > 0 && payment.data.reason !== 'gift_card_redemption'
        && payment.data.createdAt <= asOf
    }).map(allocation => ({allocationId:allocation.id,paymentId:allocation.paymentId,
      amountCents:Number(allocation.amountCents),url:revenueUrl(allocation.paymentId)}))
    return {chargeId:charge.id,billedCents:Number(charge.amountCents),collectedCents:sumCents(receipts),
      chargeUrl:revenueUrl(charge.id),receipts}
  }
  const introCharges = list(state,'charge').filter(charge => charge.introSaleId && charge.createdAt <= asOf)
  const chargeFor = (id: string, packId: string) => {
    const charge = state.records.get(id)
    return charge?.kind === 'charge' && charge.data.packId === packId && charge.data.createdAt <= asOf ? ledger(charge.data) : null
  }
  return (personId: string, acquiredAt: string) => sales.filter(sale => sale.personId === personId && sale.createdAt >= acquiredAt).map(sale => {
    const introCharge = introCharges.find(charge => charge.introSaleId === sale.id && charge.packId === sale.packId)
    const finite = offers.filter(offer => offer.introSaleId === sale.id && offer.personId === sale.personId)
      .map(offer => ({kind:'finite-membership',id:offer.id,packId:offer.packId,confirmedAt:offer.purchasedAt,
        url:'/app/leads#nurture-'+encodeURIComponent(offer.id),ledger:chargeFor('membership-charge:'+offer.id,offer.packId)}))
    const agreements = terms.filter(term => term.packId === sale.packId && term.personId === sale.personId)
    const recurring = invoices.filter(invoice => invoice.previousPackId === sale.packId && invoice.personId === sale.personId
      && agreements.some(term => term.id === invoice.recurringTermsId))
      .map(invoice => ({kind:'recurring-invoice',id:invoice.id,packId:invoice.packId,confirmedAt:invoice.createdAt,
        url:'/app/packs#invoice-'+encodeURIComponent(invoice.id),ledger:chargeFor(invoice.chargeId,invoice.packId)}))
    const conversions = [...finite,...recurring]
    const pending = agreements.find(term => ['active','needs_review','needs_reconnection'].includes(term.status))
    const status: IntroStatus = conversions.length ? 'converted' : pending ? 'awaiting-invoice' : sale.expiresAt <= asOf ? 'lapsed' : 'active'
    return {id:sale.id,personId:sale.personId,packId:sale.packId,name:String(sale.offerName),purchasedAt:sale.createdAt,expiresAt:sale.expiresAt,
      url:'/app/packs?person='+encodeURIComponent(sale.personId)+'#intro-sale-'+encodeURIComponent(sale.id),
      ledger:introCharge ? ledger(introCharge) : null,conversions,
      status,
      agreement:pending && !conversions.length ? {id:pending.id,url:'/app/packs#recurring-'+encodeURIComponent(pending.id)} : null}
  })
}

export function leadReport(state: State, who: Actor, query: URLSearchParams) {
  humanOwner(who)
  const source = query.get('funnelSource')?.trim() || null
  insist(source === null || source.length <= 100,'invalid_lead_source')
  const asOf = now(), leads = list(state,'lead').sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  const events = list(state,'leadEvent'), bookings = list(state,'booking')
  const salesFor = introEvidence(state,asOf)
  const people = [...new Set(leads.map(lead => lead.personId))]
  const rows = people.flatMap(personId => {
    const own = leads.filter(lead => lead.personId === personId), first = own[0]
    const acquisitionSource = first.source ?? null
    if (source !== null && source !== acquisitionSource) return []
    const history = events.filter(event => own.some(lead => lead.id === event.leadId))
    const intro = history.filter(event => event.toStage === 'intro-booked' && event.fromStage !== 'intro-booked')
    const external = history.filter(event => event.toStage === 'membership' && event.fromStage !== 'membership')
    const visits = bookings.filter(booking => {
      const start = state.records.get(booking.classId)?.data.start
      return booking.personId === personId && booking.status === 'booked' && booking.attendance === 'attended'
        && typeof start === 'string' && start >= first.createdAt && start <= asOf
    })
    const incomplete = own.filter(lead => !['membership','lost'].includes(lead.stage))
    const introSales = salesFor(personId,first.createdAt)
    const ledger = introSales.flatMap(sale => [sale.ledger,...sale.conversions.map(conversion => conversion.ledger)])
    const billedCents = ledger.reduce((sum,record) => sum+(record?.billedCents ?? 0),0)
    const collectedCents = ledger.reduce((sum,record) => sum+(record?.collectedCents ?? 0),0)
    return [{personId,member:state.people.find(person => person.id === personId)?.name ?? 'Unavailable member',
      source:acquisitionSource,acquiredAt:first.createdAt,acquisitionLeadId:first.id,leadIds:own.map(lead => lead.id),
      eventIds:history.map(event => event.id),introBookingEventIds:intro.map(event => event.id),
      introBookingIds:[...new Set(intro.map(event => event.after.bookingId))],externalOutcomeEventIds:external.map(event => event.id),
      introSales,billedCents,collectedCents,
      attendedBookingIds:visits.map(booking => booking.id),attendedVisits:visits.length,repeatAttendance:visits.length >= 2,
      incompleteLeadIds:incomplete.map(lead => lead.id),overdueLeadIds:incomplete.filter(lead => lead.dueAt < asOf).map(lead => lead.id),
      lostLeadIds:own.filter(lead => lead.stage === 'lost').map(lead => lead.id),
      leadUrl:'/app/leads?lead='+encodeURIComponent(first.id)+'#lead',
      visitUrls:visits.map(booking => '/app?day='+localDate(state.records.get(booking.classId)!.data.start,studioSettings(state)?.timeZone ?? 'UTC')+'&class='+encodeURIComponent(booking.classId)+'#roster')}]
  })
  const summarize = (group: typeof rows) => ({members:group.length,inquiries:group.reduce((n,row) => n+row.leadIds.length,0),
    recordedIntroBookings:group.filter(row => row.introBookingEventIds.length > 0).length,
    introPurchases:group.reduce((n,row) => n+row.introSales.length,0),
    nativeMembershipConversions:group.filter(row => row.introSales.some(sale => sale.status === 'converted')).length,
    lapsedIntros:group.reduce((n,row) => n+row.introSales.filter(sale => sale.status === 'lapsed').length,0),
    billedCents:group.reduce((n,row) => n+row.billedCents,0),collectedCents:group.reduce((n,row) => n+row.collectedCents,0),
    firstVisits:group.filter(row => row.attendedVisits > 0).length,repeatAttendance:group.filter(row => row.repeatAttendance).length,
    externalOutcomes:group.filter(row => row.externalOutcomeEventIds.length > 0).length,
    incompleteFollowUps:group.reduce((n,row) => n+row.incompleteLeadIds.length,0),overdueFollowUps:group.reduce((n,row) => n+row.overdueLeadIds.length,0),
    lostInquiries:group.reduce((n,row) => n+row.lostLeadIds.length,0)})
  const sources = [...new Set(rows.map(row => row.source))].map(source => ({source,...summarize(rows.filter(row => row.source === source))}))
  return {asOf,filters:{source},rows,sources,totals:summarize(rows),definitions:leadReportDefinitions,
    unavailable:{campaignCostCents:null,attributedRevenueCents:null}}
}
