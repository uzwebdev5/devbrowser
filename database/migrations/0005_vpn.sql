-- 0005_vpn: Phase 5 (DATABASE.md 2.18 vpn_profiles).
-- One row per DevBrowser VPN profile. Credentials exist ONLY as OS-key-store ciphertext (`username_enc`,
-- `secret_enc` = sealed JSON {password, psk?}); never plaintext. `system_entry_name` is the Windows VPN profile
-- DevBrowser created ("DevBrowser - <id>"); it is the only kind of Windows profile DevBrowser ever removes.
CREATE TABLE vpn_profiles (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL UNIQUE,
  provider_kind     TEXT NOT NULL CHECK (provider_kind IN ('windows_ras')),
  source            TEXT NOT NULL CHECK (source IN ('vpngate','custom')),
  server_address    TEXT NOT NULL,
  protocol          TEXT NOT NULL CHECK (protocol IN ('l2tp','sstp','ikev2')),
  username_enc      BLOB,
  secret_enc        BLOB,
  config_json       TEXT,
  system_entry_name TEXT NOT NULL UNIQUE,
  last_connected_at INTEGER,
  created_at        INTEGER NOT NULL CHECK (created_at > 0),
  updated_at        INTEGER NOT NULL CHECK (updated_at > 0)
);
