import { requireClassRight, staffIdentity } from './staff-command-access';
import { requireAttendanceBooking } from './attendance-access';
import { canManageMakeup, authorizeMakeup } from './makeup-authority';
import { canManageGuest } from './guest-consent';
import { humanOwner, id, insist, integer, list, now, person, record, text, type RecordData, type State } from './types';
import { cancelTerms, cancellationEffect, insistBookingOpen, priorityOnly, windowOpen } from './booking-policy';
import type { Transaction } from './store';
import { chooseSpot, seatCapacity } from './spots';
import { appendPackEvent, bookingCredit, packCanSeat, packServiceEligible, packServiceOnly, planBlock } from './pack-credits';
import { packLocationEligible } from './locations';
import { debtorOf, guardianOf } from './households';
import { bookingHistory, staffReason } from './booking-history';
import { promote, promoteAll } from './waitlist';
export { promoteAll };

const waiverScope = (service: unknown) => String(service ?? '').trim().replace(/\s+/g,' ').toLowerCase();
export function currentWaivers(state: State) {
  const current = new Map<string,RecordData>();
  for(const w of list(state,'waiver').sort((a,b)=>a.version-b.version || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)))current.set(waiverScope(w.service),w);
  return [...current.values()];
}
export const latestWaiver = (state: State) => currentWaivers(state).find(w=>!w.service) ?? null;
export const currentWaiver = (state: State, documentId: unknown) => currentWaivers(state).find(w=>w.id===documentId) ?? null;
export const currentWaiverReceipt = (state: State, personId: string, waiver: RecordData) => list(state,'acknowledgement').some(a=>a.personId===personId && a.waiverId===waiver.id && (!waiver.requiresSignature || a.signature?.documentHash===waiver.documentHash) && (!a.validUntil || a.validUntil>now()));
export function acknowledged(state: State, personId: string, entry?: RecordData) {
  const service=waiverScope(entry?.service ?? entry?.title?.split(' · ')[0]);
  return currentWaivers(state).filter(w=>!w.service || entry && waiverScope(w.service)===service).every(w=>currentWaiverReceipt(state,personId, w));
}
/** Required signing policies for a new service enrollment, including renewal. */
export function signingMissing(state: State, personId: string, eligibleServices: string[]=[]) {
  const services=eligibleServices.map(waiverScope);
  return currentWaivers(state).filter(w=>w.requiresSignature && (!w.service || !services.length || services.includes(waiverScope(w.service))))
    .filter(w=>!currentWaiverReceipt(state,personId,w));
}
/** Newly enrolled service plans require the participant's own current completion. */
export function assertSigningEnrollments(state: State, before: Set<string>) {
  for(const pack of list(state,'pack').filter(p=>!before.has(p.id)))insist(!signingMissing(state,pack.personId,pack.eligibleServices ?? []).length,'waiver_signature_required',409);
}
/** Packs that can seat this member in this class, earliest expiring first: a
 * credit or plan visit (PLAN-002 hours, upcoming cap and period visits), the
 * class's service, and, inside a priority-only window, priority booking. */
