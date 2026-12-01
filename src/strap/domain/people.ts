import { Buffer } from 'node:buffer';
import { readD1ImportOriginals } from '../../modules/import-kit/src/d1/index.ts';
import { importContext } from '../movein';
import { reportArtifactName, reportContainsMember } from '../movein/mindbody';
import { requireMemberRecord } from './member-records';
import { humanOwner, id, insist, integer, person, text } from './types';
import { phoneDigits, savePhone } from './checkin';
import { profileOf, recordProfileChange } from './profiles';
import { staffChannel } from './staff-actions';
import { unusedWorkbookIdentity } from '../movein';
import type { Transaction } from './store';

async function hash(value: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(b => b.toString(16).padStart(2,'0')).join('');
}
export async function savePerson(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who); return writePerson(tx,input);
}
export async function saveDeskPerson(tx: Transaction,input: Record<string,unknown>) {
  requireMemberRecord(tx.state,tx.who);
  insist(!input.id && input.role === 'member' && input.active === true,'desk_member_creation_only',403);
  return writePerson(tx,input);
}
async function writePerson(tx: Transaction, input: Record<string,unknown>) {
  const previous = input.id ? person(tx.state,text(input.id,'id',100),false) : null;
  if (previous && input.version !== undefined) insist(previous.version === integer(input.version,'version',1,Number.MAX_SAFE_INTEGER),'person_changed',409);
  insist(!previous || input.active !== true || ![...tx.state.records.values()].some(r => r.kind === 'memberMerge' && r.data.sourceId === previous.id),'merged_source_identity_retired',409);
  const email = text(input.email,'email',254).toLowerCase(), name = text(input.name,'name',160);
  insist(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'invalid_email');
  const role = input.role ?? previous?.role ?? 'member', active = input.active ?? previous?.active ?? true;
  insist(role === 'member' || role === 'instructor','invalid_role'); insist(typeof active === 'boolean','invalid_active');
  insist(!tx.state.people.some(p => p.id !== previous?.id && p.email?.toLowerCase() === email),'email_already_used',409);
  const identityHash = await hash(email);
  insist(!await tx.db.prepare('SELECT 1 FROM st_erasure_journal WHERE identity_hash=?').bind(identityHash).first(),'erased_identity',409);
  // Rechecked in the atomic batch: erasure may have committed after the read.
  tx.sql.push(tx.statement('INSERT INTO st_assert(value) SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM st_erasure_journal WHERE identity_hash=?) THEN 1 ELSE 0 END',identityHash));
  const saved = {id:previous?.id ?? id(),name,email,role,active,version:(previous?.version ?? 0)+1,erasedAt:null};
  // APP-003: the owner's identity door also records a member's name, email or phone change.
  if (previous?.role === 'member' && role === 'member') {
    const before = profileOf(tx.state,previous), after = {...before,name,email,phone:input.phone === undefined ? before.phone : phoneDigits(input.phone)};
    if (JSON.stringify(after) !== JSON.stringify(before)) recordProfileChange(tx,previous,before,after,{command:'person.save',channel:staffChannel(input),staffMade:true});
  }
  if (input.phone !== undefined) { insist(role === 'member' || input.phone === '' || input.phone === null,'phone_is_for_members'); savePhone(tx,saved.id,input.phone); }
  tx.sql.push(tx.statement('INSERT INTO st_people(id,name,email,role,active,version) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,email=excluded.email,role=excluded.role,active=excluded.active,version=excluded.version',saved.id,name,email,role,active?1:0,saved.version));
  return saved;
}
export async function erasePerson(tx: Transaction, input: Record<string,unknown>) {
  humanOwner(tx.who);
  const previous = person(tx.state,input.id,false);
  // The check-in record (phone, code) and the APP-003 profile (emergency contact and its
  // change history) are personal data, not use: erasure removes them.
  const unused = `NOT EXISTS(SELECT 1 FROM st_records r,json_tree(r.data) j WHERE r.kind NOT IN ('memberCheckin','memberProfile','profileChange') AND j.type='text' AND j.value=?)
    AND NOT EXISTS(SELECT 1 FROM oa_operators WHERE lower(email)=lower(?))
    AND NOT EXISTS(SELECT 1 FROM st_import_people_revisions WHERE person_id=?)
    AND NOT EXISTS(SELECT 1 FROM ik_provenance WHERE destination='strap:members' AND target_kind='member' AND target_id=?)
    AND NOT EXISTS(SELECT 1 FROM ik_d1_history WHERE destination='strap:members' AND target_kind='member' AND target_id=?)`;
  const args = [previous.id,previous.email,previous.id,previous.id,previous.id];
  const row = await tx.db.prepare(`SELECT CASE WHEN (${unused}) THEN 1 ELSE 0 END AS ok`).bind(...args).first<{ok:number}>();
  insist(row?.ok === 1,'only_unused_uninvited_nonimported_people_can_be_erased',409);
  const identityHash = await hash(previous.email!.toLowerCase());
  const workbook = await unusedWorkbookIdentity(tx.db,tx.who,identityHash);
  insist(workbook,'member_email_in_retained_workbook_use_verified_privacy_erasure',409);
  // Skipped client data can exist only in the retained original.
  const reportInventory = `SELECT o.job_id,o.sha256,j.principal_id FROM ik_originals o JOIN ik_jobs j ON j.id=o.job_id
    WHERE o.kind='artifact' AND o.name=? ORDER BY o.job_id`;
  const reports = (await tx.db.prepare(reportInventory).bind(reportArtifactName)
    .all<{job_id:string;sha256:string;principal_id:string}>()).results;
  const emails = new Set([previous.email!.toLowerCase()]);
  const context = importContext(tx.db, tx.who);
  for (const report of reports) {
    insist(report.principal_id === tx.who.id,'use_verified_privacy_erasure_to_check_mindbody_originals',409);
    const originals = await readD1ImportOriginals(report.job_id, context);
    const original = originals.find(entry => entry.name === reportArtifactName && entry.sha256 === report.sha256);
    insist(original?.original.status === 'retained' && !reportContainsMember(Buffer.from(original.original.base64, 'base64'), previous.id, emails),
      'use_verified_privacy_erasure_to_check_mindbody_originals',409);
  }
  tx.sql.push(tx.statement(`INSERT INTO st_assert(value) SELECT CASE WHEN
    (SELECT json_group_array(json_array(job_id,sha256,principal_id)) FROM (${reportInventory}))=? THEN 1 ELSE 0 END`,
    reportArtifactName,JSON.stringify(reports.map(report => [report.job_id,report.sha256,report.principal_id]))));
  tx.sql.push(tx.statement(`INSERT INTO st_assert(value) SELECT CASE WHEN (${unused}) THEN 1 ELSE 0 END`,...args));
  tx.sql.push(tx.statement(`INSERT INTO st_assert(value) SELECT CASE WHEN (${workbook.sql}) THEN 1 ELSE 0 END`,...workbook.params));
  tx.erasure = { memberId: previous.id, identities: [previous.email!] };
  tx.sql.push(tx.statement("DELETE FROM st_records WHERE (kind='memberCheckin' AND id=?) OR (kind='memberProfile' AND id=?)",`member-checkin:${previous.id}`,`member-profile:${previous.id}`));
  // Each profile change keeps who acted, when, through which channel and which fields; its values go.
  tx.sql.push(tx.statement("UPDATE st_records SET data=json_set(json_remove(data,'$.before','$.after','$.result','$.requestBasis'),'$.erased',json('true')),version=? WHERE kind='profileChange' AND json_extract(data,'$.personId')=?",tx.state.version+1,previous.id));
  const erasedAt = Date.now();
  tx.sql.push(tx.statement('DELETE FROM st_widget_signup_requests WHERE person_id=? OR lower(email)=lower(?)',previous.id,previous.email));
  tx.sql.push(tx.statement("DELETE FROM st_records WHERE kind='leadCapture' AND json_extract(data,'$.personId') IS NULL AND json_extract(data,'$.email')=lower(?)",previous.email));
  tx.sql.push(tx.statement('INSERT INTO st_erasure_journal(identity_hash,erased_at) VALUES(?,?)',identityHash,erasedAt));
  tx.sql.push(tx.statement("UPDATE st_people SET name='Erased person',email=?,active=0,role='member',version=version+1,erased_at=? WHERE id=?",`erased-${previous.id}@invalid.local`,erasedAt,previous.id));
  return {id:previous.id,erased:true};
}
