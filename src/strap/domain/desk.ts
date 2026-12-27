import { requireClassRight } from './staff-command-access';
import { debtorOf } from './households';
import { humanOwner, id, instant, insist, integer, list, now, person, record, text, type Actor, type RecordData, type State } from './types';
import type { Transaction } from './store';
import { acknowledged, bookingPack, planRefused, seat } from './bookings';
import { bookingWindow, cancelTerms, classService, insistBookingOpen, priorityOnly } from './booking-policy';
import { appendPackEvent, packCanSeat, packServiceEligible } from './pack-credits';
import { countsCredits } from './entitlements';
import { chooseSpot, seatCapacity } from './spots';
import { bookingHistory } from './booking-history';
import { promote } from './waitlist';
import { hasStaffRight } from './staff-rights';
import { locationOf, placed } from './locations';
import { currentProductVersion } from './product-catalog';
import { cartStockLines, recordCartMerchandise } from './inventory';
import { postDrawerTender } from './drawer';
import { confirmBooking } from './notices';

// SCHED-010 front-desk booking. Until STAFF-001 the human owner operates the
// desk and alone holds the booking and override rights. A desk booking names
// how the visit is paid: the earliest-expiring eligible credit (auto), a chosen
// eligible pack, a drop-in or pack sold in the same checkout, or an unpaid
// visit. A sale creates the member's pack, its charge and, with a reference, a
// payment recorded as received outside Strap (never a card charge: BILL-002
// carries cards and phone payment links). A drop-in is one credit for this
// class's service that ends when the class ends. An unpaid visit holds a seat
// with no credit; the member's next purchased pack (not a drop-in) that is
// eligible for it settles it once, earliest class first, with one debit.
// Without the override, desk bookings keep the member fences (waiver,
// duplicate, booking window, capacity, credit); with an override reason the
// owner books past a full roster or outside the window, and the booking keeps
// who overrode, the reason and each bypassed policy.
const pays = ['auto','pack','drop-in','sell-pack','unpaid'];

function usable(tx: Transaction, pack: RecordData, personId: string, entry: RecordData) {
  return pack.personId === personId && packCanSeat(tx.state,pack,entry) && packServiceEligible(pack,entry) && pack.expiresAt > entry.start && pack.expiresAt > now()
    && (!priorityOnly(tx.state,entry,pack) || pack.priorityBooking === true);
}

type CartFunding = {paymentId: string; chargeId: string; publishedPrice: boolean};

function sell(tx: Transaction, personId: string, entry: RecordData, dropIn: boolean, input: Record<string,unknown>, cart?: CartFunding) {
  const credits = dropIn ? 1 : integer(input.credits,'credits',1,10_000);
  const amountCents = integer(input.amountCents,'amountCents',0,100_000_000);
  const expiresAt = dropIn ? entry.end : instant(input.expiresAt,'expiresAt');
  insist(expiresAt > entry.start && expiresAt > now(),'sale_must_cover_this_class');
  tx.future(expiresAt);
  const pack = {id:id(),personId,kind:dropIn ? 'drop-in' : 'pack',eligibleServices:dropIn ? [classService(entry)] : [],priorityBooking:false,creditLedgerVersion:1,creditRevision:0,
    credits,remaining:0,amountCents,expiresAt,soldAtDesk:true,soldBy:tx.who.id,createdAt:now(),
    ...(cart ? {locationId:locationOf(entry),eligibleLocations:[locationOf(entry)],cartPaymentId:cart.paymentId} : {})};
  tx.put('pack',pack);
  appendPackEvent(tx,pack,{type:'grant',credits});
  const payerId = debtorOf(tx.state,personId);
  tx.put('charge',{id:cart?.chargeId ?? id(),personId:payerId,...(payerId === personId ? {} : {forPersonId:personId}),packId:pack.id,amountCents,createdAt:now(),createdBy:tx.who.id,
    ...(cart ? {locationId:locationOf(entry)} : {})});
  if (input.reference !== undefined && input.reference !== '') {
    const reference = text(input.reference,'reference',160);
    insist(!list(tx.state,'payment').some(p => p.reference === reference),'payment_reference_used',409);
    tx.put('payment',{id:id(),personId,amountCents,reference,packId:pack.id,createdAt:now(),recordedBy:tx.who.id});
  }
  if (!dropIn) settleUnpaid(tx,record(tx.state,pack.id,'pack'));
  return record(tx.state,pack.id,'pack');
}

