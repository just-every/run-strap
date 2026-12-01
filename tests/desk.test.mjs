import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from './harness.mjs'

const minute = 60_000, hour = 60 * minute
const at = offset => new Date(Math.ceil((Date.now() + offset) / minute) * minute).toISOString()
const monday = start => { const d = new Date(start); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (d.getUTCDay() + 6) % 7)).toISOString().slice(0, 10) }
const form = (h, name, back, fields, cookie = h.owner) => h.mf.dispatchFetch(h.origin + `/app/action?name=${name}&returnTo=${encodeURIComponent(back)}`, { method: 'POST', headers: { origin: h.origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields), redirect: 'manual' })
const roster = entry => `/app?day=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(entry.start))}&class=${entry.id}`
async function refused(h, name, input, cookie, status, code) {
  const before = (await h.state()).version
  const r = await h.send('/api/strap/command', { name, input }, cookie)
  assert.equal(r.status, status, JSON.stringify(r.value)); assert.equal(r.value.error, code)
  assert.equal((await h.state()).version, before, `${code}: no writes`)
}
const sell = async (h, personId, credits, expiresAt) => (await h.cmd('pack.approve', { id: (await h.cmd('pack.prepare', { personId, credits, amountCents: credits * 2000, expiresAt })).id }))

