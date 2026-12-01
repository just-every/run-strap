-- Local delivery authority is excluded from native backups, even at the same origin.
CREATE TABLE st_announcement_connections (
 id INTEGER PRIMARY KEY CHECK(id=1),
 origin TEXT NOT NULL
);
