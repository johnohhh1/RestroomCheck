-- Phone alerts (Web Push): which phones get alerts, and where each alert stands.
CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_push_member ON push_subs(member_id);

CREATE TABLE IF NOT EXISTS alert_state (
  key TEXT PRIMARY KEY,                       -- due:<room> | overdue:<room> | low:<room> | issue:<id>
  episode TEXT NOT NULL,                      -- changes when it's a new problem
  last_sent INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL DEFAULT 0,
  acked_until INTEGER NOT NULL DEFAULT 0,     -- On it / Snooze
  acked_by INTEGER,
  updated_at INTEGER NOT NULL
);

ALTER TABLE members ADD COLUMN last_seen INTEGER;
