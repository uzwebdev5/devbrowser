-- 0003_workspaces_vault: Phase 3 (DATABASE.md 2.2, 2.3, 2.9).

-- Workspace-specific preference: optional default search engine (NULL = use the global default).
ALTER TABLE workspaces ADD COLUMN search_engine_id TEXT REFERENCES search_engines (id) ON DELETE SET NULL;

-- 2.3 workspace_tabs: the saved tab set of a workspace (written for the ACTIVE workspace on every snapshot and
-- when switching away; read when switching to / starting in the workspace).
CREATE TABLE workspace_tabs (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  url              TEXT NOT NULL,
  title            TEXT,
  favicon_url      TEXT,
  pinned           INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  position         INTEGER NOT NULL,
  is_active        INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  zoom_level       REAL NOT NULL DEFAULT 0,
  nav_history_json TEXT CHECK (nav_history_json IS NULL OR json_valid(nav_history_json)),
  created_at       INTEGER NOT NULL CHECK (created_at > 0)
);
CREATE INDEX idx_workspace_tabs_ws_position ON workspace_tabs (workspace_id, position);

-- 2.9 password_vault: ONE header row + encrypted entries. Entry plaintext (origin, title, username, password,
-- notes) exists only inside `payload` (AES-256-GCM); `origin_hash` is an HMAC (key derived from the vault key),
-- so even the origin is not stored in clear.
CREATE TABLE password_vault (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('header','entry')),
  origin_hash    BLOB,
  payload        BLOB NOT NULL,
  nonce          BLOB,
  tag            BLOB,
  format_version INTEGER NOT NULL,
  created_at     INTEGER NOT NULL CHECK (created_at > 0),
  updated_at     INTEGER NOT NULL CHECK (updated_at > 0),
  last_used_at   INTEGER,
  CHECK (kind = 'header' OR (nonce IS NOT NULL AND length(nonce) = 12 AND tag IS NOT NULL AND length(tag) = 16))
);
CREATE UNIQUE INDEX uq_password_vault_header ON password_vault (kind) WHERE kind = 'header';
CREATE INDEX idx_password_vault_origin ON password_vault (kind, origin_hash);
