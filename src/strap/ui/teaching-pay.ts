import { body, cell, emptyLine, field, form, h, hidden, owner, panel, person, rows, select, table, textarea } from './shared'
import { money, when } from './format'

const path = '/app/teaching-pay'
const modes: [string,string][] = [['flat-class','Per class'],['hourly','Per teaching hour'],['per-attendee','Per attendee'],['tiered','Marginal attendance tiers'],['per-appointment','Per taught private appointment']]

function ruleForm(s: any) {
  return form('pay.rule.save',path,
    select('instructorId','Instructor',[['','All instructors'],...rows(s,'people').filter(p=>p.role==='instructor').map(p=>[p.id,p.name] as [string,string])],'','')
    + field('service','Service (blank for all)','','text','maxlength="160"')
    + field('effectiveAt','Effective from (UTC)','','datetime-local','required step="1"')
    + select('mode','Calculation',modes,'flat-class')
    + field('rate','Rate in USD','0.00','text','inputmode="decimal" required')
    + textarea('tiers','Attendance tiers: inclusive limit, USD per attendee; * for the remainder','10, 5.00\n*, 3.00')
    + field('minimum','Guaranteed minimum in USD','0.00','text','inputmode="decimal" required')
    + select('cancellation','Canceled class pay',[['none','No pay'],['full','Normal calculated pay'],['flat','Fixed canceled-class pay']],'none')
    + field('cancellationAmount','Fixed canceled-class pay in USD','0.00','text','inputmode="decimal"')
    + field('substituteRate','Substitute flat class rate in USD (optional)','','text','inputmode="decimal"')
    + '<p class="meta">Rules are immutable. A new version applies only from its future effective instant. Instructor-specific rules take precedence over studio rules; service-specific rules take precedence within the same instructor scope. Hourly pay uses elapsed teaching time, rounded to cents. Tier rates apply only to attendees in each band.</p>',
    'Publish pay rule')
}

const rateText = (r: any): string => !r ? 'No applicable rule' : r.mode === 'tiered' ? r.tiers.map((t: any)=>`${t.upTo === null ? 'remaining' : 'through attendee '+t.upTo}: ${money(t.rateCents)} each`).join('; ') : `${money(r.rateCents)} ${({'flat-class':'per class',hourly:'per hour','per-attendee':'per attendee','per-appointment':'per appointment'} as Record<string,string>)[r.mode]}`
const durationText = (r: any) => r.calculation ? `${new Intl.NumberFormat('en-US',{maximumFractionDigits:2}).format(r.calculation.elapsedMinutes)} min` : 'Duration not calculated'
const cancellationText = (r: any) => r.cancellation.treatment === 'flat' ? money(r.cancellation.amountCents)+' for a canceled class' : r.cancellation.treatment === 'full' ? 'Normal pay for a canceled class' : 'No pay for a canceled class'

const commissionRate = (r: any) => r.mode === 'flat'
  ? money(r.amountPerUnitCents ?? r.amountCents) + ' per unit'
  : (r.basisPoints / 100) + '% of net sale'
const itemName = (item: any) => `${item.name} · ${item.variant}`

function commissionRules(s: any) {
  const skus = s.retail?.skus ?? [];
  const skuLabel = (sku: any) => `${itemName(sku)} (${sku.sku})`;
  const history = rows(s, 'commissionRules').sort((a,b) => b.effectiveAt.localeCompare(a.effectiveAt)).map(rule => {
    const sku = skus.find((sku: any) => sku.id === rule.skuId);
    return `<p><strong>${h(sku ? skuLabel(sku) : rule.skuId)}</strong><br>${h(commissionRate(rule))}<br>Effective ${when(s, rule.effectiveAt)}</p>`;
  }).join('');
  if (!skus.length) return '<p><a href="/app/retail">Add a retail item</a> to set a commission rate.</p>';
  return form('pay.commission.rule.save', path,
    select('skuId', 'Retail item', [['', 'Choose a retail item'], ...skus.map((sku: any) => [sku.id, skuLabel(sku)])], '')
    + field('effectiveAt', 'Commission effective from (UTC)', '', 'datetime-local', 'required step="1"')
    + select('mode', 'Commission calculation', [['flat', 'Flat USD per unit'], ['percentage', 'Percentage of net sale']], 'flat')
    + field('rate', 'Commission rate (USD or %)', '', 'text', 'required inputmode="decimal"')
    + '<p class="meta">Publish a rate for a future sale. Enter 0 to end earnings from the effective time.</p>',
    'Publish commission rule') + history;
}

