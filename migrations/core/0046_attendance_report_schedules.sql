ALTER TABLE st_managers ADD COLUMN report_grant_id TEXT;

-- Authorization follows the native location grant or the current staff export scope.
CREATE VIEW st_attendance_report_recipients AS
SELECT p.id AS person_id,p.name,o.id AS operator_id,o.email,l.value AS location_id,
       'manager:' || coalesce(m.report_grant_id, m.granted_at || ':' || m.location_ids) AS grant_key
FROM st_managers m JOIN st_people p ON p.id=m.person_id
JOIN oa_operators o ON lower(o.email)=lower(p.email), json_each(m.location_ids) l
WHERE p.active=1 AND p.erased_at IS NULL AND p.role='member' AND o.status='active' AND o.role!='owner'
  AND NOT EXISTS (SELECT 1 FROM st_records WHERE id='staff-access:' || p.id)
  AND NOT EXISTS (SELECT 1 FROM st_finance_users WHERE person_id=p.id)
UNION
SELECT p.id,p.name,o.id,o.email,l.value,'staff:' || json_extract(a.data,'$.version')
FROM st_records a JOIN st_people p ON a.id='staff-access:' || p.id
JOIN oa_operators o ON lower(o.email)=lower(p.email),
     json_each(a.data,'$.rights.exports.scopes') s, json_each(s.value,'$.locationIds') l
WHERE a.kind='staffAccess' AND json_extract(a.data,'$.personId')=p.id
  AND json_extract(a.data,'$.role')='manager' AND json_extract(a.data,'$.enabled')=1
  AND json_extract(a.data,'$.rights.exports.enabled')=1
  AND EXISTS (SELECT 1 FROM json_each(s.value,'$.doors') WHERE value='all')
  AND p.active=1 AND p.erased_at IS NULL AND p.role='member' AND o.status='active' AND o.role!='owner';

CREATE TABLE st_attendance_report_schedules (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  grant_key TEXT NOT NULL,
  filters TEXT NOT NULL CHECK(json_valid(filters)),
  time_zone TEXT NOT NULL,
  first_date TEXT NOT NULL,
  next_at INTEGER NOT NULL,
  stopped_at INTEGER
);
CREATE UNIQUE INDEX st_attendance_report_schedule_active
  ON st_attendance_report_schedules(person_id,operator_id,location_id,grant_key,filters,first_date) WHERE stopped_at IS NULL;
CREATE INDEX st_attendance_report_schedule_due ON st_attendance_report_schedules(next_at) WHERE stopped_at IS NULL;

CREATE TABLE st_attendance_report_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES st_attendance_report_schedules(id) ON DELETE CASCADE,
  scheduled_at INTEGER NOT NULL,
  totals TEXT CHECK(totals IS NULL OR json_valid(totals)),
  email_status TEXT NOT NULL,
  UNIQUE(schedule_id,scheduled_at)
);
CREATE INDEX st_attendance_report_run_email ON st_attendance_report_runs(scheduled_at) WHERE email_status='queued';
