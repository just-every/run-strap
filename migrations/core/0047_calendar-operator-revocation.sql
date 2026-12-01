-- Native identity changes invalidate calendar links as well as sign-in authority.
CREATE TRIGGER st_calendar_subscription_operator_changed
AFTER UPDATE OF status, role, email ON oa_operators
WHEN NEW.status <> OLD.status OR NEW.role <> OLD.role OR lower(NEW.email) <> lower(OLD.email)
BEGIN
  DELETE FROM st_calendar_subscriptions WHERE operator_id = NEW.id;
END;
