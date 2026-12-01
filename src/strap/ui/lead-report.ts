import type { leadReport } from '../lead-report'
import { money } from './format'
import { body, cell, field, h, panel, table } from './shared'

type IntroSale = ReturnType<typeof leadReport>['rows'][number]['introSales'][number]
const link = (url: string, label: string) => `<a href="${h(url)}">${h(label)}</a>`
const saleStatus = {active:'Intro active',converted:'Converted',lapsed:'Intro lapsed','awaiting-invoice':'Agreement accepted · awaiting first invoice'}

function ledgerEvidence(ledger: IntroSale['ledger']) {
  if (!ledger) return '<small>Charge record unavailable</small>'
  return `<small>${link(ledger.chargeUrl,money(ledger.billedCents)+' billed')} · ${money(ledger.collectedCents)} collected</small>`
    +ledger.receipts.map(receipt => `<small>${link(receipt.url,money(receipt.amountCents)+' allocated receipt')}</small>`).join('')
}

function saleEvidence(sale: IntroSale) {
  return `<p>${link(sale.url,sale.name)} · ${saleStatus[sale.status]}</p>`
    +ledgerEvidence(sale.ledger)
    +sale.conversions.map(conversion => `<p>${link(conversion.url,conversion.kind === 'recurring-invoice' ? 'First recurring invoice' : 'Confirmed membership offer')}</p>`
      +ledgerEvidence(conversion.ledger)).join('')
    +(sale.agreement ? '<p>'+link(sale.agreement.url,'Accepted invoice agreement')+'</p>' : '')
}

export function leadReportPanel(report: ReturnType<typeof leadReport>) {
  const sources = report.sources.map(row => '<tr>'+cell('Source',h(row.source ?? 'Unknown source'))
    +cell('Inquiries',`${row.members} members · ${row.inquiries} inquiries<small>${row.recordedIntroBookings} recorded intro bookings</small>`)
    +cell('Conversion',`${row.introPurchases} intro purchases · ${row.nativeMembershipConversions} converted members<small>${row.lapsedIntros} lapsed intros</small>`)
    +cell('Amounts',`${money(row.billedCents)} billed<small>${money(row.collectedCents)} collected</small>`)
    +cell('Attendance',`${row.firstVisits} first · ${row.repeatAttendance} repeat`)
    +cell('Outcomes',`${row.externalOutcomes} external · ${row.lostInquiries} lost<small>${row.incompleteFollowUps} follow-ups · ${row.overdueFollowUps} overdue</small>`)+'</tr>').join('')
  const rows = report.rows.map(row => `<tr data-funnel-member="${h(row.personId)}">`
    +cell('Member',`<a href="${h(row.leadUrl)}">${h(row.member)}</a><small>${h(row.source ?? 'Unknown source')}</small>`)
    +cell('Attendance',`${row.attendedVisits} attended${row.repeatAttendance ? ' · repeat attendance' : ''}`)
    +cell('Evidence',`${row.leadIds.map((id,i) => link('/app/leads?lead='+encodeURIComponent(id)+'#lead','Inquiry '+(i+1))).join(' · ')}${row.visitUrls.map((url,i) => ' · '+link(url,'Visit '+(i+1))).join('')}`)
    +cell('Intro sales',row.introSales.map(saleEvidence).join('') || 'No intro purchases')
    +cell('Follow-up',`${row.incompleteLeadIds.length} incomplete · ${row.overdueLeadIds.length} overdue`)
    +'</tr>').join('')
  return panel('Inquiry and conversion funnel',body(`<form class="form" method="get" action="/app/leads#lead-funnel">${field('funnelSource','Acquisition source',report.filters.source ?? '','text','maxlength="100"')}<button class="btn-quiet">Filter funnel</button></form>`)
    +`<div class="table-wrap">${table(['Source','Inquiries','Conversion','Amounts','Attendance','Outcomes'],sources || '<tr><td colspan="6">No inquiries match this source.</td></tr>')}</div>`
    +`<div class="table-wrap">${table(['Member','Attendance','Evidence','Intro sales','Follow-up'],rows || '<tr><td colspan="5">No member evidence in this view.</td></tr>')}</div>`
    +body(report.definitions.map(text => `<p>${h(text)}</p>`).join('')),{id:'lead-funnel'})
}
