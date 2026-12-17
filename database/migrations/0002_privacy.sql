-- 0002_privacy: Phase 2 schema (DevShield, permissions). See docs/DATABASE.md sections 2.11, 2.12, 2.13, 2.19.
-- Deviations from the Phase 0 design (recorded in DATABASE.md): `filter_lists.category` added; `blocked_requests`
-- stores hourly AGGREGATES (one row per hour/page host/request host/category with a counter), never one row per
-- request and never a full URL; `shield_settings` keeps only the columns the product uses.

-- 2.13 filter_lists. Builtin rows are seeds; their source URLs are configuration, downloaded at runtime on the
-- user's machine (no list content ships with the app).
CREATE TABLE filter_lists (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  kind               TEXT NOT NULL CHECK (kind IN ('builtin','custom')),
  category           TEXT NOT NULL CHECK (category IN ('ad','tracker','malicious','custom')),
  source_url         TEXT CHECK (source_url IS NULL OR (source_url LIKE 'https://%' AND length(source_url) <= 2048)),
  enabled            INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  version            TEXT,
  etag               TEXT,
  last_modified      TEXT,
  sha256             TEXT,
  rule_count         INTEGER NOT NULL DEFAULT 0,
  invalid_rule_count INTEGER NOT NULL DEFAULT 0,
  cache_path         TEXT,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','updating','error','disabled')),
  last_error         TEXT,
  last_checked_at    INTEGER,
  last_updated_at    INTEGER,
  position           INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL CHECK (created_at > 0),
  updated_at         INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE UNIQUE INDEX uq_filter_lists_source ON filter_lists (source_url) WHERE source_url IS NOT NULL;

INSERT INTO filter_lists (id, name, kind, category, source_url, enabled, status, position, created_at, updated_at) VALUES
  ('easylist',    'EasyList',                  'builtin', 'ad',        'https://easylist.to/easylist/easylist.txt',                      1, 'pending', 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('easyprivacy', 'EasyPrivacy',               'builtin', 'tracker',   'https://easylist.to/easylist/easyprivacy.txt',                   1, 'pending', 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('badware',     'uBlock filters - Badware risks', 'builtin', 'malicious', 'https://ublockorigin.github.io/uAssets/filters/badware.txt', 1, 'pending', 2, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

-- 2.11 shield_settings: one global row plus per-site overrides. A site row with enabled = 0 is an allowlisted site.
CREATE TABLE shield_settings (
  id           TEXT PRIMARY KEY,
  scope        TEXT NOT NULL CHECK (scope IN ('global','site')),
  site_host    TEXT CHECK (site_host IS NULL OR length(site_host) BETWEEN 1 AND 253),
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  custom_rules TEXT CHECK (custom_rules IS NULL OR length(custom_rules) <= 262144),
  created_at   INTEGER NOT NULL CHECK (created_at > 0),
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0),
  CHECK ((scope = 'global') = (site_host IS NULL))
);
CREATE UNIQUE INDEX uq_shield_settings_scope ON shield_settings (scope, COALESCE(workspace_id, ''), COALESCE(site_host, ''));

INSERT INTO shield_settings (id, scope, site_host, workspace_id, enabled, custom_rules, created_at, updated_at) VALUES
  ('shield-global', 'global', NULL, NULL, 1, NULL, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

-- 2.12 blocked_requests: hourly aggregates (bounded; pruned after 30 days). No rows for incognito sessions.
CREATE TABLE blocked_requests (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket_ts      INTEGER NOT NULL CHECK (bucket_ts >= 0),
  page_host      TEXT NOT NULL,
  request_host   TEXT NOT NULL,
  category       TEXT NOT NULL CHECK (category IN ('ad','tracker','malicious','custom')),
  filter_list_id TEXT REFERENCES filter_lists (id) ON DELETE SET NULL,
  count          INTEGER NOT NULL CHECK (count > 0)
);
CREATE UNIQUE INDEX uq_blocked_requests_bucket ON blocked_requests (bucket_ts, page_host, request_host, category);
CREATE INDEX idx_blocked_requests_ts ON blocked_requests (bucket_ts);
CREATE INDEX idx_blocked_requests_category ON blocked_requests (category, bucket_ts);

-- 2.19 permissions: only explicit decisions are stored ('ask' is the absence of a row). Never written for incognito.
CREATE TABLE permissions (
  id           TEXT PRIMARY KEY,
  origin       TEXT NOT NULL CHECK (length(origin) BETWEEN 8 AND 300),
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  permission   TEXT NOT NULL CHECK (permission IN ('camera','microphone','geolocation','notifications','popups','clipboard-read','clipboard-write')),
  setting      TEXT NOT NULL CHECK (setting IN ('allow','deny')),
  expires_at   INTEGER,
  created_at   INTEGER NOT NULL CHECK (created_at > 0),
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE UNIQUE INDEX uq_permissions_decision ON permissions (COALESCE(workspace_id, ''), origin, permission);
CREATE INDEX idx_permissions_origin ON permissions (origin);