/** The next eligible purchase settles each unpaid visit once, earliest first. */
export function settleUnpaid(tx: Transaction, pack: RecordData) {
  if (pack.kind === 'drop-in') return;
  const classes = new Map(list(tx.state,'class').map(c => [c.id,c]));
  const open = list(tx.state,'booking').filter(b => b.personId === pack.personId && b.status === 'booked' && b.unpaid && !b.packId && b.attendance !== 'excused')
    .sort((a,b) => classes.get(a.classId)!.start.localeCompare(classes.get(b.classId)!.start) || a.id.localeCompare(b.id));
  for (const visit of open) {
    const entry = classes.get(visit.classId)!, current = record(tx.state,pack.id,'pack');
    if (!packCanSeat(tx.state,current,entry) || !packServiceEligible(current,entry) || current.expiresAt <= entry.start) continue;
    appendPackEvent(tx,current,{type:'reserve',credits:countsCredits(current) ? -1 : 0,bookingId:visit.id,classId:entry.id,reason:'unpaid_visit_settled'});
    if (visit.attendance === 'attended' || visit.attendance === 'no_show') appendPackEvent(tx,current,{type:'consume',credits:0,bookingId:visit.id,classId:entry.id,reason:'unpaid_visit_settled'});
    tx.put('booking',{...visit,packId:pack.id,settledAt:now(),settledByPackId:pack.id});
  }
}

export function deskBook(tx: Transaction, input: Record<string,unknown>) {
  return bookDeskVisit(tx,input);
}