export function teachingPayPage(s: any) {
  const pay = s.teachingPay, rules = rows(s,'payRules')
  const teaching = owner(s) || s.actor.role === 'instructor';
  const title = `<div class="page-title"><h1>${teaching ? 'Teaching pay' : 'My pay'}</h1>${owner(s) ? '<p>Review staff earnings here. See <a href="https://github.com/just-every/run-envelope">Envelope</a> for payroll.</p>' : ''}</div>`;
  const period = s.invalidPayPeriod ?? pay;
  const filterForm = `<form class="form" action="${path}" method="get">`
    + (owner(s) && period.instructorId ? hidden('instructorId', period.instructorId) : '')
    + field('from', 'Period start (UTC)', period.from?.replace(/Z$/, '') ?? '', 'datetime-local', 'step="0.001"')
    + field('to', 'Period end (UTC)', period.to?.replace(/Z$/, '') ?? '', 'datetime-local', 'step="0.001"')
    + '<button class="btn-quiet" type="submit">Show period</button></form>';
  if (s.invalidPayPeriod) {
    const error = '<p role="alert">Enter a valid UTC period with the start at or before the end.</p>';
    return `<div class="page single"><div class="page-main">${title}${panel('Pay summary', body(error + filterForm))}</div></div>`;
  }
  const filters = new URLSearchParams();
  if (owner(s) && pay.instructorId) filters.set('instructorId', pay.instructorId);
  if (pay.from) filters.set('from', pay.from);
  if (pay.to) filters.set('to', pay.to);
  const downloadQuery = filters.size ? '?' + h(filters.toString()) : '';
  const commissions = pay.commissions.map((r: any) => `<tr data-commission="${h(r.id)}">`
    + cell('Retail item', h(itemName(r)) + (owner(s) ? `<small>${h(r.staffId ? person(s, r.staffId) : 'Studio owner')}</small>` : ''))
    + cell('Activity', `${r.kind === 'retail-sale' ? 'Sale' : 'Return'} · ${h(r.quantity)}<small>${when(s, r.createdAt)}</small>`)
    + cell('Rate', h(commissionRate(r)))
    + cell('Commission', money(r.amountCents)) + '</tr>').join('');
  const lines = pay.rows.map((r: any)=>`<tr data-pay-class="${h(r.classId)}">`
    + cell('Class',`${h(r.title)}<small>${when(s, r.start, r.timeZone)} · ${h(person(s,r.instructorId))}</small>`)
    + cell('Calculation',`${h(r.status)}<small>${h(r.attendees)} attended · ${h(durationText(r))}</small><small>${h(rateText(r.substitute ? r.rule?.substitute : r.rule))}${r.substitute ? ' · approved substitute' : ''}${r.rule ? ' · version '+h(r.ruleVersion) : ''}</small>${r.calculation ? `<small>Gross ${money(r.calculation.grossCents)} · minimum uplift ${money(r.calculation.minimumAppliedCents)}${r.classStatus === 'cancelled' ? ' · '+h(cancellationText(r.rule)) : ''}</small>` : ''}${r.adjustments.map((a: any)=>`<small>Adjustment ${money(a.amountCents)}: ${h(a.reason)} · ${when(s,a.createdAt)}</small>`).join('')}`)
    + cell('Teaching pay',r.totalCents == null ? 'Unavailable' : money(r.totalCents))
    + cell('Sources',`<a href="/app?class=${encodeURIComponent(r.classId)}#class-${h(r.classId)}">Roster</a>${owner(s) && r.ruleId ? `<details><summary>Reasoned adjustment</summary>${form('pay.adjust',path,hidden('classId',r.classId)+hidden('instructorId',r.instructorId)+hidden('requestId',crypto.randomUUID())+field('adjustment','Adjustment in USD','','text','required inputmode="decimal"')+field('reason','Reason','','text','required maxlength="500"'),'Record adjustment','quiet')}</details>` : ''}`)+'</tr>').join('')
  const history = rules.map(r=>`<p class="meta"><strong>${h(r.instructorId ? person(s,r.instructorId) : 'All instructors')} · ${h(r.service || 'All services')} · version ${h(r.version)}</strong><br>${h(rateText(r))} · minimum ${money(r.minimumCents)} · ${h(cancellationText(r))}<br>Effective ${when(s,r.effectiveAt)}${r.substitute ? '<br>Substitute: '+h(rateText(r.substitute)) : ''}</p>`).join('')
  return `<div class="page"><div class="page-main">${title}`
    + panel('Pay summary',body(filterForm
      + (teaching ? `<p>Teaching pay ${pay.totalCents == null ? 'unavailable for some classes' : money(pay.totalCents)}</p>` : '')
      + `<p>Retail commissions ${money(pay.commissionTotalCents)}</p>`
      + (teaching ? `<p>Total ${pay.compensationTotalCents == null ? 'unavailable' : money(pay.compensationTotalCents)}</p>` : '')
      + (owner(s) ? `<p><a href="/api/strap/teaching-pay.csv${downloadQuery}">Download pay CSV</a> · <a href="/api/strap/teaching-pay.xlsx${downloadQuery}">Download pay XLSX</a></p>` : '')))
    + panel('Retail commissions', `<div class="table-wrap">${table(['Retail item','Activity','Rate','Commission'],commissions || '<tr><td colspan="4">No retail commission activity in this period.</td></tr>')}</div>`)
    + (teaching ? panel('Class breakdown',body('<p class="meta">Ended or canceled classes and ended private appointments recorded as attended appear. Corrected attendance updates the calculation while preserving adjustments.</p>') + `<div class="table-wrap">${table(['Class','Calculation','Teaching pay','Sources'],lines || '<tr><td colspan="4">No ended or canceled classes.</td></tr>')}</div>`)
      + panel('Rule history',body(history || emptyLine('No pay rules configured.'))) : '')
    + '</div>'+(owner(s)?`<aside class="rail">${panel('Retail commission rules',body(commissionRules(s)))}${panel('New pay rule',body(ruleForm(s)))}</aside>`:'')+'</div>'
}