test('SCHED-010: the front desk books a phoned-in member on a chosen pack, sells a drop-in at booking, settles an unpaid walk-in once, and overrides capacity and the window only with a reason', async () => {
  await run(async h => {
    await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
    await h.cmd('studio.save', { location: 'Nashville', timeZone: 'America/Chicago' })
    const coach = await h.person('Maya', 'instructor'), ana = await h.person('Ana'), ben = await h.person('Ben'), cy = await h.person('Cy'), dee = await h.person('Dee')
    const sooner = await sell(h, ana.id, 5, '2099-06-30T00:00:00Z'), longer = await sell(h, ana.id, 10, '2099-12-31T00:00:00Z')
    await sell(h, dee.id, 5, '2099-12-31T00:00:00Z')
    // Booking opens 48 hours before class for everyone, the desk included.
    await h.cmd('bookingRule.save', { opensHoursBefore: 48 })
    const publish = async (title, start, capacity) => (await h.cmd('classes.publish', { id: (await h.cmd('classes.prepare', { week: monday(start), classes: [{ title, start, end: new Date(Date.parse(start) + 50 * minute).toISOString(), capacity, room: `${title} room`, instructorId: coach.id }] })).id })).classes[0]
    const flow = await publish('Reformer Flow', at(26 * hour), 3), future = await publish('Reformer Sunday', at(80 * hour), 8)

    // Only the owner (front desk until STAFF-001) books at the desk; an agent key cannot.
    await refused(h, 'booking.desk', { classId: flow.id, personId: ana.id }, coach.cookie, 403, 'owner_required')
    await refused(h, 'booking.desk', { classId: flow.id, personId: ana.id }, ben.cookie, 403, 'owner_required')
    const key = await h.cmd('agent.create', { label: 'Planner' })
    assert.equal((await h.send('/api/strap/agent/command', { name: 'booking.desk', input: { classId: flow.id, personId: ana.id } }, '', { authorization: `Bearer ${key.token}` })).status, 403)

    // A phoned-in member on the pack the desk chose (not the one that expires first); another member's pack is refused.
    await refused(h, 'booking.desk', { classId: flow.id, personId: ana.id, pay: 'pack', packId: (await h.state()).packs.find(p => p.personId === dee.id).id }, h.owner, 409, 'pack_not_eligible')
    assert.equal((await form(h, 'booking.desk', roster(flow), { classId: flow.id, personId: ana.id, channel: 'phone', pay: 'pack', packId: longer.id, amount: '', credits: '', expiresOn: '', reference: '', override: '' })).status, 303)
    let s = await h.state()
    const anaVisit = s.bookings.find(b => b.personId === ana.id)
    assert.deepEqual([anaVisit.packId, anaVisit.bookingChannel, anaVisit.madeBy, anaVisit.right, anaVisit.payment], [longer.id, 'phone', s.actor.id, 'booking', 'pack'])
    assert.deepEqual([s.packs.find(p => p.id === longer.id).remaining, s.packs.find(p => p.id === sooner.id).remaining], [9, 5])

    // A drop-in sold at the moment of booking: one credit for this class, its charge and the payment taken at the desk.
    assert.equal((await form(h, 'booking.desk', roster(flow), { classId: flow.id, personId: ben.id, channel: 'desk', pay: 'drop-in', amount: '25.00', credits: '', expiresOn: '', reference: 'Desk cash 1', override: '' })).status, 303)
    s = await h.state()
    const benVisit = s.bookings.find(b => b.personId === ben.id), drop = s.packs.find(p => p.id === benVisit.packId)
    assert.deepEqual([drop.kind, drop.credits, drop.remaining, drop.expiresAt, drop.amountCents], ['drop-in', 1, 0, flow.end, 2500])
    assert.equal(s.balances.find(b => b.personId === ben.id).balanceCents, 0, 'charge and recorded payment match')

    // A walk-in with no credit is booked as an unpaid visit, checked in, and settled once by their next ten-pack.
    await refused(h, 'booking.desk', { classId: flow.id, personId: cy.id }, h.owner, 409, 'eligible_credit_required')
    const cyVisit = await h.cmd('booking.desk', { classId: flow.id, personId: cy.id, pay: 'unpaid' })
    assert.deepEqual([cyVisit.status, cyVisit.unpaid, cyVisit.packId], ['booked', true, null])
    await h.cmd('attendance.checkin', { id: cyVisit.id })
    assert.match((await h.send(roster(flow), undefined, h.owner)).text, /Unpaid visit: their next pack settles it/)
    const ten = await sell(h, cy.id, 10, '2099-12-31T00:00:00Z')
    s = await h.state()
    assert.deepEqual([s.bookings.find(b => b.id === cyVisit.id).packId, s.packs.find(p => p.id === ten.id).remaining], [ten.id, 9])
    assert.deepEqual(s.packCreditEvents.filter(e => e.bookingId === cyVisit.id).map(e => e.type), ['reserve', 'consume'])
    const another = await sell(h, cy.id, 5, '2099-12-31T00:00:00Z')
    assert.equal((await h.state()).packs.find(p => p.id === another.id).remaining, 5, 'settled exactly once')

    // Full roster and an unopened window: refused with no writes without an override, booked and recorded with one.
    await refused(h, 'booking.desk', { classId: flow.id, personId: dee.id }, h.owner, 409, 'class_full')
    await refused(h, 'booking.desk', { classId: future.id, personId: dee.id }, h.owner, 409, 'booking_window_not_open')
    await h.cmd('booking.desk', { classId: flow.id, personId: dee.id, override: 'Regular; fits at the back' })
    assert.equal((await form(h, 'booking.desk', roster(future), { classId: future.id, personId: dee.id, channel: 'phone', pay: 'auto', amount: '', credits: '', expiresOn: '', reference: '', override: 'Away until Saturday' })).status, 303)
    s = await h.state()
    const [over, early] = [flow, future].map(c => s.bookings.find(b => b.classId === c.id && b.personId === dee.id))
    assert.deepEqual([over.status, over.override.reason, over.override.bypassed, over.override.by, over.override.right], ['booked', 'Regular; fits at the back', ['class full (3 of 3)'], s.actor.id, 'override'])
    assert.equal(early.override.bypassed.length, 1); assert.match(early.override.bypassed[0], /^booking window opens at /)
    assert.equal(s.classes.find(c => c.id === flow.id).occupancy.booked, 4)
    assert.equal(s.bookings.filter(b => b.personId === ana.id && b.status !== 'cancelled').length, 1)
    assert.ok(!('override' in anaVisit), 'no override is recorded when none was needed')

    // Exactly one credit debit per visit throughout.
    for (const b of s.bookings) assert.equal(s.packCreditEvents.filter(e => e.bookingId === b.id && e.type === 'reserve').length, 1, b.id)
    assert.equal(s.packs.find(p => p.personId === dee.id).remaining, 3)
    const page = (await h.send(roster(flow), undefined, h.owner)).text
    assert.match(page, /Override: Regular; fits at the back \(class full \(3 of 3\)\)/)
    assert.match(page, /Unpaid visit, settled by a later pack/); assert.match(page, /Drop-in sold at the desk/)
    // The member sees the desk booking as their own; the waitlist the desk adds to is MSG-004's.
    assert.match((await h.send('/app', undefined, ana.cookie)).text, /Reformer Flow[\s\S]*Booked/)
    if (process.env.STRAP_PROOF_DIR) await (await import('./desk-browser.mjs')).deskBrowser(h, flow)
  })
})

