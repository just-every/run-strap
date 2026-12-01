import { freezeStaffVisible } from './freezes';
import { terminationReasons } from './termination-reasons';
import { cancellationPreviewStale, cancellationStaffVisible, cancellationWithdrawals, mayWithdrawCancellation } from './contract-cancellations';
import { locations } from './locations';
import { memberRecordVisible } from './member-records';
import { classRightVisible } from './staff-command-access';
import { staffAccess, hasStaffRight } from './staff-rights';
import { list, type Actor, type State } from './types';
import { cancellationEffect } from './booking-policy';
import { seatCapacity } from './spots';
import { guestWaiversSigned } from './guest-bookings';
import { packSummary } from './pack-credits';
import { checkinBookingVersion } from './attendance';

/** Operational staff receive no ledger, payer, private conflict reason or pay data. */
export async function staffDeskSnapshot(state: State, who: Actor) {
  const access = staffAccess(state,who);
  const members = state.people.filter(p => p.role === 'member' && !p.erasedAt && memberRecordVisible(state,who,p.id));
  const classes = list(state,'class').filter(c => !c.privatePersonId && members.some(p =>
    classRightVisible(state,who,'booking',p.id,c) || classRightVisible(state,who,'check-in',p.id,c)));
  const classIds = new Set(classes.map(c => c.id));
  const bookings = list(state,'booking').filter(b => classIds.has(b.classId) && members.some(p => p.id === b.personId)
    && (classRightVisible(state,who,'booking',b.personId,state.records.get(b.classId)!.data) || classRightVisible(state,who,'check-in',b.personId,state.records.get(b.classId)!.data)))
    .map(b => ({id:b.id,personId:b.personId,classId:b.classId,status:b.status,packId:b.packId,attendance:b.attendance,checkedInAt:b.checkedInAt,cancellation:b.cancellation,refunded:b.refunded,
      canCheckIn:classRightVisible(state,who,'check-in',b.personId,state.records.get(b.classId)!.data),
      checkinVersion:checkinBookingVersion(b),
      ...(state.records.get(b.classId)!.data.start > new Date().toISOString() && b.status !== 'cancelled' ? {cancelEffect:cancellationEffect(b,state.records.get(b.classId)!.data)} : {})}));
  const packs = list(state,'pack').filter(p => members.some(m => m.id === p.personId) && memberRecordVisible(state,who,p.personId,p.locationId ?? 'studio')).map(p => ({id:p.id,personId:p.personId,credits:p.credits,remaining:p.remaining,expiresAt:p.expiresAt,eligibleServices:p.eligibleServices,entitlement:p.entitlement,summary:packSummary(state,p)}));
  const namedGuestDesk = members.flatMap(host => {
    const availableClasses = classes.filter(c => c.status === 'published' && c.start > new Date().toISOString() && classRightVisible(state,who,'booking',host.id,c));
    const seats = list(state,'booking').filter(b => b.guestName && b.sponsorId === host.id && b.status === 'booked').flatMap(b => {
      const entry = state.records.get(b.classId)?.data;
      if (!entry || entry.status !== 'published' || entry.end <= new Date().toISOString()) return [];
      const canBook = classRightVisible(state,who,'booking',host.id,entry), canCheckIn = classRightVisible(state,who,'check-in',host.id,entry);
      if (!canBook && !canCheckIn) return [];
      return [{id:b.id,classId:entry.id,title:entry.title,guestName:b.guestName,guestWaiverSigned:guestWaiversSigned(state,b,entry),attended:!!b.checkedInAt,canBook,canCheckIn}];
    });
    const guestPacks = list(state,'pack').filter(p => p.personId === host.id && p.guestTerms && p.expiresAt > new Date().toISOString()).map(p => ({id:p.id,credits:p.credits,entitlement:{name:p.entitlement?.name}}));
    const drafts = list(state,'guestBookingDraft').filter(d => d.actorId === who.id && d.sponsorId === host.id && d.guestName && d.status === 'preview' && availableClasses.some(c => c.id === d.classId))
      .map(d=>({id:d.id,guestName:d.guestName,classId:d.classId,cancelTerms:d.cancelTerms}));
    return [{personId:host.id,classes:availableClasses,packs:guestPacks,seats,drafts}];
  });
  const rightForPack=(right: 'membership-sale'|'contract-change',packId: string) => {const p=state.records.get(packId)?.data;return p && hasStaffRight(state,who,right,p.personId,p.locationId ?? 'studio');};
  return {namedGuestDesk,freezePacks:list(state,'pack').filter(p=>freezeStaffVisible(state,who,p.id)).map(p=>({id:p.id,personId:p.personId,credits:p.credits,remaining:p.remaining,expiresAt:p.expiresAt,entitlement:p.entitlement})),collectionLocations:locations(state).filter(l=>hasStaffRight(state,who,'collection',undefined,l.id)).map(l=>({id:l.id,name:l.name})),staffRecurring:list(state,'recurringTerms').filter(t => rightForPack('membership-sale',t.packId) || rightForPack('contract-change',t.packId)),staffTerminationContracts:list(state,'recurringTerms').filter(t=>t.acceptedAt&&t.currentPackId&&cancellationStaffVisible(state,who,t.currentPackId)).map(t=>({id:t.id,packId:t.currentPackId,personId:t.personId})),terminationReasonCodes:hasStaffRight(state,who,'contract-change')?terminationReasons(state).filter(r=>r.active):[],staffContracts:await Promise.all(list(state,'contractCancellation').filter(c => cancellationStaffVisible(state,who,c.packId)).map(async c=>({...c,canWithdraw:mayWithdrawCancellation(state,who,c)&&c.status==='scheduled'&&c.effectiveAt>new Date().toISOString(),stale:await cancellationPreviewStale(state,c)}))),staffCancellationWithdrawals:await cancellationWithdrawals(state,who),classes:classes.map(c => ({...c,occupancy:seatCapacity(state,c)})),bookings,packs,
    cancellationReasons:state.records.get('cancellation-reasons')?.data.reasons ?? ['Sick','Schedule conflict','Other'],
    staffPermissions:access?.enabled ? Object.keys(access.rights).filter(right => access.rights[right as keyof typeof access.rights]?.enabled) : []};
}
