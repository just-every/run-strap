import { sha256 } from '../../modules/import-kit/src/d1/index';
import { humanOwner, id, insist, list, now, person, record, text, type Actor, type RecordData, type State } from './types';
import { loadSystem, type Transaction } from './store';
import { seatCapacity } from './spots';
import { requireClassRight } from './staff-command-access';
import { acknowledged, currentWaivers, currentWaiverReceipt, eligiblePacks, signingMissing } from './bookings';
import { intakeMissing, requireIntake } from './intake';
import { createDeskMember } from './member-records';
import { classService, insistBookingOpen, windowOpen } from './booking-policy';
import { packServiceEligible, serviceKey } from './pack-credits';
import { introExpiresAt, introIdentityVerified, introOfferEligible } from './intro-offers';

/** The publisher the installer's first-run content writes; no operator has this id. */
export const FIRST_RUN_PUBLISHER = 'first-run';
const basis = (entry: RecordData) => sha256(JSON.stringify(entry));
const tokenHash = (token: unknown) => { insist(typeof token === 'string' && /^[0-9a-f]{64}$/.test(token),'selection_unavailable',410); return sha256(token); };
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(n=>n.toString(16).padStart(2,'0')).join('');
export function allowsEmbedding(url: URL) {
  return !url.username && !url.password &&
    (url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
}
export function embeddingOrigins(value: unknown) {
  insist(Array.isArray(value) && value.length > 0 && value.length <= 20,'exact_embedding_origins_required');
  return [...new Set(value.map(raw=>{
    const origin=text(raw,'embedding_origin',250);let url: URL;
    try { url=new URL(origin); } catch { insist(false,'invalid_embedding_origin'); }
    insist(url!.origin===origin && allowsEmbedding(url!),'exact_embedding_origin_required');
    return origin;
  }))];
}
export function saveWidgetSettings(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  insist(typeof input.enabled==='boolean' && input.confirm===true,'publication_confirmation_required');
  const installerWithoutEmbed = tx.who.id === FIRST_RUN_PUBLISHER && Array.isArray(input.origins) && input.origins.length === 0;
  const origins = installerWithoutEmbed ? [] : embeddingOrigins(input.origins);
  const previous = tx.state.records.get('widget-settings')?.data;
  insist(input.signupRequests===undefined || typeof input.signupRequests==='boolean','invalid_signup_setting');
  const saved={id:'widget-settings',publicationId:id(),enabled:input.enabled,signupRequests:input.signupRequests===true,origins,revision:(previous?.revision??0)+1,publishedAt:now(),publishedBy:tx.who.id};
  tx.put('widgetSettings',saved);tx.put('widgetPublicationEvent',{...saved,id:id(),settingsId:saved.id});
  tx.sql.push(tx.statement('DELETE FROM st_widget_signup_requests'));
  tx.sql.push(tx.statement('INSERT INTO st_widget_connections(id,publication_id) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET publication_id=excluded.publication_id',saved.publicationId));
  return saved;
}
export function publishWidgetClass(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);const entry=record(tx.state,input.classId,'class');
  insist(entry.status==='published' && !entry.privatePersonId && entry.start>now(),'public_class_required',409);
  insist(typeof input.approved==='boolean','publication_confirmation_required');
  const saved={id:'widget-class:'+entry.id,classId:entry.id,sourceBasis:basis(entry),description:text(input.description,'public_description',2000),approved:input.approved,publishedAt:now(),publishedBy:tx.who.id};
  tx.put('widgetClass',saved);tx.put('widgetPublicationEvent',{...saved,id:id(),publicationId:saved.id});return saved;
}
export function publishWidgetInstructor(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);const instructor=person(tx.state,input.instructorId);
  insist(instructor.role==='instructor','instructor_required');insist(typeof input.approved==='boolean','publication_confirmation_required');
  const bio = tx.who.id === FIRST_RUN_PUBLISHER && input.bio === undefined ? null : text(input.bio,'public_bio',2000);
  const saved={id:'widget-instructor:'+instructor.id,instructorId:instructor.id,publicName:text(input.publicName,'public_name',160),bio,approved:input.approved,publishedAt:now(),publishedBy:tx.who.id};
  tx.put('widgetInstructor',saved);tx.put('widgetPublicationEvent',{...saved,id:id(),publicationId:saved.id});return saved;
}
export async function widgetPublication(db: D1Database, state: State) {
  const settings=state.records.get('widget-settings')?.data;
  const connection=await db.prepare('SELECT publication_id FROM st_widget_connections WHERE id=1').first<{publication_id:string}>();
  insist(settings?.enabled && connection?.publication_id===settings.publicationId,'schedule_unavailable',404);
  // Removing the publishing owner also withdraws their public authority immediately. The installer's
  // first-run publication (first-run/apply.ts) stands until an owner saves these settings again.
  insist(settings.publishedBy===FIRST_RUN_PUBLISHER || await db.prepare("SELECT 1 FROM oa_operators WHERE id=? AND role='owner' AND status='active'").bind(settings.publishedBy).first(),'schedule_unavailable',404);
  return settings;
}
function publishedClass(state: State, classId: unknown) {
  const entry=record(state,classId,'class'),publication=state.records.get('widget-class:'+entry.id)?.data;
  const instructor=state.people.find(p=>p.id===entry.instructorId && p.active && !p.erasedAt && p.role==='instructor');
  const bio=state.records.get('widget-instructor:'+entry.instructorId)?.data;
  insist(entry.status==='published' && !entry.privatePersonId && entry.start>now() && publication?.approved && publication.sourceBasis===basis(entry),'class_publication_changed',409);
  return {entry,publication,bio:instructor && bio?.approved ? bio : null};
}
/** The studio's own origin is always allowed: that is the plain timetable page (/classes), never framed. */
export async function publicSchedule(db: D1Database, embeddingOrigin: string, ownOrigin?: string) {
  const {state}=await loadSystem(db),settings=await widgetPublication(db,state);
  insist(embeddingOrigin===ownOrigin || settings.origins.includes(embeddingOrigin),'embedding_origin_refused',403);
  const classes=list(state,'widgetClass').flatMap(publication=>{
    try {
      const {entry,bio}=publishedClass(state,publication.classId);
      return [{id:entry.id,title:entry.title,service:entry.service,start:entry.start,end:entry.end,timeZone:entry.timeZone??'UTC',description:publication.description,publicationKey:basis(publication),instructor:bio ? {name:bio.publicName,bio:bio.bio} : null,available:seatCapacity(state,entry).onlineOpen>0}];
    } catch { return []; }
  }).sort((a,b)=>a.start.localeCompare(b.start)||a.id.localeCompare(b.id));
  return {settings,classes};
}
export async function selectWidgetClass(db: D1Database, input: URLSearchParams, ownOrigin: string) {
  const origin=input.get('embeddingOrigin')??'',schedule=await publicSchedule(db,origin,ownOrigin);
  const choice=schedule.classes.find(c=>c.id===input.get('classId') && c.publicationKey===input.get('publicationKey'));
  insist(choice,'class_publication_changed',409);insist(choice.available,'class_full',409);
  const token=randomToken(),expiresAt=new Date(Date.now()+15*60_000).toISOString();
  await db.batch([
    db.prepare("DELETE FROM st_widget_selections WHERE expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')"),
    db.prepare('INSERT INTO st_widget_selections(token_hash,publication_id,class_id,class_basis,expires_at) VALUES(?,?,?,?,?)').bind(tokenHash(token),schedule.settings.publicationId,choice.id,choice.publicationKey,expiresAt),
  ]);
  return {token,expiresAt};
}
export async function widgetSelection(db: D1Database, state: State, token: unknown) {
  return widgetSelectionByHash(db,state,tokenHash(token));
}
async function widgetSelectionByHash(db: D1Database, state: State, hash: string) {
  const settings=await widgetPublication(db,state);
  const selection=await db.prepare("SELECT * FROM st_widget_selections WHERE token_hash=? AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND consumed_at IS NULL").bind(hash).first<RecordData>();
  insist(selection && selection.publication_id===settings.publicationId,'selection_unavailable',410);
  const selected=publishedClass(state,selection.class_id);
  insist(basis(selected.publication)===selection.class_basis,'class_publication_changed',409);
  insist(seatCapacity(state,selected.entry).onlineOpen>0,'class_full',409);
  return {...selected,selection};
}
export async function requestWidgetSignup(db: D1Database,token: unknown,input: URLSearchParams) {
  const {state}=await loadSystem(db),settings=await widgetPublication(db,state);
  insist(settings.signupRequests===true,'invitation_requests_disabled',403);
  const selected=await widgetSelection(db,state,token),name=text(input.get('name'),'name',160),email=text(input.get('email'),'email',254).toLowerCase();
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'invalid_email');
  insist(input.get('adultConfirmed')==='yes' && input.get('confirm')==='yes','personal_invitation_confirmation_required');
  await db.batch([
    db.prepare("DELETE FROM st_widget_signup_requests WHERE expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')"),
    db.prepare('INSERT INTO st_widget_signup_requests(selection_hash,selection_token,name,email,requested_at,expires_at) SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM st_erasure_journal WHERE identity_hash=?) ON CONFLICT(selection_hash) DO NOTHING').bind(tokenHash(token),String(token),name,email,now(),selected.selection.expires_at,sha256(email)),
  ]);
}
export async function approveWidgetSignup(tx: Transaction,input: Record<string,unknown>) {
  humanOwner(tx.who);insist(input.confirm===true,'invitation_review_required');
  const hash=text(input.id,'invitation_request',64),settings=await widgetPublication(tx.db,tx.state);
  insist(settings.signupRequests===true,'invitation_requests_disabled',403);
  const selected=await widgetSelectionByHash(tx.db,tx.state,hash);
  const request=await tx.db.prepare('SELECT * FROM st_widget_signup_requests WHERE selection_hash=?').bind(hash).first<RecordData>();
  insist(request && !request.person_id,'invitation_request_unavailable',409);
  insist(input.name===request.name && input.email===request.email,'invitation_request_changed',409);
  const member=await createDeskMember(tx,{name:request.name,email:request.email});
  tx.future(selected.selection.expires_at);
  tx.sql.push(tx.statement("INSERT INTO st_assert(value) SELECT CASE WHEN EXISTS(SELECT 1 FROM st_widget_signup_requests WHERE selection_hash=? AND person_id IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) THEN 1 ELSE 0 END",hash));
  tx.sql.push(tx.statement('UPDATE st_widget_signup_requests SET person_id=? WHERE selection_hash=?',member.id,hash));
  return member;
}
export function widgetAdult(state: State, personId: string) {
  person(state,personId);
  insist(!list(state,'household').some(h=>h.guardianIds?.length && h.participantIds?.includes(personId)) && !list(state,'contractAuthority').some(g=>g.personId===personId && g.kind==='minor-guardian' && !g.revokedAt && (!g.adultAt || g.adultAt>now())),'adult_personal_booking_required',403);
}
const introBookingTerms = (offer: RecordData) => ({id:offer.id,entitlement:{name:offer.name},priorityBooking:false});
const introCoversClass = (offer: RecordData, entry: RecordData, at: string) =>
  packServiceEligible(offer,entry) && entry.start < introExpiresAt(at,offer.days);

