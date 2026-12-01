import { datePlain, money, when } from './format'
import { packExpiration } from './pack-history'
import { field, form, h, hidden, person, select, statusPill, textarea } from './shared'
import { acceptancePresenceText } from '../domain/contract-sale-context'
import { locationChoices, manyLocations } from './facts'

const path = '/app/packs#freezes'
const identity = () => hidden('requestId',crypto.randomUUID())
const channel = () => select('channel','Request received by',[['desk','At the desk'],['phone','Phone'],['inbox','Email or inbox']],'desk')
const exact = (s: any, at: string) => packExpiration(s,at)
const saleContext = (r: any) => `<p data-contract-sale-context>Acceptance setting: ${r.contractAcceptanceChannel === 'in-person' ? 'In person at the studio'+(r.acceptedAt ? '' : ', subject to your confirmation') : r.contractAcceptanceChannel === 'online' || !r.acceptedAt ? 'Online' : 'Unrecorded (off-premises)'}. Studio opening date: ${h(r.studioOpenedOn ?? 'not recorded')}.${r.studioOpeningEvidenceReference ? ` Opening evidence reference: ${h(r.studioOpeningEvidenceReference)}.` : ''}${r.acceptanceEvidenceReference ? ` Physical-presence evidence reference: ${h(r.acceptanceEvidenceReference)}.` : ''} In-person acceptance before the studio opens, or without a recorded opening date, keeps off-premises cooling-off rights.</p>`
const acceptancePresence = () => `<label class="check"><input type="checkbox" name="acceptancePresent" value="yes" required> ${h(acceptancePresenceText)}</label>`

function invoiceRecord(s: any, invoice: any, staff: boolean) {
  const receiptList = invoice.receipts.map((receipt: any) =>
    `<li>${money(receipt.amountCents)} · ${h(receipt.reference)} · ${when(s,receipt.createdAt)}</li>`).join('')
  const collectible = staff && invoice.outstandingCents > 0 && invoice.collectionStatus !== 'void' && !invoice.erased
  const recordPayment = collectible
    ? `<details><summary>Record a payment for this invoice</summary>${form('payment.record','/app/packs#renewal-collections',
      hidden('personId',invoice.personId)+hidden('recurringInvoiceId',invoice.id)
      +(manyLocations(s) ? select('locationId','Received at',locationChoices(s),'studio','') : '')
      +field('amount','Amount received','','text','required inputmode="decimal"')+field('reference','Payment reference','','text','required maxlength="160"'),
      'Record external payment','quiet')}</details>` : ''
  const member = s.people?.find((p: any) => p.id === invoice.personId)
  const currentReminder = s.drafts?.some((d: any) => d.recurringInvoiceId === invoice.id && !d.stale && d.status !== 'discarded')
  const prepareReminder = collectible && member?.role === 'member' && member.active && member.email && !currentReminder
    ? form('reminder.prepare','/app/packs#drafts',hidden('recurringInvoiceId',invoice.id),'Prepare invoice reminder','quiet') : ''
  return `<article id="invoice-${h(invoice.id)}" data-recurring-invoice="${h(invoice.id)}"><h3>${staff ? h(person(s,invoice.personId))+' · ' : ''}Renewal invoice · ${statusPill(invoice.collectionStatus)}</h3>
    <p>Due ${when(s,invoice.dueAt,invoice.timeZone)} · ${money(invoice.amountCents)} invoiced · ${money(invoice.paidCents)} recorded · ${money(invoice.outstandingCents)} due.${invoice.voidedCents ? ' '+money(invoice.voidedCents)+' voided.' : ''}</p>
    ${receiptList ? `<p>Receipts for this invoice</p><ul>${receiptList}</ul>` : ''}${recordPayment}${prepareReminder}</article>`
}

function renewalCollections(s: any, data: any, staff: boolean) {
  if (!staff || !data.collectionDays?.length) return data.invoices.map((invoice: any) => invoiceRecord(s,invoice,staff)).join('')
  return `<section aria-labelledby="renewal-collections"><h3 id="renewal-collections">Renewal collections</h3>
    <p>Grouped by the due date on each agreement’s clock. Review reminder drafts in <a href="#drafts">Prepared packs and reminders</a>.</p>
    ${data.collectionDays.map((day: any, index: number) => `<details data-renewal-day="${h(day.day)}"${index === 0 ? ' open' : ''}>
      <summary>${datePlain(day.day)} · ${h(day.invoiceCount)} ${day.invoiceCount === 1 ? 'invoice' : 'invoices'} · ${money(day.invoicedCents)} invoiced</summary>
      <dl class="facts"><dt>Invoiced</dt><dd>${money(day.invoicedCents)}</dd><dt>Unpaid balance</dt><dd>${money(day.unpaidCents)} · ${h(day.counts.unpaid)} unpaid</dd>
      <dt>Part-paid balance</dt><dd>${money(day.partPaidCents)} · ${h(day.counts['part-paid'])} part-paid</dd>
      <dt>Payments recorded</dt><dd>${money(day.paidCents)} · ${h(day.counts.paid)} paid in full</dd>
      ${day.voidedCents ? `<dt>Voided</dt><dd>${money(day.voidedCents)}</dd>` : ''}</dl>
      ${data.invoices.filter((i: any) => i.renewalDay === day.day).map((i: any) => invoiceRecord(s,i,staff)).join('')}</details>`).join('')}</section>`
}

