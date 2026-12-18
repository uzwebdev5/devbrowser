-- 0004_ai_translate: Phase 4 (DATABASE.md 2.14-2.16 and the D13 translation_history).

-- 2.14 ai_providers. One row per provider kind (v1: fixed base URLs, no user URL). The API key exists ONLY as
-- `api_key_enc`, ciphertext produced by the OS key store (Electron safeStorage / DPAPI); never plaintext.
CREATE TABLE ai_providers (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL UNIQUE CHECK (kind IN ('openai','anthropic','gemini')),
  display_name     TEXT NOT NULL,
  api_key_enc      BLOB,
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  key_saved_at     INTEGER,
  last_test_at     INTEGER,
  last_test_ok     INTEGER CHECK (last_test_ok IS NULL OR last_test_ok IN (0,1)),
  last_test_error  TEXT,
  created_at       INTEGER NOT NULL CHECK (created_at > 0),
  updated_at       INTEGER NOT NULL CHECK (updated_at > 0)
);

-- 2.15 ai_conversations (never written for private windows).
CREATE TABLE ai_conversations (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces (id) ON DELETE SET NULL,
  provider_kind TEXT,
  model        TEXT,
  title        TEXT NOT NULL,
  page_url     TEXT,
  archived     INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  created_at   INTEGER NOT NULL CHECK (created_at > 0),
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0)
);
CREATE INDEX idx_ai_conversations_updated ON ai_conversations (updated_at DESC);

-- 2.16 ai_messages. Page text that was sent as context is NOT stored: only used_page_context / context_bytes.
CREATE TABLE ai_messages (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES ai_conversations (id) ON DELETE CASCADE,
  role             TEXT NOT NULL CHECK (role IN ('user','assistant','system','error')),
  content          TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('complete','streaming','cancelled','error')),
  error_code       TEXT,
  used_page_context INTEGER NOT NULL DEFAULT 0 CHECK (used_page_context IN (0,1)),
  context_bytes    INTEGER,
  model            TEXT,
  seq              INTEGER NOT NULL,
  created_at       INTEGER NOT NULL CHECK (created_at > 0),
  UNIQUE (conversation_id, seq)
);

-- Remembered "Always for this site" consent: page text of `origin` may be sent to `provider` (an AI provider kind
-- or a translation provider id). Never written for private windows.
CREATE TABLE ai_consents (
  origin      TEXT NOT NULL,
  provider    TEXT NOT NULL,
  created_at  INTEGER NOT NULL CHECK (created_at > 0),
  PRIMARY KEY (origin, provider)
);

-- Translation providers (credentials / endpoint). `api_key_enc` is OS-key-store ciphertext. `endpoint_url` is
-- only used by LibreTranslate (user-supplied, https-validated).
CREATE TABLE translation_providers (
  kind         TEXT PRIMARY KEY CHECK (kind IN ('google','libretranslate')),
  api_key_enc  BLOB,
  endpoint_url TEXT,
  updated_at   INTEGER NOT NULL CHECK (updated_at > 0)
);

-- D13 translation_history. Excerpts are stored only when the user opts in (default: hashes and lengths only).
CREATE TABLE translation_history (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT REFERENCES workspaces (id) ON DELETE SET NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('page','selection')),
  source_lang        TEXT,
  target_lang        TEXT NOT NULL,
  provider_kind      TEXT NOT NULL,
  source_hash        TEXT NOT NULL,
  source_chars       INTEGER NOT NULL DEFAULT 0,
  source_excerpt     TEXT,
  translated_excerpt TEXT,
  page_url           TEXT,
  created_at         INTEGER NOT NULL CHECK (created_at > 0)
);
CREATE INDEX idx_translation_history_created ON translation_history (created_at DESC);
