-- Restroom Check (Chili's #605) database
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'team',          -- team | manager
  pin_hash TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS restrooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  team_token TEXT NOT NULL UNIQUE,            -- QR inside the restroom for the team
  guest_token TEXT NOT NULL UNIQUE,           -- QR for guests to flag a problem
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  last_alert_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restroom_id INTEGER NOT NULL,
  member_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,                        -- epoch ms
  items TEXT NOT NULL,                        -- JSON: checklist items done
  missed TEXT NOT NULL DEFAULT '[]',          -- JSON: checklist items not done
  complete INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checks_room_ts ON checks(restroom_id, ts);
CREATE INDEX IF NOT EXISTS idx_checks_ts ON checks(ts);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  restroom_id INTEGER NOT NULL,
  source TEXT NOT NULL,                       -- team | guest
  member_id INTEGER,
  category TEXT NOT NULL,
  note TEXT,
  photo TEXT,                                 -- small JPEG data URL, cleared after 30 days
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_issues_open ON issues(resolved_at, created_at);
CREATE INDEX IF NOT EXISTS idx_issues_created ON issues(created_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS throttle (
  k TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_throttle ON throttle(k, ts);
