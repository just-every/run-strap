-- Only this installation may claim its unattempted announcement email.
CREATE TABLE st_announcement_dispatches (
 id TEXT PRIMARY KEY REFERENCES st_notice_deliveries(id) ON DELETE CASCADE,
 origin TEXT NOT NULL
);
CREATE TRIGGER st_announcement_dispatch_claimed
 AFTER UPDATE OF status ON st_notice_deliveries
 WHEN NEW.source_kind='announcement' AND NEW.status<>'queued'
 BEGIN
 DELETE FROM st_announcement_dispatches WHERE id=NEW.id;
 END;
