import { load, Transaction } from '../domain/store';
import { writeWidgetClass, saveWidgetSettings } from '../domain/booking-widget';
import { humanOwner, type Actor } from '../domain/types';
import { captureError, dateTime, fingerprint, key, object } from './mindbody-capture';
import { planMindbody } from './mindbody-plan';
import { ImportError } from './errors';

export const mindbodyCommands = ['import.mindbody.preview', 'import.mindbody.apply'];
export const mindbodyCommandCatalogue = () => mindbodyCommands.map(name =>
  ({name, roles:['owner'], memberDoor:null, staffRight:null}));
const captureSections = new Set(['schema','siteId','capturedAt','currency','primaryLocationId','locationTimeZones',
  'publishTimetable','clients','staff','locations','classes','classVisits','clientServices','waitlistEntries']);
const openingKinds = new Set(['studio','location','class','pack','booking','charge','payment','widgetSettings']);

/** Keep each bound JSON string below D1's per-value limit. All chunks commit in one batch. */
function* chunks<T>(rows: T[]) {
  const encoder = new TextEncoder();
  let values: string[] = [], bytes = 2;
  for (const row of rows) {
    const json = JSON.stringify(row), length = encoder.encode(json).byteLength + 1;
    if (length > 90_000) captureError('A mapped record exceeds the Mindbody import limit');
    if (bytes + length > 90_000) {
      yield '[' + values.join(',') + ']';
      values = [];
      bytes = 2;
    }
    values.push(json);
    bytes += length;
  }
  if (values.length) yield '[' + values.join(',') + ']';
}

export async function mindbodyStudio(db: D1Database, actor: Actor, command: string, input: Record<string, unknown>, origin: string) {
  humanOwner(actor);
  const capture = object(input.capture);
  const site = key(capture?.siteId);
  const capturedAt = dateTime(capture?.capturedAt);
  if (!capture || capture.schema !== 'mindbody-public-api-v6' || !site || !capturedAt) {
    captureError('Provide a Mindbody v6 capture with its siteId and offset-bearing capturedAt');
  }
  if (Object.keys(capture).some(section => !captureSections.has(section))) captureError('The capture contains an unsupported section');
  const sourceFingerprint = fingerprint(capture);
  const {state, who} = await load(db, actor);
  const runId = `mindbody-opening:${site}`;
  const prior = state.records.get(runId)?.data;
  if (prior) {
    if (prior.sourceFingerprint !== sourceFingerprint) {
      throw new ImportError('mindbody_site_already_imported', 409);
    }
    if (command === 'import.mindbody.apply' && input.fingerprint !== prior.fingerprint) {
      throw new ImportError('review_fingerprint_mismatch', 409);
    }
    const issues: ReturnType<typeof planMindbody>['receipt']['issues'] = [];
    const grouped = new Map<string, typeof issues[number]>();
    for (const {kind, data} of state.records.values()) {
      if (kind !== 'mindbodyImportIssues' || data.runId !== runId) continue;
      for (const {location, ...details} of data.issues) {
        const key = JSON.stringify(details);
        const issue = grouped.get(key);
        if (issue) issue.locations.push(location);
        else {
          const entry = {...details, locations:[location]};
          grouped.set(key, entry);
          issues.push(entry);
        }
      }
    }
    return {...prior.receipt, issues, fingerprint:prior.fingerprint, status:'already_applied'};
  }
  if (state.people.some(person => !person.erasedAt) || [...state.records.values()].some(record => openingKinds.has(record.kind))) {
    throw new ImportError('mindbody_requires_empty_studio', 409, 'Mindbody opening imports require an empty Strap studio');
  }

  const [operators, erasures] = await Promise.all([
    db.prepare('SELECT lower(email) AS email FROM oa_operators').all<{email:string}>(),
    db.prepare('SELECT identity_hash FROM st_erasure_journal').all<{identity_hash:string}>(),
  ]);
  const plan = planMindbody({...capture, capturedAt}, state, site,
    new Set(operators.results.map(row => String(row.email))), new Set(erasures.results.map(row => String(row.identity_hash))));
  const {people, records, receipt} = plan;
  const reviewed = fingerprint({sourceFingerprint, destinationVersion:state.version, receipt});
  if (command === 'import.mindbody.preview') return {...receipt, fingerprint:reviewed, status:'preview'};
  if (input.fingerprint !== reviewed) throw new ImportError('review_fingerprint_mismatch', 409);
  if (!people.length && !records.some(row => row.kind === 'class')) throw new ImportError('no_importable_mindbody_records', 422);

  const tx = new Transaction(db, state, who);
  // Insert active identities without creating invitation, session or delivery rows.
  for (const page of chunks(people)) {
    tx.sql.push(tx.statement(`INSERT INTO st_people(id,name,email,role,active)
      SELECT value->>'id',value->>'name',value->>'email',value->>'role',value->>'active' FROM json_each(?)`, page));
    tx.sql.push(tx.statement(`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
      SELECT value->>'id',value->>'email',value->>'name','member','active',? FROM json_each(?)
      WHERE value->>'active'=1`, Date.parse(capturedAt), page));
  }
  for (const page of chunks(records)) {
    tx.sql.push(tx.statement(`INSERT INTO st_records(id,kind,data,version)
      SELECT value->'data'->>'id',value->>'kind',value->'data',? FROM json_each(?)`, state.version + 1, page));
  }
  for (const row of records) state.records.set(row.data.id, row);

  if (capture.publishTimetable) {
    saveWidgetSettings(tx, {enabled:true, confirm:true, origins:[origin]});
    for (const {kind, data} of records) {
      if (kind === 'class' && data.status === 'published' && data.start > new Date().toISOString()) {
        writeWidgetClass(tx, data, data.description ?? '', true);
      }
    }
  }
  // Response and replay marker share the same revision and transaction as the native records.
  for (const page of chunks(receipt.issues.flatMap(issue => {
    const {locations, ...details} = issue;
    return locations.map(location => ({...details, location}));
  }))) {
    tx.put('mindbodyImportIssues', {id:`${runId}:issues:${tx.sql.length}`, runId, issues:JSON.parse(page)});
  }
  const summary = {counts:receipt.counts};
  tx.put('mindbodyImport', {id:runId, sourceFingerprint, fingerprint:reviewed, receipt:summary, appliedBy:who.id, capturedAt});
  await tx.commit();
  return {...receipt, fingerprint:reviewed, status:'applied'};
}