test('SALE-002: a mixed desk cart records one booking, payment receipt and stock decrement per line, and a full class changes nothing', async () => {
  await run(async h => {
    await h.confirmSetup(h.owner)
    await h.cmd('studio.save',{location:'Nashville',timeZone:'America/Chicago'})
    const coach = await h.person('Coach','instructor'), buyer = await h.person('Buyer'), other = await h.person('Other')
    const outsider = await h.person('Outsider'), desk = await h.person('Cashier')
    const annex = await h.cmd('location.save',{name:'Annex',timeZone:'America/Chicago'})
    const publish = async (title, offset, locationId = 'studio') => {
      const start = at(offset)
      const end = new Date(Date.parse(start) + 45 * minute).toISOString()
      const day = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(new Date(start))
      const draft = await h.cmd('classes.prepare',{week:monday(day),classes:[{title,start,end,capacity:1,room:title,locationId,instructorId:coach.id}]})
      return (await h.cmd('classes.publish',{id:draft.id})).classes[0]
    }
    const flow = await publish('Mat Flow',26 * hour), stretch = await publish('Stretch',28 * hour,annex.id)
    const price = await h.cmd('catalog.publish',{code:'one-visit',revision:0,name:'One visit',credits:1,validDays:1,
      amountCents:2800,locationId:'studio',eligibleLocations:['studio'],eligibleServices:['Mat Flow']})
    const supplier = await h.cmd('retail.supplier.add',{name:'Studio gear',reference:'synthetic-strap-cart-supplier',requestId:'cart-supplier'})
    const socks = await h.cmd('retail.sku.add',{supplierId:supplier.id,sku:'SOCKS',barcode:'synthetic-strap-cart-1',name:'Grip socks',variant:'Sea glass',priceCents:1800,lowStock:1,requestId:'cart-socks'})
    const mat = await h.cmd('retail.sku.add',{supplierId:supplier.id,sku:'MAT',barcode:'synthetic-strap-cart-2',name:'Studio mat',variant:'Plum',priceCents:3000,lowStock:1,requestId:'cart-mat'})
    for (const [sku,locationId,quantity] of [[socks,'studio',5],[mat,'studio',2],[mat,annex.id,3]]) {
      const key = `${sku.sku}-${locationId}`
      await h.cmd('retail.receive',{skuId:sku.id,locationId,quantity,reference:'synthetic-strap-cart-'+key,requestId:'cart-receive-'+key})
    }
    const drawer = await h.cmd('drawer.open',{locationId:'studio',register:'Lobby',floatCents:10000,requestId:'cart-drawer'})
    const grant = (...rights) => h.cmd('staff.access.grant',{personId:desk.id,role:'front-desk',enabled:true,
      rights:Object.fromEntries(rights.map(right=>[right,{enabled:true,scopes:[{memberIds:[buyer.id,other.id],locationIds:['studio'],doors:['all']}]}]))})
    await grant('sale','booking')
    await h.enroll(desk.cookie)
    const path = `/app/retail?cartClass=${flow.id}#desk-cart`
    const retail = async (cookie = h.owner) => (await h.send('/api/strap/retail',undefined,cookie)).value
    assert.match((await h.send(roster(flow),undefined,h.owner)).text,/Start a drop-in and merchandise cart/)
    const entry = await h.send(path,undefined,desk.cookie)
    assert.equal(entry.status,200)
    assert.match(entry.text,/Front-desk cart[\s\S]*One visit · \$28\.00[\s\S]*Review cart/)
    const cartMarkup = entry.text.split('id="desk-cart"')[1].split('</section>')[0]
    assert.doesNotMatch(cartMarkup,/Outsider|Stretch|Manual drop-in price/)
    const requestId = cartMarkup.match(/name="requestId" value="([^"]+)"/)[1]
    const fields = {requestId,classId:flow.id,personId:buyer.id,catalogVersionId:price.id,[`qty_${socks.id}`]:2,
      [`qty_${mat.id}`]:1,tender:'cash',sessionId:drawer.id,reference:'synthetic-strap-cart-cash'}
    const checkout = 'retail.cart.checkout';
    const intake = await h.cmd('intake.form.publish',{title:'Mat Flow intake',scope:'service',service:'Mat Flow',required:true,
      questions:[{label:'Preferred pace',required:true,sensitive:false}],requestId:'cart-intake'})
    const apiFields = {requestId,classId:flow.id,personId:buyer.id,catalogVersionId:price.id,tender:'cash',reference:fields.reference,
      sessionId:drawer.id,items:[{skuId:socks.id,quantity:2},{skuId:mat.id,quantity:1}]}
    await refused(h,'retail.cart.preview',apiFields,desk.cookie,409,'intake_completion_required')
    await refused(h,checkout,{...apiFields,expectedCents:9400},desk.cookie,409,'intake_completion_required')
    for (const member of [buyer,other]) {
      await h.cmd('intake.submit',{formId:intake.id,answers:{q0:'Gentle'},requestId:'cart-intake-answer-'+member.id},member.cookie)
    }
    const before = (await h.state()).version
    const preview = await form(h,'retail.cart.preview',path,fields,desk.cookie)
    assert.equal(preview.status,200)
    assert.match(await preview.text(),/Review front-desk cart[\s\S]*Drop-in · Mat Flow[\s\S]*Grip socks[\s\S]*Studio mat[\s\S]*\$94\.00[\s\S]*Record sale and issue receipt/)
    assert.equal((await h.state()).version,before,'review writes nothing')
    const browserSale = process.env.STRAP_RESERVATIONS_PROOF_DIR &&
      await (await import('./desk-browser.mjs')).deskCartBrowser(h,desk.cookie,flow,buyer,socks,mat,drawer,fields.reference)
    const cash = browserSale ? browserSale.fields : {...fields,expectedCents:9400}
    let receiptPath = browserSale ? browserSale.receiptPath : null
    if (!receiptPath) {
      const paid = await form(h,checkout,path,cash,desk.cookie)
      assert.equal(paid.status,303)
      receiptPath = paid.headers.get('location')
    }
    assert.match(receiptPath,/\/app\/retail\?receipt=[\w-]+#desk-cart-receipt/)
    const retry = await form(h,checkout,path,cash,desk.cookie)
    assert.equal(retry.status,303)
    assert.equal(retry.headers.get('location'),receiptPath)
    const receipt = await h.send(receiptPath,undefined,desk.cookie)
    assert.match(receipt.text,/Front-desk receipt[\s\S]*Drop-in · Mat Flow[\s\S]*Grip socks[\s\S]*Studio mat[\s\S]*\$94\.00[\s\S]*Cash received/)
    assert.match((await h.send('/app/packs',undefined,buyer.cookie)).text,/data-desk-cart-receipt/)
    assert.doesNotMatch((await h.send('/app/packs',undefined,outsider.cookie)).text,/data-desk-cart-receipt/)
    const saved = await h.state(), inventory = await retail()
    const [cashReceipt] = inventory.cartReceipts
    assert.equal(inventory.cartReceipts.length,1)
    assert.ok(receipt.text.includes(`<time datetime="${cashReceipt.createdAt}">`))
    assert.equal(saved.bookings.filter(b=>b.classId===flow.id).length,1)
    assert.equal(saved.payments.filter(p=>p.reference===fields.reference).length,1)
    assert.equal(saved.staffActions.filter(a=>a.command===checkout && a.after.id===cashReceipt.id).length,1)
    assert.equal(saved.balances.find(b=>b.personId===buyer.id).balanceCents,0)
    assert.deepEqual(inventory.movements.filter(m=>m.kind==='sale').map(m=>[m.skuId,m.quantity]).sort(),[[mat.id,-1],[socks.id,-2]].sort())
    assert.equal(inventory.sessions.find(d=>d.id===drawer.id).expectedCents,19400)
    assert.deepEqual(inventory.sessions.find(d=>d.id===drawer.id).entries.map(d=>d.sourceId),[cashReceipt.id])
    const day = new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(new Date(cashReceipt.createdAt))
    const tenderDay = await h.send('/api/strap/retail/day?date='+day,undefined,h.owner)
    assert.equal(tenderDay.value.totals.find(t=>t.tender==='cash').amountCents,9400)
    const renewal = (await h.send('/api/strap/reports/renewals',undefined,h.owner)).value.rows.find(r=>r.packId===cashReceipt.cartLines[0].packId)
    assert.equal(renewal.valueBasis.paidCents,2800)
    assert.equal(renewal.valueBasis.needsAllocation,false)

    const external = {classId:stretch.id,personId:other.id,dropInCents:2500,items:[{skuId:mat.id,quantity:1}],
      expectedCents:5500,tender:'external',reference:'synthetic-strap-cart-external',requestId:'cart-external'}
    await refused(h,checkout,external,desk.cookie,403,'staff_scope_required')
    const deniedPrice = {...external,classId:flow.id}
    await refused(h,checkout,deniedPrice,desk.cookie,403,'staff_right_required')
    await refused(h,checkout,{...external,expectedCents:5501},h.owner,409,'sale_price_changed')
    await refused(h,checkout,{...external,items:[{skuId:mat.id,quantity:4}],expectedCents:14500},h.owner,409,'insufficient_stock')
    await refused(h,checkout,{...external,tender:'cash',sessionId:drawer.id},h.owner,409,'drawer_location_mismatch')
    const full = {...deniedPrice,catalogVersionId:price.id,expectedCents:5800}
    delete full.dropInCents
    await refused(h,checkout,full,desk.cookie,409,'class_full')
    assert.deepEqual(await retail(),inventory,'full class leaves every receipt, drawer and stock row unchanged')
    await refused(h,checkout,external,buyer.cookie,403,'owner_required')
    await refused(h,checkout,external,coach.cookie,403,'retail_right_required')
    const concurrent = await Promise.all([h.send('/api/strap/command',{name:checkout,input:external},h.owner),h.send('/api/strap/command',{name:checkout,input:external},h.owner)])
    assert.ok(concurrent.some(r=>r.status===200))
    assert.ok(concurrent.every(r=>r.status===200 || r.status===409))
    const externalReceipt = await h.cmd(checkout,external)
    assert.equal(externalReceipt.tender,'external')
    assert.deepEqual(await h.cmd(checkout,external),externalReceipt)
    await refused(h,checkout,{...external,expectedCents:5501},h.owner,409,'staff_request_changed')
    assert.deepEqual((await retail()).cartReceipts.map(p=>p.id).sort(),[cashReceipt.id,externalReceipt.id].sort())
    const hidden = await h.send(`/app/retail?receipt=${externalReceipt.id}`,undefined,desk.cookie)
    assert.match(hidden.text,/This receipt is unavailable/)
    assert.doesNotMatch(hidden.text,/synthetic-strap-cart-external/)
    await grant('sale')
    const revoked = await form(h,checkout,path,cash,desk.cookie)
    assert.notEqual(revoked.status,303,'revoked booking access denies checkout replay')
    assert.equal((await h.state()).bookings.length,2)
  })
})
