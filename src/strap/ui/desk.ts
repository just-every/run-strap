// SCHED-010 at the desk: book a member choosing how the visit is paid (their
// earliest-expiring credit, a chosen pack, a drop-in or pack sold now, or an
// unpaid visit their next purchase settles), with an override reason to book
// past a full roster or outside the booking window.
import { packCanSeat, packName, shortLeft } from './facts'
import { packServiceEligible } from '../domain/pack-credits'
import { field, form, h, hidden, panel, person, rows, select } from './shared'
import { deskSpot } from './spots'
import { money, whenLabel } from './format'
import { deskCartLines } from './receipts'

export function deskForm(s: any, c: any, back: string) {
  const members = rows(s, 'people').filter(p => p.active && p.role === 'member')
  const packs = members.flatMap(p => rows(s, 'packs').filter(k => k.personId === p.id && packServiceEligible(k, c) && packCanSeat(s, k, c) && Date.parse(k.expiresAt) > Date.now() && k.expiresAt > c.start).map(k => [k.id, `${p.name} · ${packName(k)} · ${shortLeft(k)}`] as [unknown, unknown]))
  const full = c.occupancy.totalOpen === 0
  const fields = hidden('classId',c.id) + select('personId', 'Member or walk-in profile', members.map(p => [p.id, p.name]), '')
    + select('channel', 'Request channel', [['desk', 'At the desk'], ['phone', 'Phone'], ['inbox', 'Inbox']], 'desk')
    + select('pay', 'Pays with', [['auto', 'Their credit that expires first'], ['pack', 'The pack chosen below'], ['drop-in', 'Sell a drop-in now'], ['sell-pack', 'Sell a pack now'], ['unpaid', 'Unpaid visit (their next pack settles it)']], 'auto')
    + (packs.length ? select('packId', 'Pack (when chosen)', [['', 'Choose a pack'], ...packs], '', '') : '')
    + `<div class="row2">${field('amount', 'Sale price (drop-in or pack)', '', 'text', 'inputmode="decimal" placeholder="25.00"')}${field('credits', 'Pack credits (pack sale)', '', 'number', 'min="1" max="10000" step="1"')}</div>`
    + `<div class="row2">${field('expiresOn', 'Pack good through (pack sale)', '', 'date')}${field('reference', 'Payment received outside Strap (reference)', '', 'text', 'maxlength="160"')}</div>`
    + (c.spots && !full ? deskSpot(c) : '')
    + field('override', 'Override reason (books past a full class or outside the booking window)', '', 'text', 'maxlength="500"')
  const book = form('booking.desk', back, fields, 'Book at desk')
  const wait = full ? form('booking.desk', back, hidden('classId',c.id) + select('personId', 'Member', members.map(p => [p.id, p.name]), '') + select('channel', 'Request channel', [['desk', 'At the desk'], ['phone', 'Phone'], ['inbox', 'Inbox']], 'desk') + hidden('waitlist', 'true'), 'Add to waitlist', 'quiet') : ''
  return `<div class="panel-body">${book}${wait}<p class="meta">Walk-ins need an active profile and their own current waiver acknowledgment. <a href="/app/people#add-person">Add a profile</a>. Held spots are available only at the desk. A sale here records the charge, and a payment only as received outside Strap.</p></div>`
}

/** How a desk visit was paid, and any override, on its roster row. */
export function deskNote(b: any) {
  const paid = b.unpaid && !b.packId ? 'Unpaid visit: their next pack settles it' : b.settledByPackId ? 'Unpaid visit, settled by a later pack' : b.payment === 'drop-in' ? 'Drop-in sold at the desk' : b.payment === 'sell-pack' ? 'Pack sold at the desk' : ''
  const override = b.override ? `Override: ${b.override.reason} (${b.override.bypassed.join('; ')})` : ''
  return [paid, override].filter(Boolean).map(text => ` · ${h(text)}`).join('')
}

const cartPath = '/app/retail'
const tenderLabel = (tender: string) => tender === 'cash' ? 'Cash' : 'External payment'