function bookDeskVisit(tx: Transaction, input: Record<string,unknown>, cart?: CartFunding) {
  if (!['owner','front-desk','manager'].includes(tx.who.role)) humanOwner(tx.who);
  const member = person(tx.state,input.personId), entry = record(tx.state,input.classId,'class');
  requireClassRight(tx,'booking',member.id,entry);
  if (input.override) requireClassRight(tx,'override',member.id,entry);
  if (['drop-in','sell-pack'].includes(String(input.pay))) {
    requireClassRight(tx,'sale',member.id,entry);
    if (!cart?.publishedPrice) requireClassRight(tx,'price',member.id,entry);
  }
  insist(!entry.privatePersonId,'private_appointment_desk_review_required',403);
  insist(member.role === 'member','member_required');
  insist(entry.status !== 'cancelled','class_cancelled',409);
  insist(entry.status === 'published' && entry.start > now(),'class_already_started',409);
  tx.future(entry.start);
  const channel = text(input.channel ?? 'desk','channel',30);
  insist(['desk','phone','inbox'].includes(channel),'invalid_channel');
  const pay = text(input.pay ?? 'auto','pay',20);
  insist(pays.includes(pay),'invalid_pay');
  const override = input.override === undefined || input.override === '' ? null : text(input.override,'override_reason',500);
  insist(acknowledged(tx.state,member.id,entry),'waiver_acknowledgement_required',409);
  insist(!list(tx.state,'booking').some(b => b.personId === member.id && b.classId === entry.id && b.status !== 'cancelled'),'already_booked',409);
  const bypassed: string[] = [];
  const sold = pay === 'drop-in' || pay === 'sell-pack' ? sell(tx,member.id,entry,pay === 'drop-in',input,cart) : null;
  const chosen = pay === 'pack' ? record(tx.state,input.packId,'pack') : null;
  // The booking window, as members meet it (the paying plan's rule first), unless the owner overrides it.
  const planned = sold ?? chosen ?? (pay === 'auto' ? bookingPack(tx.state,member.id,entry) : null);
  const window = bookingWindow(tx.state,entry,planned), at = now();
  const priority = sold ? false : planned?.priorityBooking === true;
  const opensAt = priority && window.priorityOpensAt ? window.priorityOpensAt : window.opensAt;
  const outside = at >= window.closesAt ? `booking window closed at ${window.closesAt}` : opensAt && at < opensAt ? `booking window opens at ${opensAt}` : null;
  if (outside && override) { bypassed.push(outside); if (at >= window.closesAt) tx.reached(window.closesAt); else tx.future(opensAt!); }
  else insistBookingOpen(tx,entry,priority,planned);
  // Existing eligible online waiters keep priority over an unallocated online seat.
  promote(tx,entry);
  const capacity = seatCapacity(tx.state,entry);
  const base = {id:id(),classId:entry.id,personId:member.id,status:'waitlisted',bookingChannel:channel,madeBy:tx.who.id,madeByRole:tx.who.role,right:'booking',
    cancelTerms:cancelTerms(tx.state,entry,planned),createdAt:now(),sequence:tx.state.version+1};
  if (capacity.totalOpen === 0 && !override) {
    // MSG-004: a full class takes the member onto the end of its online waitlist.
    insist(input.waitlist === true,'class_full',409);
    const waiter = {...base,capacityPool:'online'}; tx.put('booking',waiter); bookingHistory(tx,'waitlist',waiter,waiter,input); return waiter;
  }
  insist(input.waitlist !== true,'waitlist_spot_opened',409);
  if (capacity.totalOpen === 0) bypassed.push(`class full (${capacity.booked} of ${capacity.total})`);
  if (chosen) insist(usable(tx,chosen,member.id,entry),'pack_not_eligible',409);
  const pack = planned;
  insist(pack || pay === 'unpaid',(pay === 'auto' ? planRefused(tx.state,member.id,entry)?.code : null) ?? 'eligible_credit_required',409);
  // Past a full roster a spot is assigned only when one is named and free.
  const spot = capacity.totalOpen === 0 ? (input.spot ? chooseSpot(tx.state,entry,input.spot) : null) : chooseSpot(tx.state,entry,input.spot);
  const booking = {...base,capacityPool:capacity.heldOpen > 0 || capacity.totalOpen === 0 ? 'held' : 'online',payment:pay,...(sold ? {soldPackId:sold.id} : {}),
    ...(bypassed.length ? {override:{by:tx.who.id,role:tx.who.role,right:'override',reason:override,bypassed,at:now()}} : {})};
  if (pack) return seat(tx,booking,entry,pack,spot);
  const visit = {...booking,status:'booked',unpaid:true,packId:null,bookedAt:now(),...(spot ? {spot} : {})};
  tx.put('booking',visit); return visit;
}

export function authorizeDeskCart(tx: Transaction, input: Record<string,unknown>) {
  insist(['owner','front-desk','manager'].includes(tx.who.role),'retail_right_required',403);
  insist(Object.keys(input).every(key => ['requestId','personId','classId','catalogVersionId','dropInCents','items','tender','reference','sessionId','expectedCents'].includes(key)), 'invalid_cart_input');
  const member = person(tx.state,input.personId), entry = record(tx.state,input.classId,'class');
  insist(!entry.privatePersonId,'private_appointment_desk_review_required',403);
  requireClassRight(tx,'sale',member.id,entry);
  requireClassRight(tx,'booking',member.id,entry);
  if (input.catalogVersionId === undefined) requireClassRight(tx,'price',member.id,entry);
  return {member,entry};
}

function cartPriceFits(version: RecordData, entry: RecordData) {
  return version.kind === 'finite-pack' && version.credits === 1 && version.amountCents > 0 && packServiceEligible(version,entry);
}