export function eligiblePacks(state: State, personId: string, entry: RecordData) {
  return list(state,'pack').filter(p => p.personId === personId && packServiceEligible(p,entry) && p.expiresAt > entry.start && p.expiresAt > now()
    && (!priorityOnly(state,entry,p) || p.priorityBooking === true) && packCanSeat(state,p,entry))
    .sort((a,b) => a.expiresAt.localeCompare(b.expiresAt) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
export const eligiblePack = (state: State, personId: string, entry: RecordData) => eligiblePacks(state,personId,entry)[0];
/** The pack a member books with now: the first eligible pack whose own booking
 * window (its plan's rule, else the service or studio rule) is open. */
export function bookingPack(state: State, personId: string, entry: RecordData) {
  const packs = eligiblePacks(state,personId,entry);
  return packs.find(p => windowOpen(state,entry,p)) ?? packs[0] ?? null;
}
/** When no pack can seat: the member's first live plan for this class that
 * refuses it (PLAN-002 hours, upcoming cap or period visits), with its reason. */
export function planRefused(state: State, personId: string, entry: RecordData) {
  for (const pack of list(state,'pack').filter(p => p.personId === personId && packServiceEligible(p,entry) && p.expiresAt > entry.start && p.expiresAt > now())
    .sort((a,b) => a.expiresAt.localeCompare(b.expiresAt) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    const code = planBlock(state,pack,entry);
    if (code) return {pack,code};
  }
  const elsewhere = list(state,'pack').find(p => p.personId === personId && packServiceOnly(p,entry) && !packLocationEligible(p,entry) && p.expiresAt > entry.start && p.expiresAt > now());
  return elsewhere ? {pack:elsewhere,code:'plan_location_not_eligible'} : null;
}
function ownMember(tx: Transaction) {
  insist(tx.who.role === 'member' || tx.who.role === 'instructor','member_required',403);
  insist(tx.who.personId,'person_required',403);
  return person(tx.state,tx.who.personId);
}
/** MEM-002: a guardian books and signs for a participant of their household; nobody else's. */
function actingMember(tx: Transaction, participantId?: unknown) {
  if (participantId === undefined || participantId === '') return ownMember(tx);
  insist(tx.who.role === 'member' && tx.who.personId,'member_required',403);
  insist(guardianOf(tx.state,tx.who.personId,participantId),'person_not_found',404);
  return person(tx.state,participantId);
}
/** A seat in a room with spots takes the named spot, or the first free one. */
export function seat(tx: Transaction, booking: RecordData, entry: RecordData, pack: RecordData, spot = chooseSpot(tx.state,entry,undefined)) {
  tx.future(entry.start); tx.future(pack.expiresAt);
  appendPackEvent(tx,pack,{type:'reserve',credits:-1,bookingId:booking.id,classId:entry.id});
  const updated = {...booking,status:'booked',packId:pack.id,bookedAt:now(),...(spot ? {spot} : {})};
  tx.put('booking',updated); return updated;
}
export function book(tx: Transaction, input: Record<string,unknown>, forMember?: string) {
  if (forMember) {if(tx.who.role==='front-desk') requireAttendanceBooking(tx,forMember,[record(tx.state,input.classId,'class').locationId ?? 'studio']); else requireClassRight(tx,'booking',forMember,record(tx.state,input.classId,'class'));}
  const member = forMember ? person(tx.state,forMember) : actingMember(tx,input.participantId), entry = record(tx.state,input.classId,'class');
  insist(!entry.privatePersonId,'private_appointment_desk_review_required',403);
  insist(entry.status !== 'cancelled','class_cancelled',409);
  insist(entry.status === 'published' && entry.start > now(),'class_already_started',409);
  tx.future(entry.start);
  const pack = bookingPack(tx.state,member.id,entry), refused = pack ? null : planRefused(tx.state,member.id,entry);
  insistBookingOpen(tx,entry,!!pack,pack ?? refused?.pack);
  insist(acknowledged(tx.state,member.id,entry),'waiver_acknowledgement_required',409);
  insist(!list(tx.state,'booking').some(b => b.personId === member.id && b.classId === entry.id && b.status !== 'cancelled'),'already_booked',409);
  promote(tx,entry);
  const full = seatCapacity(tx.state,entry).onlineOpen === 0;
  const booking = {id:id(),classId:entry.id,personId:member.id,...(!forMember && member.id !== tx.who.personId ? {bookedBy:tx.who.personId} : {}),status:'waitlisted',capacityPool:'online',bookingChannel:'online',cancelTerms:cancelTerms(tx.state,entry,pack),createdAt:now(),sequence:tx.state.version+1};
  if (full) {
    insist(entry.waitlistAvailable !== false,'waitlist_unavailable',409);
    if (typeof entry.waitlistLimit === 'number' && entry.waitlistLimit > 0) {
      insist(list(tx.state,'booking').filter(row => row.classId === entry.id && row.status === 'waitlisted').length < entry.waitlistLimit,'waitlist_full',409);
    }
    tx.put('booking',booking); return booking;
  }
  insist(pack,refused?.code ?? 'eligible_credit_required',409);
  return seat(tx,booking,entry,pack,chooseSpot(tx.state,entry,input.spot));
}
/** SCHED-006: the effect shown before cancelling is the effect applied. The
 * owner acts for front desk with the fee-waiver right until STAFF-001. */
export function cancel(tx: Transaction, input: Record<string,unknown>, parentActionId?: string) {
  const booking = record(tx.state,input.id,'booking');
  const delegated = staffIdentity(tx.state,tx.who) && tx.who.role !== 'instructor';
  if (delegated) requireClassRight(tx,'booking',booking.personId,record(tx.state,booking.classId,'class'));
  insist(tx.who.role !== 'agent' && (delegated || tx.who.role === 'owner' || tx.who.personId === booking.personId || (tx.who.role === 'member' && guardianOf(tx.state,tx.who.personId,booking.personId)) || (booking.guestPackId && canManageGuest(tx.state,tx.who,booking)) || (booking.makeupCreditId && canManageMakeup(tx.state,tx.who,booking.personId))),'forbidden',403);
  const entry = record(tx.state,booking.classId,'class');
  insist(!entry.privatePersonId,'private_appointment_desk_review_required',403);
  insist(entry.start > now(),'cancellation_closed',409);
  tx.future(entry.start);
  insist(booking.status !== 'cancelled','already_cancelled',409);
  const effect = cancellationEffect(booking,entry), staff = delegated || tx.who.role === 'owner';
  if (booking.makeupCreditId) authorizeMakeup(tx,booking.personId);
  if (staff && booking.guestPackId) {
    text(input.reason,'guest_cancel_reason',500);
    insist(input.mode === 'early' || input.mode === 'late','invalid_cancel_choice');
    if (!effect.waivable) insist(input.mode === effect.timing,'invalid_cancel_choice');
  }
  if (input.terms !== undefined) insist(text(input.terms,'terms',40) === effect.key,'cancellation_terms_changed',409);
  if (booking.status === 'booked') { if (effect.timing === 'early') tx.future(effect.cutoffAt); else tx.reached(effect.cutoffAt); }
  let choice = effect.timing, waiver: Record<string,unknown> | null = null;
  if (effect.waivable && staff) {
    const mode = text(input.mode,'cancel_choice',10);
    insist(mode === 'late' || mode === 'early','invalid_cancel_choice');
    if (mode === 'early') {
      requireClassRight(tx,'fee-waiver',booking.personId,entry);
      choice = 'early';
      waiver = {reason:text(input.reason,'waiver_reason',500),by:tx.who.id,right:'fee-waiver',waivedFeeCents:effect.feeCents,creditReturnedByWaiver:!effect.creditReturned,at:now()};
    }
  } else if (effect.waivable) insist(input.mode === undefined || input.mode === 'late','fee_waiver_right_required',403);
  // An unpaid visit (SCHED-010) has no credit to return: cancelling releases it.
  const returned = booking.status === 'booked' && (!!booking.guestPackId || ((!!booking.packId || !!booking.makeupCreditId) && (choice === 'early' || effect.creditReturned)));
  const feeCents = choice === 'late' ? effect.feeCents : 0;
  if (booking.status === 'booked') {
    bookingCredit(tx,booking,returned ? {type:'restore',credits:1,bookingId:booking.id,classId:entry.id} : {type:'consume',credits:0,bookingId:booking.id,classId:entry.id,reason:'late_cancel'});
  }
  const cancellationId = id();
  if (feeCents > 0) tx.put('charge',{id:id(),personId:booking.sponsorId ?? debtorOf(tx.state,booking.personId),forPersonId:booking.personId,bookingId:booking.id,classId:entry.id,amountCents:feeCents,reason:'late_cancel_fee',cancellationId,createdAt:now(),createdBy:tx.who.id});
  const cancelled = {...booking,cancellationId,status:'cancelled',cancelledAt:now(),cancelledBy:tx.who.id,cancelledByRole:tx.who.role,
    cancellation:booking.status === 'booked' ? choice : 'waitlist',refunded:returned,feeCents,...(waiver ? {waiver} : {})};
  if (staff) staffReason(tx,input);
  tx.put('booking',cancelled); bookingHistory(tx,'cancel',booking,cancelled,input,{id:cancellationId,...(parentActionId ? {parentActionId} : {})}); promote(tx,entry); return cancelled;
}
export async function publishWaiver(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  insist(input.requiresSignature === undefined || typeof input.requiresSignature === 'boolean','invalid_signature_requirement');
  const documentText = text(input.text,'text',20_000);
  const documentHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(documentText)))].map(b => b.toString(16).padStart(2,'0')).join('');
  const service=input.service ? text(input.service,'service',160).trim().replace(/\s+/g,' ') : null;
  const validDays=input.validDays === undefined || input.validDays === '' ? null : integer(input.validDays,'validDays',1,3650);
  insist(!service || input.requiresSignature === true,'service_policy_requires_signature');
  const waiver = {id:id(),service,validDays,text:documentText,documentHash,requiresSignature:input.requiresSignature === true,createdAt:now(),createdBy:tx.who.id,version:list(tx.state,'waiver').length+1};
  tx.put('waiver',waiver); return waiver;
}
// Adapted latest-version receipt fence from Willow src/willow/documents.ts,
// acknowledge(), commit 5b116dba308ab2bad264a7662705c87b29304b1e.
export function acknowledgeWaiver(tx: Transaction, input: Record<string,unknown>) {
  const member = actingMember(tx,input.participantId), waiver = currentWaiver(tx.state,input.id);
  insist(waiver && waiver.id === input.id,'not_latest_version',409);
  insist(!currentWaiverReceipt(tx.state,member.id,waiver),'already_acknowledged',409);
  let signature: Record<string,unknown> | null = null;
  if(waiver.requiresSignature) {
    insist(tx.who.role === 'member' && tx.who.personId,'member_signature_required',403);
    insist(input.documentHash === waiver.documentHash,'document_changed',409);
    insist(input.confirm === true,'signature_confirmation_required');
    const signer = person(tx.state,tx.who.personId);
    const signerName = text(input.signerName,'signerName',160);
    insist(signerName === signer.name,'signer_name_mismatch');
    const household = member.id !== signer.id ? list(tx.state,'household').find(h => h.guardianIds.includes(signer.id) && h.participantIds.includes(member.id)) : null;
    signature = {method:'typed-affirmation',documentHash:waiver.documentHash,documentText:waiver.text,documentVersion:waiver.version,
      signerPersonId:signer.id,signerName,signerEmail:signer.email,participantName:member.name,confirmed:true,channel:'member-account',deviceContext:{kind:'authenticated-browser'},affirmationText:household ? 'I personally affirm this document as the recorded guardian. This does not authorize a payment.' : 'I personally affirm this exact document. This does not authorize a payment.',
      authority:household ? {kind:'recorded-guardian',householdId:household.id,revision:household.revision,evidence:{...household.guardianEvidence[signer.id]}} : {kind:'self'},
      meaning:'Personal affirmation of this exact document; legal enforceability and payment authorization are not asserted.'};
  }
  const createdAt = now();
  const receipt = {id:id(),personId:member.id,waiverId:waiver.id,createdAt,validUntil:waiver.validDays ? new Date(Date.parse(createdAt)+waiver.validDays*86400000).toISOString() : null,actorId:tx.who.id,...(signature ? {signature} : {}),...(member.id !== tx.who.personId ? {signedBy:tx.who.personId} : {})};
  tx.put('acknowledgement',receipt); promoteAll(tx); return receipt;
}