export function deskCartPanel(s: any, query: URLSearchParams, review: any) {
  const classes = rows(s,'deskCartClasses'), entry = classes.find(c => c.id === query.get('cartClass'))
  const cartLink = (id: string) => `${cartPath}?cartClass=${encodeURIComponent(id)}#desk-cart`
  if (review?.status === 'desk_cart_review') {
    const [dropIn,...items] = review.cartLines
    const fields = hidden('requestId',review.id) + hidden('classId',review.classId) + hidden('personId',review.personId)
      + (dropIn.catalogVersionId ? hidden('catalogVersionId',dropIn.catalogVersionId) : hidden('dropInPrice',(dropIn.unitCents / 100).toFixed(2)))
      + items.map((item: any) => hidden('qty_' + item.skuId,item.quantity)).join('')
      + hidden('tender',review.tender) + hidden('reference',review.reference)
      + (review.sessionId ? hidden('sessionId',review.sessionId) : '') + hidden('expectedCents',review.amountCents)
    const member = classes.find(c => c.id === review.classId)?.members.find((p: any) => p.id === review.personId)
    return panel('Review front-desk cart', `<div class="panel-body"><p>${h(member?.name ?? person(s,review.personId))} · ${tenderLabel(review.tender)} · ${h(review.reference)}</p>`
      + deskCartLines(review)
      + '<p>Record the sale after you receive the full payment.</p>'
      + form('retail.cart.checkout',cartLink(review.classId),fields,'Record sale and issue receipt')
      + `<p><a href="${h(cartLink(review.classId))}">Start a new cart for this class</a></p></div>`, {id:'desk-cart'})
  }
  if (!classes.length) return ''
  const choose = `<form class="form" method="get" action="${cartPath}#desk-cart">`
    + select('cartClass','Class',[['','Choose a class'],...classes.map(c => [c.id,`${c.title} · ${whenLabel(s,c.start,c.timeZone)} · ${c.location ?? 'Studio'}`] as [unknown,unknown])],entry?.id)
    + '<button class="btn" type="submit">Choose class</button></form>'
  if (!entry) return panel('Front-desk cart',`<div class="panel-body">${choose}</div>`,{id:'desk-cart'})

  const members = entry.members.filter((p: any) => p.canPrice || entry.prices.length)
  const merchandise = (s.retail?.stock ?? []).filter((v: any) => v.locationId === entry.locationId && v.onHand > 0)
    .map((v: any) => ({...v,sku:s.retail.skus.find((item: any) => item.id === v.skuId)}))
  let cart = '<p>Receive merchandise at this location to start a mixed cart.</p>'
  if (!members.length) cart = '<p>Publish an eligible one-credit product in Packs to set the drop-in price.</p>'
  else if (merchandise.length) {
    const manual = members.some((p: any) => p.canPrice)
    const price = entry.prices.length ? select('catalogVersionId','Published one-credit price',[
      ...(manual ? [['','Enter a manual price below'] as [string,string]] : []),
      ...entry.prices.map((v: any) => [v.id,`${v.name} · ${money(v.amountCents)}`]),
    ],'',manual ? '' : 'required') : ''
    const drawers = (s.drawers?.sessions ?? []).filter((d: any) => d.status === 'open' && d.locationId === entry.locationId)
    const fields = hidden('requestId',crypto.randomUUID()) + hidden('classId',entry.id)
      + select('personId','Member or walk-in profile',[['','Choose a member'],...members.map((p: any) => [p.id,p.name])])
      + price + (manual ? field('dropInPrice','Manual drop-in price in USD','','number',`min="0.01" step="0.01"${price ? '' : ' required'}`) : '')
      + '<fieldset><legend>Merchandise</legend>' + merchandise.map((v: any) =>
        field('qty_' + v.sku.id,`${v.sku.name} · ${v.sku.variant} · ${money(v.sku.priceCents)} each · ${v.onHand} in stock`,
          '', 'number', `min="0" max="${Math.min(10000,v.onHand)}" step="1"`)).join('') + '</fieldset>'
      + select('tender','Payment method',[['external','External payment'],...(drawers.length ? [['cash','Cash'] as [string,string]] : [])],'external')
      + (drawers.length ? select('sessionId','Drawer session',[['','Choose a drawer for cash'],...drawers.map((d: any) => [d.id,d.register])],'','') : '<p class="meta">Open a drawer at this location to record cash.</p>')
      + field('reference','Payment reference','','text','required maxlength="160"')
    cart = form('retail.cart.preview',cartLink(entry.id),fields,'Review cart')
  }
  return panel('Front-desk cart',`<div class="panel-body">${choose}${cart}</div>`,{id:'desk-cart'})
}
