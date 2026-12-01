import { sha256 } from '../../modules/import-kit/src/status/encoding';
import { localDate, mondayOf } from '../zone';
import { classService, windowOpen } from './booking-policy';
import { acknowledged, bookingPack } from './bookings';
import { checkAllocations, classFields } from './classes';
import { approveDraft } from './drafts';
import { intakeMissing } from './intake';
import { mailBasis, seriesBasis } from './series-model';
import { applyChangeNotices, changeImpact } from './series-effects';
import { schedulingConflicts } from './scheduling';
import { seatCapacity } from './spots';
import { studioSettings } from './studio';
import { qualifiedForService } from './substitutions';
import { humanOwner, id, insist, list, now, preparer, record, text, type RecordData, type State } from './types';
import type { Transaction } from './store';
import { mailNotConfigured, messageBody, putNotice, titleOf, whenText, type NoticeContext } from './notices';

/** Facts, not a forecast: each count retains the public source identities. */
export function demandEvidence(state: State, classIds?: string[]) {
  const bookings = list(state,'booking');
  return list(state,'class').filter(c => c.status === 'published' && (!classIds || classIds.includes(c.id))).map(c => {
    const seats = bookings.filter(b => b.classId === c.id), capacity = seatCapacity(state,c);
    return {classId:c.id,title:c.title,service:c.service,start:c.start,end:c.end,instructorId:c.instructorId,
      capacity:capacity.total,reserved:capacity.booked,offered:capacity.offered,open:capacity.totalOpen,
      waiting:seats.filter(b => b.status === 'waitlisted').length,
      attended:seats.filter(b => b.attendance === 'attended').length,noShows:seats.filter(b => b.attendance === 'no_show').length,
      bookings:seats.map(b => ({id:b.id,status:b.status,attendance:b.attendance ?? null})),
      substitutions:c.substitutionHistory ?? []};
  }).sort((a,b) => a.classId.localeCompare(b.classId));
}

/** Recorded exceptions are private only as to their reasons (SCHED-003). */
export function demandAvailability(state: State) {
  return list(state,'unavailability').filter(r => r.status === 'active').map(r => ({id:r.id,resourceKind:r.resourceKind,resourceId:r.resourceId,resourceName:r.resourceName,start:r.start,end:r.end}));
}
async function demandBasis(state: State) {
  return JSON.stringify({schedule:await seriesBasis(state),
    qualifications:list(state,'substitutionQualification').sort((a,b) => a.id.localeCompare(b.id))});
}
function availableInstructors(state: State, entry: RecordData, excluded: string[]) {
  return state.people.filter(p => p.role === 'instructor' && p.active && !p.erasedAt).map(p => ({
    instructorId:p.id,instructorName:p.name,
    available:!schedulingConflicts([{...entry,instructorId:p.id,instructorName:p.name}],list(state,'class').filter(c => c.status !== 'cancelled' && !excluded.includes(c.id)),list(state,'unavailability')).length,
    studioQualified:qualifiedForService(state,p.id,entry.service),
  }));
}

function waitlistRecipients(state: State, entry: RecordData, sourceIds: string[]) {
  const at = now();
  if (entry.start <= at || !seatCapacity(state,entry).onlineOpen) return [];
  const liveSources = new Set(list(state,'class').filter(c => sourceIds.includes(c.id) && c.status === 'published' && c.start > at).map(c => c.id));
  const waiting = new Set(list(state,'booking').filter(b => b.status === 'waitlisted' && liveSources.has(b.classId)).map(b => b.personId));
  return state.people.filter(p => {
    if (p.role !== 'member' || !p.active || p.erasedAt || !p.email || !waiting.has(p.id)) return false;
    const pack = bookingPack(state,p.id,entry);
    return !!pack && windowOpen(state,entry,pack) && acknowledged(state,p.id,entry)
      && !intakeMissing(state,p.id,[classService(entry)]).length;
  }).map(p => p.id).sort();
}

function additionalClassImpact(state: State, entry: RecordData, sources: string[]) {
  const recipients = waitlistRecipients(state,entry,sources), title = titleOf(entry);
  const place = [entry.location ?? studioSettings(state)?.location ?? 'Studio',entry.room].filter(Boolean).join(', ');
  const waitlistNotice = {
    audienceKey:sha256(JSON.stringify(recipients)),
    subject:`Additional class: ${title}`,
    body:messageBody(state,`The studio added ${title} on ${whenText(state,entry.start,entry.timeZone)} at ${place}. Book while spots are available. Your original waitlist positions stay the same.`,[]),
  };
  return {classes:[],bookings:0,members:recipients.length,notices:recipients.length,emails:0,creditsChanged:0,moneyMoved:0,key:id(),waitlistNotice};
}

function reviewedWaitlist(state: State, draft: RecordData) {
  if (draft.recommendation.action !== 'additional') return {recipients:[],changed:false};
  const recipients = waitlistRecipients(state,draft.classes[0],draft.recommendation.evidence.map((c: RecordData) => c.classId));
  const key = draft.impact.waitlistNotice?.audienceKey;
  return {recipients,changed:key ? key !== sha256(JSON.stringify(recipients)) : recipients.length > 0};
}

/** The connected agent supplies the proposal; Strap freezes its cited facts and
 * evaluates it with the same capacity, credit, resource and notification rules. */
