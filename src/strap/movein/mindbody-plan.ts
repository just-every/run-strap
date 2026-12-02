import { sha256 } from '../../modules/import-kit/src/d1/index';
import { cancelTerms } from '../domain/booking-policy';
import { messagePreference } from '../domain/message-settings';
import { preferencesOf } from '../domain/preferences';
import { list, type Person, type RecordData, type State } from '../domain/types';
import { isZone, localDate, mondayOf } from '../zone';
import { captureError, cents, dateTime, emailOf, key, label, number, object, paged, rows, type Row, type SourceRow } from './mindbody-capture';
import { MindbodyReceipt, type Entity } from './mindbody-receipt';

type ImportedPerson = Pick<Person, 'id' | 'name' | 'email' | 'role' | 'active'>;
const sourceName = 'Mindbody Public API v6';
const removed = (row: Row) => row.Action === 'Removed';
const reference = (value: unknown) => key(object(value)?.Id);
const fullName = (row: Row) => [row.FirstName, row.MiddleName, row.LastName].filter(part => typeof part === 'string' && part.trim()).join(' ').trim();
const populated = (row: Row, ...fields: string[]) => fields.some(field => row[field] != null && row[field] !== false && row[field] !== '');
const classKind = (row: Row) => row.IsCanceled === true ? 'cancelled' : row.Active === true ? 'published' : 'archived';