/** The member's stop link lands directly on a one-step POST form. */
export function recurringPanel(s: any, choices: [unknown,unknown][], staff: boolean) {
  const data = s.recurring ?? {terms:[],invoices:[]}, connection = data.connection
  const reconnect = staff && connection?.canReconnect ? `<details open><summary>Reconnect recurring invoices to this studio address</summary><p>The live studio address changed from ${h(connection.origin)} to ${h(connection.currentOrigin)}. Existing member acceptances keep their agreed amount and interval. Each affected member receives one notice.</p>${form('plan.recurring.reconnect',path,
    hidden('previousOrigin',connection.origin)+hidden('connectionId',connection.connectionId)+identity()+channel(),'Reconnect existing invoice agreements','quiet')}</details>` : ''
  const fresh = staff && data.terms.some((r: any) => r.requiresFreshAcceptance && r.acceptedAt && r.status !== 'stopped')
    ? '<p>Restored invoice agreements need fresh member acceptance. Propose new exact terms for the member; reconnecting the studio address cannot resume a restored agreement.</p>' : ''
  const prepare = staff && choices.length > 1 ? `<details><summary>Propose recurring studio invoices</summary><p>The member must explicitly agree to the exact amount, interval, first due date and stop link. Invoices continue until stopped and add debt to the studio balance. No card or bank payment is authorized or collected.</p>${form('plan.recurring.prepare',path,
    select('packId','Plan for recurring invoices',choices)+field('intervalMonths','Calendar months per invoice','1','number','required min="1" max="120" step="1"')+field('noticeLeadDays','Minimum price notice days','30','number','required min="15" max="365" step="1"')+select('contractAcceptanceChannel','Where the member will accept',[['online','Online'],['in-person','In person at the studio']],'online')+field('acceptanceEvidenceReference','Physical-presence evidence reference (required for in-person)','','text','maxlength="200"')+'<p>The member must accept through their own account. An in-person proposal requires a reference documenting physical presence and the member’s explicit confirmation at acceptance.</p>'+identity()+channel(),'Preview recurring invoices','quiet')}</details>` : ''
  const terms = data.terms.map((r: any) => {
    const stop = ['active','needs_review','needs_reconnection','preview'].includes(r.status) ? form('plan.recurring.stop',r.stopPath,
      hidden('id',r.id)+identity()+(staff ? textarea('reason','Reason for stopping future invoices','','required maxlength="500"')+channel() : ''),'Stop future invoices now','quiet') : ''
    return `<article id="recurring-${h(r.id)}" data-recurring="${h(r.id)}"><h3>Recurring studio invoices · ${statusPill(r.stale ? 'stale' : r.status)}</h3>`
      + `<p>${h(staff ? person(s,r.personId)+': ' : '')}${money(r.amountCents)} every ${h(r.intervalMonths)} calendar month(s), on the agreed ${h(r.timeZone)} clock. ${r.entitlement && r.entitlement.kind !== 'credits' ? 'The existing visit plan continues each term.' : `${h(r.credits)} credits per new term; unused old credits expire under the old term.`}</p>`
      + (r.introSaleId ? `<p>Prorated first charge ${money(r.firstChargeCents)}. Membership starts ${when(s,r.startsAt,r.timeZone)}. First monthly invoice ${when(s,r.firstDueAt,r.timeZone)}. Next invoice ${when(s,r.nextRenewalAt,r.timeZone)}. Invoices continue until stopped.</p>`
        : `<p>First invoice ${r.firstDueAt ? exact(s,r.firstDueAt) : 'Original first due date was not retained'}. Next invoice ${exact(s,r.nextRenewalAt)}. Invoices continue until stopped.</p>`)
      + `<p>Original accepted agreement terms:</p><p data-recurring-consent="${h(r.id)}">${h(r.consent)}</p><p><a href="${h(r.stopPath)}">Stop future invoices in one step</a>. Stopping is effective immediately, without a member reason. Access continues to the current term end.</p>`
      + saleContext(r)
      + (staff && r.status === 'preview' && r.contractAcceptanceChannel === 'in-person' ? `<p>The member’s required checkbox says: “${h(acceptancePresenceText)}”</p>` : '')
      + (!staff && r.status === 'preview' && !r.stale ? form('plan.recurring.accept',r.stopPath,hidden('id',r.id)+hidden('key',r.key)+(r.contractAcceptanceChannel === 'in-person' ? acceptancePresence() : ''),'I agree to these recurring invoices') : '')
      + (staff && r.status==='active' ? `<details><summary>Schedule renewal disclosure</summary><p>Choose a lead time longer than the accepted minimum to allow for delivery delays. A proposed price is informational; the existing accepted price continues unless the member personally accepts the exact renewal price before its due date.</p>${form('plan.disclosure.schedule',path,hidden('termsId',r.id)+field('leadDays','Days before renewal',String(Math.min(365,(r.noticeLeadDays ?? 30)+1)),'number','required min="15" max="365"')+field('proposedAmount','Proposed future price (optional)','','text','inputmode="decimal"')+identity()+channel(),'Schedule disclosure','quiet')}</details>` : '')
      + stop
      + (r.acceptedAt ? `<p>Member agreed ${when(s,r.acceptedAt)} through ${h(r.acceptedChannel)}.${r.acceptancePresent ? ` Confirmed: ${h(r.acceptancePresenceText)} Physical presence confirmed ${when(s,r.acceptedAt)}.` : ''}</p><p data-recurring-acknowledgement="${h(r.id)}">Acknowledgment: ${h(r.acknowledgement?.text)}</p>` : '')
      + (r.stoppedAt ? `<p>Stopped immediately ${when(s,r.stoppedAt)}. Access continues to the existing term end.</p>` : '')
      + (r.failure ? `<p>Studio review required: ${h(r.failure.replace(/_/g,' '))}.</p>` : '') + '</article>'
  }).join('')
  const invoices = renewalCollections(s,data,staff)
  const disclosures=(s.renewalDisclosures ?? []).filter((d:any)=>data.terms.some((r:any)=>r.id===d.termsId)||(s.packs ?? []).some((p:any)=>p.id===d.packId)).map((d:any)=>`<article data-renewal-disclosure="${h(d.id)}"><h3>${d.kind==='pack-expiry'?'Pack expiry notice':'Renewal disclosure'} · ${statusPill(d.status)}</h3><p>Notice ${exact(s,d.sendAt)} · invoice ${exact(s,d.dueAt)} · accepted price ${money(d.currentAmountCents)}.${d.proposedAmountCents===null?'':' Proposed future price '+money(d.proposedAmountCents)+'.'}</p><p>${h(d.body ?? d.policy)}</p>${d.proposedAmountCents===null?'':`<p>Accept before ${exact(s,d.acceptByAt ?? d.dueAt)}. Minimum notice: ${h(d.requiredNoticeDays)} elapsed days. Without acceptance by expiry, the original price continues.</p>`}${d.consent?'<p>'+h(d.consent)+'</p>':''}${d.acceptedAtPrice?'<p>Price personally accepted '+when(s,d.acceptedAtPrice)+'. '+(d.appliedAtPrice?'Applied once at renewal.':'Effective only at the stated renewal.')+'</p>':d.canAccept?(staff?form('plan.disclosure.accept.launch',path,hidden('id',d.id)+identity()+channel(),'Open member price acceptance','quiet'):form('plan.disclosure.accept',path,hidden('id',d.id)+hidden('key',d.key),'I accept this exact renewal price')):''}${d.delivery?'<p>Email: '+h(d.delivery.status.replace(/_/g,' '))+'. The in-app notice is retained. Required email is not suppressed by booking preferences.</p>':''}<a href="${h(d.stopPath)}">${d.kind==='pack-expiry'?'Review this pack':'Review terms and stop future invoices'}</a>${staff&&d.status==='scheduled'?form('plan.disclosure.cancel',path,hidden('id',d.id)+identity()+channel(),'Cancel scheduled disclosure','quiet'):''}</article>`).join('')
  const expiry=staff&&choices.length>1?`<details><summary>Schedule a pack expiry notice</summary><p>For a finite pack without an accepted renewal. This notice creates no invoice or payment.</p>${form('plan.disclosure.schedule',path,select('packId','Finite pack for expiry notice',choices)+field('leadDays','Days before pack expiry','7','number','required min="1" max="365"')+identity()+channel(),'Schedule expiry notice','quiet')}</details>`:''
  return reconnect + fresh + prepare + terms + invoices + expiry + disclosures
}
