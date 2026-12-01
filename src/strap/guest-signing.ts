import { sha256 } from '../modules/import-kit/src/d1/index';
import { householdOf } from './domain/households';
import { classWaivers } from './domain/bookings';
import { guestWaiversSigned } from './domain/guest-bookings';
import { requireClassRight } from './domain/staff-command-access';
import type { Transaction } from './domain/store';
import { insist, now, person, record, text, type RecordData } from './domain/types';
import { saveHandoffSignature } from './signing-tablet';
import { field, h, hidden } from './ui/shared';

export const guestSigningPath = '/guest/waiver';

function signingFacts(tx: Transaction, bookingId: unknown) {
  const booking = record(tx.state,bookingId,'booking');
  const entry = record(tx.state,booking.classId,'class');
  insist(booking.guestName && booking.status === 'booked' && !booking.attendance && !booking.checkedInAt
    && entry.status === 'published' && entry.end > now(),'guest_signing_unavailable',410);
  const member = person(tx.state,booking.personId);
  const household = householdOf(tx.state,member.id);
  insist(!household?.participantIds.includes(member.id) || !household.guardianIds.length,'guest_signing_unavailable',410);
  const waivers = classWaivers(tx.state,entry);
  insist(waivers.length,'guest_waiver_required',409);
  const basis = JSON.stringify([entry.id,booking.movedAt ?? null,booking.restoredAt ?? null,waivers.map(w => [w.id,w.documentHash])]);
  return {booking,entry,member,waivers,basis};
}

export function launchGuestSigning(tx: Transaction,input: Record<string,unknown>) {
  const {booking,entry,member,basis} = signingFacts(tx,input.id);
  if (tx.who.role === 'member') insist(tx.who.personId === booking.sponsorId,'forbidden',403);
  else requireClassRight(tx,'booking',booking.sponsorId,entry);
  insist(!guestWaiversSigned(tx.state,booking,entry),'already_acknowledged',409);
  person(tx.state,booking.sponsorId);
  const secret = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2,'0')).join('');
  const launch = {id:'guest-signing:'+booking.id,bookingId:booking.id,personId:member.id,basis,actorId:tx.who.id,
    status:'issued',at:now(),expiresAt:new Date(Date.now()+24*3600_000).toISOString()};
  tx.put('guestSigningLaunch',launch);
  tx.sql.push(tx.statement(`INSERT INTO st_intake_tablets(id,token_hash,expires_at) VALUES(?,?,?)
    ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,consumed_at=NULL`,launch.id,sha256(secret),launch.expiresAt));
  return {id:launch.id,personId:booking.sponsorId,bookingId:booking.id,status:launch.status,expiresAt:launch.expiresAt,url:guestSigningPath+'?token='+secret};
}

export async function signGuestWaiver(tx: Transaction,method: string,secret: string,input: Record<string,unknown>) {
  insist(/^[0-9a-f]{64}$/.test(secret),'guest_signing_unavailable',410);
  const hash = sha256(secret);
  const row = await tx.db.prepare(`SELECT id,expires_at FROM st_intake_tablets WHERE token_hash=? AND consumed_at IS NULL
    AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(hash).first<{id:string;expires_at:string}>();
  insist(row && tx.state.records.get(row.id)?.kind === 'guestSigningLaunch','guest_signing_unavailable',410);
  const launch = record(tx.state,row.id,'guestSigningLaunch');
  const {booking,entry,member,waivers,basis} = signingFacts(tx,launch.bookingId);
  person(tx.state,booking.sponsorId);
  insist(launch.basis === basis,'document_changed',409);
  insist(!guestWaiversSigned(tx.state,booking,entry),'already_acknowledged',409);
  if (method === 'GET') return `<h1>Guest waiver</h1><p>For ${h(booking.guestName)} · ${h(entry.title)}</p>
    ${waivers.map(w => `<h2>${h(w.service || 'Studio waiver')} · Version ${h(w.version)}</h2><p class="letter">${h(w.text)}</p>`).join('')}
    <form class="form" method="post" action="${guestSigningPath}">
      ${hidden('token',secret)}${field('signerName','Your full name','','text','required maxlength="160"')}
      <label class="check"><input type="checkbox" name="confirm" value="yes" required>I am ${h(booking.guestName)}. I accept this guest seat and personally sign the documents shown.</label>
      <label class="check"><input type="checkbox" name="adultConfirmed" value="yes" required>I am an adult acting for myself.</label>
      <button class="btn" type="submit">Sign guest waiver</button>
    </form>`;
  insist(input.confirm === 'yes' && input.adultConfirmed === 'yes' && text(input.signerName,'signerName',160) === booking.guestName,'guest_confirmation_required');
  const documents = waivers.map(w => {
    const receipt = saveHandoffSignature(tx,launch,{...member,name:booking.guestName},w,input,booking.id);
    return {id:w.id,hash:w.documentHash,validUntil:receipt.validUntil};
  });
  tx.put('booking',{...booking,guestAuthorization:{classId:entry.id,movedAt:booking.movedAt ?? null,restoredAt:booking.restoredAt ?? null,documents}});
  tx.future(row.expires_at);
  tx.future(entry.end);
  tx.sql.push(tx.statement(`INSERT INTO st_assert(value) SELECT CASE WHEN token_hash=? AND consumed_at IS NULL THEN 1 ELSE 0 END
    FROM st_intake_tablets WHERE id=?`,hash,row.id));
  tx.sql.push(tx.statement('UPDATE st_intake_tablets SET consumed_at=? WHERE id=?',now(),row.id));
  tx.put('guestSigningLaunch',{...launch,status:'completed',completedAt:now()});
  await tx.commit();
  return '<h1>Guest waiver signed</h1><p>Your signature was saved. Studio staff can now check in your guest seat.</p>';
}
