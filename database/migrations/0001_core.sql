-- 0001_core: Phase 1 schema (DATABASE.md sections 2.1-2.8, 2.10).
-- `workspaces` is created now (and seeded as in DATABASE.md 2.2) only so that the foreign keys of the other
-- tables are real from day one; there is no workspace UI before Phase 3.

CREATE TABLE workspaces (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  icon           TEXT NOT NULL,
  color          TEXT NOT NULL CHECK (color GLOB '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]'),
  isolated       INTEGER NOT NULL DEFAULT 0 CHECK (isolated IN (0,1)),
  partition      TEXT NOT NULL,
  position       INTEGER NOT NULL,
  is_default     INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  last_active_at INTEGER,
  created_at     INTEGER NOT NULL CHECK (created_at > 0),
  updated_at     INTEGER NOT NULL CHECK (updated_at > 0),
  UNIQUE (name COLLATE NOCASE)
);
CREATE INDEX idx_workspaces_position ON workspaces (position);
CREATE UNIQUE INDEX uq_workspaces_default ON workspaces (is_default) WHERE is_default = 1;

INSERT INTO workspaces (id, name, icon, color, isolated, partition, position, is_default, created_at, updated_at) VALUES
  ('ws-personal',    'Personal',    'user',           '#3D8BFF', 0, 'persist:default', 0, 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('ws-development', 'Development', 'code',           '#8B5CF6', 0, 'persist:default', 1, 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('ws-business',    'Business',    'briefcase',      '#3DDC97', 0, 'persist:default', 2, 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('ws-research',    'Research',    'search',         '#FFB547', 0, 'persist:default', 3, 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('ws-learning',    'Learning',    'graduation-cap', '#FF5D6C', 0, 'persist:default', 4, 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

-- 2.1 browser_settings
CREATE TABLE browser_settings (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  key          TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  value_json   TEXT NOT NULL CHECK (json_valid(value_json)),
  created_at   INTEGER NOT NULL CHECK (created_at > 0),
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE UNIQUE INDEX uq_browser_settings_scope_key ON browser_settings (COALESCE(workspace_id, ''), key);

-- 2.10 search_engines (seeds per owner decision D6: DuckDuckGo default; Brave, Google, Bing selectable)
CREATE TABLE search_engines (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  keyword    TEXT NOT NULL UNIQUE CHECK (length(keyword) BETWEEN 1 AND 32),
  search_url TEXT NOT NULL CHECK (search_url LIKE 'https://%' AND instr(search_url, '{searchTerms}') > 0),
  suggest_url TEXT CHECK (suggest_url IS NULL OR suggest_url LIKE 'https://%'),
  is_default INTEGER NOT NULL CHECK (is_default IN (0,1)),
  is_builtin INTEGER NOT NULL CHECK (is_builtin IN (0,1)),
  position   INTEGER NOT NULL,
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  updated_at INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE UNIQUE INDEX uq_search_engines_default ON search_engines (is_default) WHERE is_default = 1;

INSERT INTO search_engines (id, name, keyword, search_url, suggest_url, is_default, is_builtin, position, created_at, updated_at) VALUES
  ('duckduckgo', 'DuckDuckGo',  'ddg',    'https://duckduckgo.com/?q={searchTerms}',        NULL, 1, 1, 0, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('brave',      'Brave Search','brave',  'https://search.brave.com/search?q={searchTerms}', NULL, 0, 1, 1, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('google',     'Google',      'google', 'https://www.google.com/search?q={searchTerms}',   NULL, 0, 1, 2, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000),
  ('bing',       'Bing',        'bing',   'https://www.bing.com/search?q={searchTerms}',     NULL, 0, 1, 3, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);

-- 2.4 tabs (session snapshot; non-incognito only; there is deliberately no incognito column)
CREATE TABLE tabs (
  id               TEXT PRIMARY KEY,
  window_id        TEXT NOT NULL,
  workspace_id     TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  url              TEXT NOT NULL,
  title            TEXT,
  favicon_url      TEXT,
  pinned           INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  position         INTEGER NOT NULL,
  is_active        INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  zoom_level       REAL NOT NULL DEFAULT 0,
  nav_history_json TEXT CHECK (nav_history_json IS NULL OR json_valid(nav_history_json)),
  state            TEXT NOT NULL CHECK (state IN ('open','closed','discarded')),
  closed_at        INTEGER,
  created_at       INTEGER NOT NULL CHECK (created_at > 0),
  updated_at       INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE INDEX idx_tabs_window_state_position ON tabs (window_id, state, position);
CREATE INDEX idx_tabs_state_closed_at ON tabs (state, closed_at DESC);

-- 2.5 bookmark_folders
CREATE TABLE bookmark_folders (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  parent_id    TEXT REFERENCES bookmark_folders (id) ON DELETE CASCADE,
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  position     INTEGER NOT NULL,
  created_at   INTEGER NOT NULL CHECK (created_at > 0),
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE INDEX idx_bookmark_folders_scope ON bookmark_folders (workspace_id, parent_id, position);
CREATE UNIQUE INDEX uq_bookmark_folders_name
  ON bookmark_folders (COALESCE(workspace_id, ''), COALESCE(parent_id, ''), name COLLATE NOCASE);

-- 2.6 bookmarks (search uses LIKE with these indexes; FTS5 is not used in Phase 1, see docs/DATABASE.md)
CREATE TABLE bookmarks (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  folder_id    TEXT REFERENCES bookmark_folders (id) ON DELETE CASCADE,
  url          TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 8192),
  title        TEXT NOT NULL,
  favicon_url  TEXT,
  position     INTEGER NOT NULL,
  created_at   INTEGER NOT NULL CHECK (created_at > 0),
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE INDEX idx_bookmarks_folder_position ON bookmarks (folder_id, position);
CREATE INDEX idx_bookmarks_url ON bookmarks (url);
CREATE INDEX idx_bookmarks_workspace ON bookmarks (workspace_id);

-- 2.7 history (one row per visit)
CREATE TABLE history (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE CASCADE,
  url          TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 8192),
  host         TEXT NOT NULL,
  title        TEXT,
  visited_at   INTEGER NOT NULL CHECK (visited_at > 0),
  transition   TEXT NOT NULL CHECK (transition IN ('typed','link','reload','bookmark','redirect','search'))
);
CREATE INDEX idx_history_visited_at ON history (visited_at DESC);
CREATE INDEX idx_history_url ON history (url);
CREATE INDEX idx_history_host_visited ON history (host, visited_at DESC);
CREATE INDEX idx_history_workspace_visited ON history (workspace_id, visited_at DESC);

-- 2.8 downloads
CREATE TABLE downloads (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT REFERENCES workspaces (id) ON DELETE SET NULL,
  url            TEXT NOT NULL,
  referrer       TEXT,
  filename       TEXT NOT NULL,
  save_path      TEXT NOT NULL,
  mime_type      TEXT,
  total_bytes    INTEGER,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  state          TEXT NOT NULL CHECK (state IN ('in_progress','paused','completed','cancelled','interrupted','failed')),
  can_resume     INTEGER NOT NULL DEFAULT 0 CHECK (can_resume IN (0,1)),
  error          TEXT,
  etag           TEXT,
  last_modified  TEXT,
  started_at     INTEGER NOT NULL CHECK (started_at > 0),
  completed_at   INTEGER,
  created_at     INTEGER NOT NULL CHECK (created_at > 0),
  updated_at     INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE INDEX idx_downloads_state ON downloads (state);
CREATE INDEX idx_downloads_started ON downloads (started_at DESC);
