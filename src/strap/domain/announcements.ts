import { planStart } from './entitlements';
import { locationById, packLocationEligible } from './locations';
import { memberMail, putNotice, reserveMail } from './notices';
import { permission, preferencesOf, type MarketingChannel } from './preferences';
import { wallStart } from './series-model';
import type { Transaction } from './store';
import { humanOwner, id, insist, list, now, record, text, type RecordData, type State } from './types';

const kind = 'studioAnnouncement';
const recipientKind = 'announcementRecipient';

function currentMembers(state: State, locationId: string, at: string) {
  const time = Date.parse(at);
  const ended = new Set(list(state,'contractCancellation').filter(c => ['scheduled','applied'].includes(c.status)
    && Date.parse(c.effectiveAt) <= time).map(c => c.packId));
  const currentPacks = new Set(list(state,'pack').filter(pack => packLocationEligible(pack,{id:locationId,locationId})
    && Date.parse(planStart(pack)) <= time && Date.parse(pack.expiresAt) > time
    && !ended.has(pack.id)).map(pack => pack.personId));
  return state.people.filter(p => p.role === 'member' && p.active && !p.erasedAt && currentPacks.has(p.id));
}

function allows(state: State, personId: string, channel: MarketingChannel) {
  return !permission(state,personId,channel) && preferencesOf(state,personId).contactChannels[channel] === true;
}

export function previewAnnouncement(tx: Transaction, input: Record<string,unknown>) {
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
  const members = currentMembers(tx.state,locationId,sendAt ?? at), announcementId = id();
  const connection = memberMail(tx.state);
  const emailAvailable = tx.notices.mailConfigured && (!connection || connection.origin === tx.notices.origin);
  const audience = members.filter(p => allows(tx.state,p.id,'inApp'))
    .map(p => ({id:`announcement-recipient:${announcementId}:${p.id}`,announcementId,personId:p.id,
      email:!!(emailAvailable && p.email && allows(tx.state,p.id,'email'))}));
  const preview = {id:announcementId,locationId,location:location.name,timeZone:location.timeZone,subject,body,sendLocal,sendAt,
    status:'preview',recipientCount:audience.length,emailCount:audience.filter(p => p.email).length,
    createdAt:at,createdBy:tx.who.id,origin:tx.notices.origin,requestId,requestBasis:basis};
  tx.put(kind,preview);
  for (const recipient of audience) tx.put(recipientKind,recipient);
  return preview;
}

export function confirmAnnouncement(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  const preview = record(tx.state,input.id,kind);
  insist(preview.createdBy === tx.who.id,'announcement_owner_required',403);
  if (preview.status !== 'preview') return preview;
  const origin = tx.notices.origin;
  insist(origin && preview.origin === origin,'announcement_preview_other_installation',409);
  const connection = memberMail(tx.state), at = now();
  insist(!connection || connection.origin === origin,'member_delivery_reconnection_required',409);
  insist(preview.recipientCount > 0,'announcement_no_recipients',409);
  if (preview.sendAt) {
    insist(preview.sendAt > at,'announcement_time_must_be_future',409);
    tx.future(preview.sendAt);
  }
  // Bind scheduled in-app delivery as well as email to the native reconnect door.
  if (!connection) tx.put('mailConnection',{id:'member-mail',origin,connectedAt:at,connectedBy:tx.who.id});
  const scheduled = {...preview,status:'scheduled',confirmedAt:at,confirmedBy:tx.who.id,dueAt:preview.sendAt ?? at};
  if (!preview.sendAt) return deliverAnnouncement(tx,scheduled,at);
  tx.put(kind,scheduled);
  return scheduled;
}

function deliverAnnouncement(tx: Transaction, announcement: RecordData, at: string) {
  tx.reached(announcement.dueAt);
  const members = new Set(currentMembers(tx.state,announcement.locationId,at).map(p => p.id));
  let deliveredCount = 0;
  for (const recipient of list(tx.state,recipientKind).filter(p => p.announcementId === announcement.id)) {
    const {personId} = recipient;
    if (!members.has(personId) || !allows(tx.state,personId,'inApp')) continue;
    const key = `announcement:${announcement.id}:${personId}`;
    const {subject,body} = announcement;
    putNotice(tx,{id:`notice:${key}`,personId,announcementId:announcement.id,subject,body},true);
    deliveredCount++;
    if (recipient.email && allows(tx.state,personId,'email')) {
      reserveMail(tx,tx.notices,{id:`mail:${key}`,sourceKind:'announcement',sourceId:announcement.id,personId,
        bookingIds:[],subject,body,prepared:true});
    }
  }
  const completed = {...announcement,status:'completed',completedAt:at,deliveredCount};
  tx.put(kind,completed);
  return completed;
}

export function processAnnouncements(tx: Transaction) {
  const origin = tx.notices.origin, at = now();
  if (!origin || memberMail(tx.state)?.origin !== origin) return;
  for (const announcement of list(tx.state,kind)) {
    if (announcement.status === 'scheduled' && announcement.dueAt <= at) deliverAnnouncement(tx,announcement,at);
  }
}
