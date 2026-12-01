-- The URL is a read credential local to this installation.
CREATE TABLE st_calendar_subscriptions (
  person_id TEXT PRIMARY KEY REFERENCES st_people(id) ON DELETE CASCADE,
  operator_id TEXT NOT NULL REFERENCES oa_operators(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TRIGGER st_calendar_subscription_person_changed
AFTER UPDATE OF active, erased_at, email, role ON st_people
WHEN NEW.active = 0 OR NEW.erased_at IS NOT NULL
  OR lower(NEW.email) IS NOT lower(OLD.email) OR NEW.role <> OLD.role
BEGIN
  DELETE FROM st_calendar_subscriptions WHERE person_id = NEW.id;
END;
