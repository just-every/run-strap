import type { renewalForecast } from '../renewal-forecast'
import { money } from './format'
import { body, cell, emptyLine, field, h, panel, select, statusPill, table } from './shared'

export function renewalForecastPage(report: ReturnType<typeof renewalForecast>) {
  const {filters,rows,totals,dailyTotals,locations,plans} = report
  const path = '/app/renewal-forecast'
  const form = `<form method="get" class="form" action="${path}">
    ${field('from','From date',filters.from,'date')}${field('to','Through date',filters.to,'date')}
    ${select('location','Location',[['','All locations'],...locations.map(place => [place.id,place.name] as [string,string])],filters.location ?? '', '')}
    ${select('plan','Plan',[['','All plans'],...plans.map(plan => [plan,plan] as [string,string])],filters.plan ?? '', '')}
    <button class="btn" type="submit">Apply filters</button><a href="${path}">Clear filters</a></form>`
  const daily = dailyTotals.map(day => `<tr>${cell('Date',h(day.date))}${cell('Expected invoices',String(day.invoiceCount))}${cell('Expected amount',money(day.expectedCents))}</tr>`).join('')
  const invoices = rows.map(row => `<tr data-agreement-id="${h(row.agreementId)}">
    ${cell('Invoice date',`<time datetime="${h(row.date)}">${h(row.date)}</time><br><small>${h(row.timeZone)}</small>`)}
    ${cell('Member',h(row.member))}${cell('Plan',h(row.plan))}${cell('Location',h(row.location))}
    ${cell('Amount',row.amountCents === null ? 'Under review' : money(row.amountCents))}
    ${cell('Status',statusPill(row.status) + (row.terminationDate ? `<br><small>Ends ${h(row.terminationDate)}</small>` : ''))}</tr>`).join('')
  return `<div class="page single"><div class="page-main"><div class="page-title"><h1>Renewal invoice forecast</h1></div>
    <p>See the next studio-balance invoice on each accepted agreement in its billing time zone. Only scheduled invoices count toward expected totals.</p>
    ${panel('Filters',body(form))}
    ${panel('Daily totals',body(`<p><strong>${money(totals.expectedCents)}</strong> expected across ${totals.invoiceCount} scheduled ${totals.invoiceCount === 1 ? 'invoice' : 'invoices'}.</p>`
       + (daily ? `<div class="table-wrap">${table(['Date','Expected invoices','Expected amount'],daily)}</div>` : '')))}
    ${panel('Upcoming invoices',invoices ? `<div class="table-wrap">${table(['Invoice date','Member','Plan','Location','Amount','Status'],invoices)}</div>`
      : body(emptyLine('No upcoming invoices match these filters.')))}
    </div></div>`
}