export async function prepareRecommendation(tx: Transaction, input: Record<string,unknown>, context: NoticeContext = {}) {
  preparer(tx.who);
  const action = text(input.action,'recommendation_action',20);
  insist(['additional','retime','coverage'].includes(action),'invalid_recommendation_action');
  insist(Array.isArray(input.sourceClassIds) && input.sourceClassIds.length > 0 && input.sourceClassIds.length <= 100,'source_classes_required');
  const sources = [...new Set(input.sourceClassIds.map(value => text(value,'source_class_id',100)))];
  for (const source of sources) insist(record(tx.state,source,'class').status === 'published','published_source_required');
  const reason = text(input.reason,'recommendation_reason',1000), proposal = input.proposal as Record<string,unknown>;
  insist(proposal && typeof proposal === 'object' && !Array.isArray(proposal),'invalid_recommendation_proposal');
  const before = action === 'additional' ? null : record(tx.state,input.classId,'class');
  if (before) {
    insist(before.status === 'published' && before.start > now(),'class_must_be_future',409);
    insist(sources.includes(before.id),'target_must_be_cited');
    insist(Object.keys(proposal).every(key => (action === 'coverage' ? ['instructorId'] : ['start','end']).includes(key)),'invalid_recommendation_change');
  }
  const fields = classFields(tx,{...(before ?? {}),...proposal});
  const zone = fields.timeZone ?? studioSettings(tx.state)?.timeZone ?? 'UTC', date = localDate(fields.start,zone);
  const after: RecordData = {...(before ?? {}),...fields,id:before?.id ?? fields.id,localDate:date,week:mondayOf(date)};
  insist(!before || (action === 'coverage' ? after.instructorId !== before.instructorId : after.start !== before.start || after.end !== before.end),'recommendation_has_no_change');
  if (action === 'coverage') insist(qualifiedForService(tx.state,after.instructorId,after.service),'substitution_qualification_required',409);
  const evidence = demandEvidence(tx.state,sources);
  insist(evidence.some(c => c.service === after.service),'matching_service_source_required');
  checkAllocations(tx,[after],before ? [before.id] : []);
  const change = before ? changeImpact(tx.state,[before],[after]) : null;
  for (const c of change?.classes ?? []) for (const b of c.bookings) b.body += ` Reason: ${reason}.`;
  const impact = change ? {...change,key:id()} : additionalClassImpact(tx.state,after,sources);
  const waitlistOutreach = !before && impact.notices > 0;
  const recommendation = {action,reason,evidence,availability:demandAvailability(tx.state),
    instructors:availableInstructors(tx.state,after,before ? [before.id] : []),
    notification:waitlistOutreach ? 'in-app-waitlist' : impact.bookings ? 'in-app-and-email' : 'no-affected-reservations',
    email:waitlistOutreach ? 'In-app only' : context.mailConfigured ? 'configured; provider outcome recorded after approval' : mailNotConfigured};
  const draft = {id:id(),type:'classes',status:'draft',week:after.week,classes:[after],before,impact,recommendation,
    demandBasis:await demandBasis(tx.state),mailBasis:mailBasis(context),createdAt:now(),createdBy:tx.who.id,createdByRole:tx.who.role};
  tx.put('draft',draft); return draft;
}

export async function approveRecommendation(tx: Transaction, input: Record<string,unknown>, context: NoticeContext = {}) {
  humanOwner(tx.who);
  const draft = record(tx.state,input.id,'draft');
  insist(draft.recommendation,'recommendation_required');
  insist(input.impact === draft.impact.key && input.notification === draft.recommendation.notification,'recommendation_preview_changed',409);
  if (draft.status === 'approved') return {id:draft.id,status:'approved',classes:draft.classes};
  insist(draft.demandBasis === await demandBasis(tx.state) && draft.mailBasis === mailBasis(context),'recommendation_facts_changed',409);
  const {recipients,changed} = reviewedWaitlist(tx.state,draft);
  insist(!changed,'recommendation_facts_changed',409);
  checkAllocations(tx,draft.classes,draft.before ? [draft.before.id] : []);
  if (draft.before) changeImpact(tx.state,[draft.before],draft.classes);
  approveDraft(tx,draft);
  const at = now();
  for (const entry of draft.classes) {
    const provenance = {id:draft.id,originalInstructorId:draft.before?.instructorId,instructorId:entry.instructorId,approvedAt:at,approvedBy:tx.who.id,source:'demand-recommendation'};
    tx.put('class',{...entry,status:'published',recommendationId:draft.id,...(draft.before ? {updatedAt:at,updatedBy:tx.who.id} : {draftId:draft.id,publishedAt:at}),
      ...(draft.recommendation.action === 'coverage' ? {substitution:provenance,substitutionHistory:[...(entry.substitutionHistory ?? []),provenance]} : {})});
  }
  if (draft.before) applyChangeNotices(tx,draft,context);
  for (const personId of recipients) {
    const {subject,body} = draft.impact.waitlistNotice;
    putNotice(tx,{id:`notice:recommendation:${draft.id}:${personId}`,personId,classId:draft.classes[0].id,recommendationId:draft.id,subject,body},true);
  }
  return {id:draft.id,status:'approved',classes:draft.classes};
}

export async function recommendationReview(state: State, draft: RecordData, owner: boolean) {
  if (draft.status !== 'draft') return {stale:false};
  if (draft.demandBasis !== await demandBasis(state)) return {stale:true};
  const {recipients,changed} = reviewedWaitlist(state,draft);
  return {stale:changed,...(owner && !changed && recipients.length ? {noticeRecipients:recipients} : {})};
}