/** Personal prerequisites are read from current records, never from the selection. */
export function widgetPrerequisites(state: State, who: Actor, entry: RecordData, previewId: string | null = null) {
  const personId=who.personId!,member=person(state,personId),service=classService(entry),at=now();
  const packs=eligiblePacks(state,personId,entry);
  const classOffers=packs.length ? [] : list(state,'introOffer').filter(offer => offer.active && introCoversClass(offer,entry,at)
    && windowOpen(state,entry,introBookingTerms(offer)));
  const offers=classOffers.filter(offer=>introOfferEligible(state,personId,offer,at));
  const preview=list(state,'introPreview').find(p => p.id===previewId && p.personId===personId && p.createdBy===who.id
    && p.status==='preview' && p.validUntil>at && offers.some(offer=>offer.id===p.offerId));
  const additionalDocuments=preview ? signingMissing(state,personId,preview.eligibleServices) : [];
  return {
    memberName:member.name,
    documents:currentWaivers(state).filter(w=>!w.service || serviceKey(w.service)===serviceKey(service) || additionalDocuments.some(d=>d.id===w.id))
      .map((w): RecordData & {completed: boolean}=>({...w,completed:currentWaiverReceipt(state,personId,w)})),
    forms:intakeMissing(state,personId,preview ? preview.eligibleServices : [service]),
    hasAccess:packs.length>0,
    offers,preview,introVerificationNeeded:classOffers.length>0 && !introIdentityVerified(state,personId),
    invoices:list(state,'stripeInvoice').filter(i=>i.personId===personId && i.status==='open' && packs.some(p=>p.id===i.packId)).map(i=>({id:i.id,amountCents:i.amountCents})),
  };
}
function validateWidgetIntro(tx: Transaction, name: string, input: Record<string,unknown>, entry: RecordData) {
  const personId=tx.who.personId;
  insist(tx.who.role==='member' && personId,'member_required',403);
  widgetAdult(tx.state,personId);
  const preview=name==='intro.purchase' ? record(tx.state,input.id,'introPreview') : null;
  if (preview) insist(preview.personId===personId && preview.createdBy===tx.who.id,'intro_not_found',404);
  // Confirmation retries use the existing sale, even though it granted access.
  if (preview?.status==='purchased') return;
  const offer=record(tx.state,preview ? preview.offerId : input.offerId,'introOffer');
  insist(introCoversClass(offer,entry,now()),'intro_does_not_cover_selected_class',409);
  insistBookingOpen(tx,entry,false,introBookingTerms(offer));
  insist(acknowledged(tx.state,personId,entry),'waiver_acknowledgement_required',409);
  requireIntake(tx.state,personId,[classService(entry)]);
}
/** Selection adds no authority. Both established booking commands still run their own fences and staff audit. */
export async function validateWidgetCommand(tx: Transaction, name: string, input: Record<string,unknown>) {
  if (input.selection===undefined) return;
  const intro=name==='intro.preview' || name==='intro.purchase';
  insist(intro || name==='booking.book' || name==='booking.desk','selection_booking_required',403);
  const selected=await widgetSelection(tx.db,tx.state,input.selection);
  tx.future(selected.selection.expires_at);
  if (intro) {
    validateWidgetIntro(tx,name,input,selected.entry);
    return;
  }
  insist(selected.entry.id===input.classId && !input.participantId && !input.override && (!input.pay || input.pay==='auto') && !input.waitlist,'selection_changed',409);
  const memberId=name==='booking.book' ? tx.who.personId : String(input.personId??'');
  insist(memberId,'member_required',403);widgetAdult(tx.state,memberId);
  if(name==='booking.book')insist(input.adultConfirmed===true,'adult_personal_confirmation_required');
  else requireClassRight(tx,'booking',memberId,selected.entry);
  tx.sql.push(tx.statement("INSERT INTO st_assert(value) SELECT CASE WHEN consumed_at IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 1 ELSE 0 END FROM st_widget_selections WHERE token_hash=?",tokenHash(input.selection)));
  tx.sql.push(tx.statement('UPDATE st_widget_selections SET consumed_at=? WHERE token_hash=?',now(),tokenHash(input.selection)));
  input.selectionHash=tokenHash(input.selection);delete input.selection;
}
export const widgetSettingsView = async (db: D1Database, state: State, who: Actor) => who.role==='owner' && who.isOwner ? {
  settings:state.records.get('widget-settings')?.data??null,classes:list(state,'widgetClass'),instructors:list(state,'widgetInstructor'),
  connected:!!await db.prepare('SELECT 1 FROM st_widget_connections WHERE id=1 AND publication_id=?').bind(state.records.get('widget-settings')?.data.publicationId??'').first(),
  signupRequests:(await db.prepare("SELECT selection_hash AS id,selection_token AS selectionToken,person_id AS personId,name,email,requested_at AS requestedAt FROM st_widget_signup_requests WHERE expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') ORDER BY requested_at").all()).results,
} : null;
