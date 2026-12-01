import { cancellationBlocks } from './contract-cancellations';
import { planStart } from './entitlements';
import { packFreezeBlocks } from './freezes';
import { locationById, packLocationEligible } from './locations';
import { putNotice, reserveMail } from './notices';
import { permission, preferencesOf, type MarketingChannel } from './preferences';
import { wallStart } from './series-model';
import type { Transaction } from './store';
import { humanOwner, id, insist, list, now, record, text, type Actor, type RecordData, type State } from './types';

const kind = 'studioAnnouncement';
const recipientKind = 'announcementRecipient';

export const connectedAnnouncementOrigin = (db: D1Database) => db.prepare('SELECT origin FROM st_announcement_connections WHERE id=1').first<string>('origin');

function authorizeDelivery(tx: Transaction, origin: string) {
  tx.sql.push(tx.statement('INSERT INTO st_announcement_connections(id,origin) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET origin=excluded.origin',origin));
}

export function reconnectAnnouncements(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  const origin = tx.notices.origin;
  insist(origin && input.confirm === true,'announcement_reconnection_review_required',409);
  authorizeDelivery(tx,origin);
  return {connected:true};
}

async function deliveryPaused(db: D1Database, state: State, origin?: string) {
  return list(state,kind).some(a => a.status === 'scheduled') && (await connectedAnnouncementOrigin(db)) !== origin;
}

export async function announcementSnapshot(db: D1Database, state: State, who: Actor, origin?: string) {
  if (who.role !== 'owner') return {announcements:[],announcementDeliveryPaused:false};
  const announcements = list(state,kind).sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return {announcements,announcementDeliveryPaused:await deliveryPaused(db,state,origin)};
}

export function announcementMembers(state: State, locationId: string, at: string) {
  const time = Date.parse(at);
  const currentPacks = new Set(list(state,'pack').filter(pack => packLocationEligible(pack,{id:locationId,locationId})
    && Date.parse(planStart(pack)) <= time && Date.parse(pack.expiresAt) > time
    && !cancellationBlocks(state,pack.id,at) && !packFreezeBlocks(state,pack.id,at)).map(pack => pack.personId));
  return state.people.filter(p => p.role === 'member' && p.active && !p.erasedAt && currentPacks.has(p.id));
}

export function allowsAnnouncement(state: State, personId: string, channel: MarketingChannel) {
  return !permission(state,personId,channel) && preferencesOf(state,personId).contactChannels[channel] === true;
}

export async function previewAnnouncement(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  const requestId = text(input.requestId,'requestId',100);
  const subject = text(input.subject,'subject',120), body = text(input.body,'body',4000);
  insist(!/[\r\n]/.test(subject),'invalid_subject');
  const locationId = text(input.locationId,'locationId',100);
  const sendLocal = input.sendLocal === undefined || input.sendLocal === '' ? null : text(input.sendLocal,'sendLocal',16);
  const basis = JSON.stringify([locationId,subject,body,sendLocal]);
  const prior = list(tx.state,kind).find(a => a.createdBy === tx.who.id && a.requestId === requestId);
  if (prior) {
    insist(prior.requestBasis === basis,'announcement_request_changed',409);
    return prior;
  }

  const location = locationById(tx.state,locationId), at = now();
  let sendAt: string | null = null;
  if (sendLocal) {
    insist(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(sendLocal),'invalid_sendLocal');
    sendAt = new Date(wallStart(sendLocal.slice(0,10),sendLocal.slice(11),location.timeZone)).toISOString();
    insist(sendAt > at,'announcement_time_must_be_future',409);
    tx.future(sendAt);
  }
  const members = announcementMembers(tx.state,locationId,sendAt ?? at), announcementId = id();
  const audience = members.filter(p => allowsAnnouncement(tx.state,p.id,'inApp'))
    .map(p => ({id:`announcement-recipient:${announcementId}:${p.id}`,announcementId,personId:p.id,
      email:!!(tx.notices.mailConfigured && p.email && allowsAnnouncement(tx.state,p.id,'email'))}));
  const preview = {id:announcementId,locationId,location:location.name,timeZone:location.timeZone,subject,body,sendLocal,sendAt,
    status:'preview',recipientCount:audience.length,emailCount:audience.filter(p => p.email).length,
    createdAt:at,createdBy:tx.who.id,origin:tx.notices.origin,requestId,requestBasis:basis};
  tx.put(kind,preview);
  for (const recipient of audience) tx.put(recipientKind,recipient);
  return preview;
}

export async function confirmAnnouncement(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  const preview = record(tx.state,input.id,kind);
  insist(preview.createdBy === tx.who.id,'announcement_owner_required',403);
  if (preview.status !== 'preview') return preview;
  const origin = tx.notices.origin;
  insist(origin && preview.origin === origin,'announcement_preview_other_installation',409);
  const at = now();
  insist(!await deliveryPaused(tx.db,tx.state,origin),'announcement_reconnection_required',409);
  insist(preview.recipientCount > 0,'announcement_no_recipients',409);
  if (preview.sendAt) {
    insist(preview.sendAt > at,'announcement_time_must_be_future',409);
    tx.future(preview.sendAt);
  }
  authorizeDelivery(tx,origin);
  const scheduled = {...preview,status:'scheduled',confirmedAt:at,confirmedBy:tx.who.id,dueAt:preview.sendAt ?? at};
  if (!preview.sendAt) return deliverAnnouncement(tx,scheduled,at);
  tx.put(kind,scheduled);
  return scheduled;
}

function deliverAnnouncement(tx: Transaction, announcement: RecordData, at: string) {
  tx.reached(announcement.dueAt);
  const members = new Set(announcementMembers(tx.state,announcement.locationId,at).map(p => p.id));
  let deliveredCount = 0;
  for (const recipient of list(tx.state,recipientKind).filter(p => p.announcementId === announcement.id)) {
    const {personId} = recipient;
    if (!members.has(personId) || !allowsAnnouncement(tx.state,personId,'inApp')) continue;
    const key = `announcement:${announcement.id}:${personId}`;
    const {subject,body} = announcement;
    putNotice(tx,{id:`notice:${key}`,personId,announcementId:announcement.id,subject,body},true);
    deliveredCount++;
    if (recipient.email && allowsAnnouncement(tx.state,personId,'email')) {
      reserveMail(tx,tx.notices,{id:`mail:${key}`,sourceKind:'announcement',sourceId:announcement.id,personId,
        bookingIds:[],subject,body,prepared:true});
    }
  }
  const completed = {...announcement,status:'completed',completedAt:at,deliveredCount};
  tx.put(kind,completed);
  return completed;
}

export async function processAnnouncements(tx: Transaction) {
  const origin = tx.notices.origin, at = now();
  const due = list(tx.state,kind).filter(a => a.status === 'scheduled' && a.dueAt <= at);
  if (!due.length || !origin || await connectedAnnouncementOrigin(tx.db) !== origin) return;
  for (const announcement of due) deliverAnnouncement(tx,announcement,at);
}