export function planMindbody(capture: Row, state: State, site: string, operatorEmails: Set<string>, erasedEmails: Set<string>) {
  const zones = object(capture.locationTimeZones);
  const primary = key(capture.primaryLocationId);
  if (!zones || !primary || capture.currency !== 'USD' || typeof capture.publishTimetable !== 'boolean') {
    captureError('Specify the primary location, IANA location time zones, USD currency and public timetable choice');
  }
  const primaryZone = zones[primary];
  const staffZone = isZone(primaryZone) ? primaryZone : undefined;
  const receipt = new MindbodyReceipt();
  const people: ImportedPerson[] = [];
  const records: {kind: string; data: RecordData}[] = [];
  const put = (kind: string, data: RecordData) => records.push({kind, data});
  const native = (kind: string, id: string) => `mindbody-${kind}-${sha256(`${site}:${id}`).slice(0, 32)}`;
  const clients = receipt.unique('clients', paged(capture, 'clients', 'Clients'), row => key(row.Id),
    (location, reason) => receipt.count('balances', location, reason));
  const staff = receipt.unique('staff', paged(capture, 'staff', 'StaffMembers'));
  const places = receipt.unique('locations', paged(capture, 'locations', 'Locations'));
  const classes = receipt.unique('classes', paged(capture, 'classes', 'Classes'));
  const services = receipt.unique('classPacks', paged(capture, 'clientServices', 'ClientServices'),
    row => key(row.ClientID) && key(row.Id) ? `${key(row.ClientID)}:${key(row.Id)}` : null);
  const waiting = receipt.unique('waitlist', paged(capture, 'waitlistEntries', 'WaitlistEntries'));
  const classVisits = new Map<string, SourceRow[]>();
  for (const {row, location} of rows(capture.classVisits, 'classVisits')) {
    const detail = object(row.Class);
    const id = key(detail?.Id);
    if (!detail || !id || classVisits.has(id)) captureError(`Missing or repeated class identity at ${location}.Class`);
    classVisits.set(id, rows(detail.Visits, `${location}.Class.Visits`));
  }
  for (const [id, {row, location}] of classes) {
    if (!classVisits.has(id)) captureError(`Missing class visit response for ${location}`);
    const visits = [...new Map(classVisits.get(id)!.map(visit => [key(visit.row.Id) ?? visit.location, visit])).values()];
    const booked = visits.filter(visit => visit.row.LateCancelled !== true && !removed(visit.row));
    const signedIn = visits.filter(visit => visit.row.SignedIn === true);
    const waitlistSize = [...waiting.values()].filter(entry => key(entry.row.ClassId) === id).length;
    if (number(row.TotalBooked) !== booked.length || number(row.TotalSignedIn) !== signedIn.length ||
        number(row.TotalBookedWaitlist) !== waitlistSize) {
      captureError(`Class totals disagree with the visits or waitlist at ${location}`);
    }
  }

  const existingEmails = new Set(state.people.map(person => person.email?.toLowerCase()));
  const emailCounts = new Map<string, number>();
  for (const {row} of [...clients.values(), ...staff.values()]) {
    const email = emailOf(row.Email);
    if (email && !removed(row)) emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
  }
  const importedMembers = new Map<string, ImportedPerson>();
  const importedStaff = new Map<string, ImportedPerson>();
  function addPerson(entity: 'clients' | 'staff', id: string, source: SourceRow) {
    const {row, location} = source;
    const name = label(entity === 'clients' ? fullName(row) : row.Name || fullName(row), 160);
    const email = emailOf(row.Email);
    const employmentEnd = dateTime(row.EmploymentEnd, staffZone);
    const active = entity === 'clients' ? row.Active
      : employmentEnd ? employmentEnd > String(capture.capturedAt) : populated(row,'EmploymentEnd') ? null : true;
    const reason = removed(row) ? 'deleted_upstream'
      : entity === 'clients' && row.IsCompany === true ? 'company_profile_has_no_member_account'
      : entity === 'staff' && row.ClassTeacher !== true ? 'staff_member_is_not_a_class_instructor'
      : !name || /[\x00-\x1f\x7f]/u.test(name) || typeof active !== 'boolean' ? 'invalid_name_or_active_status'
      : active && !email ? 'active_identity_needs_valid_email'
      : email && erasedEmails.has(sha256(email)) ? 'identity_erased_in_strap'
      : email && (existingEmails.has(email) || operatorEmails.has(email)) ? 'email_already_exists_in_strap'
      : email && emailCounts.get(email)! > 1 ? 'email_shared_by_source_identities' : undefined;
    receipt.count(entity, location, reason);
    if (reason || !name || typeof active !== 'boolean') return null;
    const person: ImportedPerson = {id:native(entity === 'clients' ? 'member' : 'staff', id), name, email,
      role:entity === 'clients' ? 'member' : 'instructor', active};
    people.push(person);
    return person;
  }

  for (const [id, source] of clients) {
    const {row, location} = source;
    const member = addPerson('clients', id, source);
    const owed = cents(row.AccountBalance);
    receipt.count('balances', location, !member ? 'client_not_carried' : owed === null ? 'missing_or_invalid_usd_balance' : undefined);
    if (!member) continue;
    importedMembers.set(id, member);
    if (owed === null) put('openingBalanceUnknown', {id:native('balance', id), personId:member.id});
    else put('charge', {id:native('balance', id), personId:member.id, amountCents:-owed,
      reason:'mindbody_opening_balance', source:sourceName, createdAt:capture.capturedAt});
    if (typeof row.SendScheduleEmails === 'boolean') {
      put('messagePreference', {...messagePreference(state, member.id), optedOut:!row.SendScheduleEmails,
        updatedBy:state.operator.id, updatedAt:capture.capturedAt, source:sourceName});
    } else {
      put('messagePreference', {...messagePreference(state, member.id), optedOut:true, source:sourceName});
      receipt.report('clients', location, 'schedule_email_choice_missing_kept_off', ['SendScheduleEmails']);
    }
    if (typeof row.SendPromotionalEmails === 'boolean' || typeof row.SendAccountEmails === 'boolean') {
      const preference = preferencesOf(state, member.id);
      put('memberPreference', {...preference, revision:1, marketing:{...preference.marketing, email:row.SendPromotionalEmails ? 'pending' : 'denied'},
        contactChannels:{...preference.contactChannels, email:row.SendAccountEmails === true},
        updatedAt:capture.capturedAt, updatedBy:state.operator.id, source:sourceName});
      if (row.SendPromotionalEmails) receipt.report('clients', location, 'promotional_opt_in_has_no_email_confirmation_evidence', ['SendPromotionalEmails']);
    }
    const note = label(row.Notes, 2_000);
    if (note) put('memberNote', {id:native('note',id), personId:member.id, text:note, alert:false,
      at:capture.capturedAt, actorId:state.operator.id, channel:sourceName});
    else if (populated(row, 'Notes')) receipt.report('clients', location, 'text_exceeds_native_import_limit', ['Notes']);
    if (populated(row, 'PhotoUrl')) receipt.report('clients', location, 'vendor_media_link_not_transferred', ['PhotoUrl']);
    receipt.unused('clients', source, ['Id','UniqueId','FirstName','MiddleName','LastName','Email','Active','IsCompany','Action',
      'AccountBalance','Notes','SendScheduleEmails','SendPromotionalEmails','SendAccountEmails','PhotoUrl']);
  }
  for (const [id, source] of staff) {
    const person = addPerson('staff', id, source);
    if (!person) continue;
    importedStaff.set(id, person);
    receipt.unused('staff', source, ['Id','Name','FirstName','MiddleName','LastName','Email','ClassTeacher','EmploymentEnd']);
  }

  const importedPlaces = new Map<string, RecordData>();
  for (const [id, source] of places) {
    const {row, location} = source;
    const name = label(row.Name, 80);
    const timeZone = zones[id];
    const reason = row.SiteID != null && key(row.SiteID) !== site ? 'foreign_mindbody_site'
      : !name || !isZone(timeZone) ? 'location_needs_name_and_iana_time_zone' : undefined;
    receipt.count('locations', location, reason);
    if (reason || !name) continue;
    const place = {id:id === primary ? 'studio' : native('location', id), name, timeZone,
      phone:label(row.Phone, 40), address:{line1:label(row.Address, 160) ?? '', line2:label(row.Address2, 160) ?? '',
        city:label(row.City, 80) ?? '', region:label(row.StateProvCode, 80) ?? '', postalCode:label(row.PostalCode, 20) ?? ''},
      businessHours:[], createdAt:capture.capturedAt, updatedAt:capture.capturedAt, updatedBy:state.operator.id};
    importedPlaces.set(id, place);
    if (id === primary) put('studio', {...place, location:name});
    else put('location', place);
    receipt.unused('locations', source, ['Id','Name','SiteID','Phone','Address','Address2','City','StateProvCode','PostalCode']);
  }
  if (!importedPlaces.has(primary)) captureError('The primary location must be present and valid in the locations response');
  const studioZone: string = importedPlaces.get(primary)!.timeZone;

  const importedClasses = new Map<string, RecordData>();
  const programClasses = new Map<string, Set<string>>();
  for (const [id, source] of classes) {
    const {row, location} = source;
    const description = object(row.ClassDescription);
    const title = label(description?.Name);
    const instructor = importedStaff.get(reference(row.Staff) ?? '');
    const place = importedPlaces.get(reference(row.Location) ?? '');
    const start = dateTime(row.StartDateTime, place?.timeZone), end = dateTime(row.EndDateTime, place?.timeZone);
    const capacity = number(row.MaxCapacity, 1, 1000), onlineCapacity = capacity === null ? null : number(row.WebCapacity, 0, capacity);
    const reason = removed(row) ? 'deleted_upstream' : !place ? 'location_not_carried'
      : !instructor ? 'instructor_not_carried' : !start || !end || start >= end ? 'invalid_or_ambiguous_class_time'
      : !title || onlineCapacity === null || typeof row.Active !== 'boolean' || typeof row.IsCanceled !== 'boolean'
        ? 'invalid_class_title_capacity_or_status' : undefined;
    receipt.count('classes', location, reason);
    if (reason || !place || !instructor || !start || !end || !title) continue;
    const day = localDate(start, place.timeZone);
    const entry = {id:native('class', id), title, service:title, description:label(description?.Description, 16_000),
      notes:label(row.ClassNotes, 16_000), room:label(object(row.Resource)?.Name), locationId:place.id, location:place.name,
      instructorId:instructor.id, instructorName:instructor.name, instructorVersion:1,
      start, end, localDate:day, week:mondayOf(day), status:classKind(row), publishedAt:capture.capturedAt,
      capacity, onlineCapacity, timeZone:place.timeZone, waitlistAvailable:row.IsWaitlistAvailable,
      publicInstructorName:label(object(row.Staff)?.DisplayName),
      waitlistLimit:number(row.WaitListSize, 0), source:sourceName};
    importedClasses.set(id, entry);
    put('class', entry);
    const program = object(description?.Program);
    const programId = !program?.ScheduleType || program.ScheduleType === 'Class' ? reference(program) : null;
    if (programId) {
      const names = programClasses.get(programId) ?? new Set();
      names.add(title);
      programClasses.set(programId, names);
    }
    for (const [field, value] of [['ClassDescription.Description', description?.Description], ['ClassNotes', row.ClassNotes]] as const) {
      if (value && !label(value, 16_000)) receipt.report('classes', location, 'text_exceeds_native_import_limit', [field]);
    }
    if (populated(row, 'VirtualStreamLink') || populated(description ?? {}, 'ImageURL')) {
      receipt.report('classes', location, 'vendor_media_link_not_transferred', [
        ...(row.VirtualStreamLink ? ['VirtualStreamLink'] : []), ...(description?.ImageURL ? ['ClassDescription.ImageURL'] : []),
      ]);
    }
    receipt.unused('classes', source, ['Id','ClassDescription','Staff','Location','Resource','StartDateTime','EndDateTime','MaxCapacity',
      'WebCapacity','TotalBooked','TotalSignedIn','TotalBookedWaitlist','WebBooked','IsWaitlistAvailable','WaitListSize','Active','IsCanceled',
      'ClassNotes','VirtualStreamLink','Action']);
    if (description) receipt.unused('classes', {...source, location:location + '.ClassDescription'}, ['Name','Description','ImageURL','Program'], description);
  }

  const packs = new Map<string, RecordData>();
  for (const [id, source] of services) {
    const {row, location} = source;
    const member = importedMembers.get(key(row.ClientID) ?? '');
    const credits = number(row.Count, 1, 1_000_000), remaining = number(row.Remaining, 0, 1_000_000);
    const expiresAt = dateTime(row.ExpirationDate, 'Etc/UTC'), startsAt = dateTime(row.ActiveDate, studioZone);
    const name = label(row.Name);
    const programId = reference(row.Program), eligibleServices = programId ? programClasses.get(programId) : undefined;
    const reason = !member ? 'client_not_carried' : removed(row) ? 'deleted_upstream'
      : row.SiteId != null && key(row.SiteId) !== site ? 'foreign_mindbody_site'
      : !name || credits === null || remaining === null || !expiresAt || !startsAt ||
        startsAt > expiresAt || typeof row.Returned !== 'boolean' || typeof row.Current !== 'boolean' ? 'invalid_finite_pack_terms'
      : !eligibleServices?.size && row.Current && !row.Returned ? 'no_class_service_for_pricing_option_category' : undefined;
    receipt.count('classPacks', location, reason);
    if (reason || !member || !eligibleServices && row.Current && !row.Returned) continue;
    const pack = {id:native('pack', id), personId:member.id, name, credits, remaining, expiresAt, termStartAt:startsAt,
      eligibleServices:[...(eligibleServices ?? [])], locationId:'studio', eligibleLocations:[...importedPlaces.values()].map(place => place.id),
      amountCents:null, createdAt:dateTime(row.PaymentDate, studioZone) ?? startsAt, source:sourceName,
      mindbodyUnavailable:row.Returned === true || row.Current === false && remaining !== 0, returned:row.Returned};
    packs.set(id, pack);
    put('pack', pack);
    receipt.unused('classPacks', source, ['Id','ClientID','Name','Count','Remaining','ExpirationDate','ActiveDate','Current','Returned','SiteId','Program','PaymentDate','Action']);
  }

  const visitRows = [...classVisits.values()].flat();
  const visits = receipt.unique('bookings', visitRows);
  const attendees = new Set<string>();
  const held = new Set<string>();
  // Count every attendance outcome independently, including visits skipped as duplicates.
  const attendanceFailures = new Map<string, string>();
  const attendanceLocations = new Set(visitRows.filter(({row}) => row.SignedIn === true || row.Missed === true || row.LateCancelled === true).map(row => row.location));
  for (const [id, source] of visits) {
    const {row, location} = source;
    const classId = key(row.ClassId);
    const entry = importedClasses.get(classId ?? ''), member = importedMembers.get(key(row.ClientId) ?? '');
    const packKey = key(row.ServiceId) ? `${key(row.ClientId)}:${key(row.ServiceId)}` : null;
    const pack = packKey ? packs.get(packKey) : undefined;
    const attendanceCount = [row.SignedIn, row.Missed, row.LateCancelled].filter(value => value === true).length;
    const pair = member && entry ? member.id + ':' + entry.id : '';
    const reason = !entry || !classVisits.get(classId ?? '')?.includes(source) ? 'class_not_carried_or_visit_class_mismatch'
      : !member ? 'client_not_carried' : removed(row) ? 'deleted_upstream'
      : row.SiteId != null && key(row.SiteId) !== site ? 'foreign_mindbody_site' : row.MakeUp === true ? 'makeup_terms_not_supported'
      : attendanceCount > 1 || typeof row.SignedIn !== 'boolean' || typeof row.Missed !== 'boolean' || typeof row.LateCancelled !== 'boolean' ||
        typeof row.WebSignup !== 'boolean' ? 'ambiguous_booking_or_attendance_status'
      : row.LateCancelled !== true && held.has(pair) ? 'duplicate_client_seat'
      : packKey && !pack ? 'pricing_option_not_carried' : undefined;
    receipt.count('bookings', location, reason);
    if (reason || !entry || !member) {
      if (reason) attendanceFailures.set(location, reason);
      continue;
    }
    if (row.LateCancelled !== true) held.add(pair);
    const createdAt = dateTime(row.LastModifiedDateTime, 'Etc/UTC') ?? capture.capturedAt;
    const status = row.LateCancelled || entry.status === 'cancelled' ? 'cancelled' : 'booked';
    const booking = {id:native('visit', id), personId:member.id, classId:entry.id, packId:pack?.id,
      status, createdAt, sequence:state.version + 1, bookingChannel:row.WebSignup ? 'online' : 'desk',
      capacityPool:row.WebSignup ? 'online' : 'held', cancelTerms:cancelTerms(state, entry, pack), source:sourceName,
      ...(status === 'cancelled' ? {cancellation:row.LateCancelled ? 'late' : 'class_cancelled'} : {}),
      ...(row.SignedIn ? {attendance:'attended', checkedInAt:entry.start, checkinTimeEstimated:true} : row.Missed ? {attendance:'no_show'} : {})};
    put('booking', booking);
    attendees.add(location);
    if (!packKey) receipt.report('bookings', location, 'no_source_pricing_option_reference');
    if (row.SignedIn === true) receipt.report('attendance', location, 'check_in_time_not_in_source_class_start_for_history');
    receipt.unused('bookings', source, ['Id','ClassId','ClientId','ServiceId','SiteId','WebSignup','Action','SignedIn','Missed','LateCancelled',
      'MakeUp','LastModifiedDateTime','StartDateTime','EndDateTime','Name','StaffId','LocationId','ClientUniqueId','ServiceName','Service','ProductId']);
  }
  for (const location of attendanceLocations) {
    receipt.count('attendance', location, attendees.has(location) ? undefined : attendanceFailures.get(location) ?? 'visit_not_carried');
  }

  const queue = [...waiting].map(([id, source]) => ({id, source, joined:dateTime(source.row.RequestDateTime,
    importedClasses.get(key(source.row.ClassId) ?? '')?.timeZone)}))
    .sort((a,b) => (a.joined ?? '').localeCompare(b.joined ?? ''));
  for (const [index, {id, source, joined}] of queue.entries()) {
    const {row, location} = source;
    const entry = importedClasses.get(key(row.ClassId) ?? ''), member = importedMembers.get(reference(row.Client) ?? '');
    const createdAt = joined;
    const pair = member && entry ? member.id + ':' + entry.id : '';
    const reason = !entry ? 'class_not_carried' : !member ? 'client_not_carried' : row.EnrollmentDateForward ? 'enrollment_waitlist_not_supported' : !createdAt ? 'invalid_or_ambiguous_queue_time'
      : typeof row.Web !== 'boolean' ? 'unknown_waitlist_channel' : held.has(pair) ? 'client_already_on_roster_or_waitlist' : undefined;
    receipt.count('waitlist', location, reason);
    if (reason || !entry || !member || !createdAt) continue;
    held.add(pair);
    put('booking', {id:native('waitlist', id), classId:entry.id, personId:member.id, status:'waitlisted',
      createdAt, sequence:index - queue.length, capacityPool:'online', bookingChannel:row.Web ? 'online' : 'desk',
      cancelTerms:cancelTerms(state, entry), source:sourceName});
    receipt.unused('waitlist', source, ['Id','ClassId','Client','RequestDateTime','Web','ClassDate','ClassSchedule','VisitRefNo']);
  }
  if (!capture.publishTimetable) {
    for (const [id, source] of classes) {
      if (importedClasses.get(id)?.status === 'published') receipt.report('classes', source.location, 'public_timetable_held_for_owner');
    }
  }
  if (list(state, 'waiver').length) receipt.report('classes', 'classes', 'existing_strap_waiver_rules_apply_to_new_bookings');
  for (const field of ['clientContracts', 'clientMemberships', 'payments', 'waivers']) {
    receipt.report('clients', field, 'outside_snapshot_scope');
  }
  return {people, records, receipt:receipt.result()};
}