export function deskCartOptions(s: State, who: Actor) {
  const members = s.people.filter(p => p.active && !p.erasedAt && p.role === 'member');
  const prices = list(s,'productCatalog').filter(p => p.active).map(p => record(s,p.versionId,'productCatalogVersion'));
  return list(s,'class').filter(c => !c.privatePersonId && c.status === 'published' && c.start > now())
    .sort((a,b) => a.start.localeCompare(b.start))
    .flatMap(entry => {
      const locationId = locationOf(entry);
      const allowed = members.filter(p => hasStaffRight(s,who,'sale',p.id,locationId,'class') && hasStaffRight(s,who,'booking',p.id,locationId,'class'));
      if (!allowed.length) return [];
      return [{id:entry.id,title:entry.title,start:entry.start,...placed(s,entry),
        members:allowed.map(p => ({id:p.id,name:p.name,canPrice:hasStaffRight(s,who,'price',p.id,locationId,'class')})),
        prices:prices.filter(v => cartPriceFits(v,entry)).map(v => ({id:v.id,name:v.name,amountCents:v.amountCents}))}];
    });
}

export function runDeskCart(tx: Transaction, input: Record<string,unknown>, preview: boolean) {
  const {member,entry} = authorizeDeskCart(tx,input), locationId = locationOf(entry);
  const requestId = text(input.requestId,'request_id',100);
  const version = input.catalogVersionId === undefined ? null : currentProductVersion(tx.state,input.catalogVersionId);
  insist(!version || input.dropInCents === undefined && cartPriceFits(version,entry),'cart_drop_in_price_ineligible',409);
  const unitCents = integer(version?.amountCents ?? input.dropInCents,'drop_in_price',1,100_000_000);
  const tender = text(input.tender,'tender',20), reference = text(input.reference,'tender_reference',160);
  insist(['cash','external'].includes(tender),'external_or_cash_only');
  insist(!list(tx.state,'payment').some(p => p.reference === reference),'payment_reference_used',409);
  const stock = cartStockLines(tx.state,locationId,input.items);
  const dropIn = {name:entry.title, classId:entry.id, quantity:1, unitCents, amountCents:unitCents,
    ...(version ? {catalogVersionId:version.id} : {})};
  const amountCents = integer(unitCents + stock.reduce((n,line) => n + line.amountCents,0),'sale_total',1,100_000_000);
  if (!preview) insist(input.expectedCents === amountCents,'sale_price_changed',409);
  const paymentId = id(), chargeId = id(), createdAt = now();
  const booking = bookDeskVisit(tx,{personId:member.id,classId:entry.id,pay:'drop-in',amountCents:unitCents},{paymentId,chargeId,publishedPrice:!!version});
  insist(booking.status === 'booked' && 'packId' in booking && booking.packId,'class_full',409);
  const drawer = postDrawerTender(tx,input.sessionId,locationId,tender,amountCents,paymentId,'sale');
  const sessionId = drawer?.sessionId ?? null;
  const personId = debtorOf(tx.state,member.id);
  const payment = {id:paymentId,personId,...(personId === member.id ? {} : {forPersonId:member.id}),
    locationId,tender,reference,amountCents,createdAt,sessionId,recordedBy:tx.who.id};
  const merchandise = recordCartMerchandise(tx,stock,payment);
  const cartLines = [{...dropIn,bookingId:booking.id,packId:booking.packId,chargeId},...merchandise];
  tx.put('payment',{...payment,cartLines});
  // Review stages the same records and exercises their validation without committing.
  if (preview) return {id:requestId,personId:member.id,classId:entry.id,locationId,tender,reference,sessionId,amountCents,
    status:'desk_cart_review',cartLines:[dropIn,...stock]};
  confirmBooking(tx,booking);
  const {forPersonId,...receipt} = payment;
  return {...receipt,personId:forPersonId ?? personId,cartLines};
}
