CREATE TABLE st_integration_webhooks (
 integration_id TEXT PRIMARY KEY REFERENCES st_integrations(id), url TEXT NOT NULL, sealed_secret TEXT NOT NULL,
 revision TEXT NOT NULL
);
CREATE TABLE st_integration_deliveries (
 seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, integration_id TEXT NOT NULL REFERENCES st_integrations(id),
 revision TEXT NOT NULL, event TEXT NOT NULL, occurred_at INTEGER NOT NULL, location_id TEXT NOT NULL,
 person_id TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','delivered','failed','cancelled')),
 claim TEXT, lease_until INTEGER
);
CREATE INDEX st_integration_deliveries_queue ON st_integration_deliveries(status,seq);
CREATE INDEX st_integration_deliveries_lease ON st_integration_deliveries(lease_until) WHERE lease_until IS NOT NULL;
CREATE INDEX st_integration_deliveries_key ON st_integration_deliveries(integration_id,seq);
CREATE INDEX st_integration_deliveries_person ON st_integration_deliveries(person_id);
CREATE TABLE st_integration_attempts (
 id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL REFERENCES st_integration_deliveries(id) ON DELETE CASCADE,
 started_at INTEGER NOT NULL, finished_at INTEGER, http_status INTEGER, result TEXT
);
CREATE INDEX st_integration_attempts_delivery ON st_integration_attempts(delivery_id,started_at);
