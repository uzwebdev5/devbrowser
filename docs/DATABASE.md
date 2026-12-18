# DevBrowser Database Design

Engine: SQLite via `better-sqlite3` 13.2.0 (D1, approved). File: `<userData>/devbrowser.db`. Main process only. Renderers never touch it.

## 1. Conventions

- IDs: `TEXT` primary keys, UUIDv7-style (time-ordered) generated in code; `settings`-like tables use natural keys.
- Timestamps: `INTEGER` unix epoch milliseconds, UTC. Every table has `created_at`; mutable tables also `updated_at`. Set by repository code, with `CHECK (created_at > 0)`.
- Booleans: `INTEGER NOT NULL CHECK (x IN (0,1))`.
- Enums: `TEXT` with `CHECK (col IN (...))`.
- JSON: `TEXT` validated by zod before write, `CHECK (json_valid(col))`.
- Pragmas on open: `journal_mode=WAL`, `foreign_keys=ON`, `synchronous=NORMAL`, `busy_timeout=5000`, `secure_delete=ON` for vault-related deletes (best effort), `trusted_schema=OFF`.
- Incognito data is never written to any table (enforced in services; `tabs.incognito` column does not exist on purpose).
- `workspace_id NULL` means global scope where noted.

## 2. Tables

Legend: PK primary key, FK foreign key, UQ unique, IDX index, (enc) = encrypted before persistence.

### 2.1 browser_settings
Typed key/value store, global or per workspace.
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE CASCADE | NULL = global |
| key | TEXT NOT NULL | namespaced, e.g. `ui.theme`, `startup.mode`, `session.clean_shutdown` |
| value_json | TEXT NOT NULL | validated against settings schema in `shared/schemas/settings.ts` |
| updated_at, created_at | INTEGER | |
UQ: `(COALESCE(workspace_id,''), key)` (unique index on expression). Unknown keys are rejected by SettingsService.

### 2.2 workspaces
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| name | TEXT NOT NULL | 1-64 chars, UQ (case-insensitive: `UNIQUE(name COLLATE NOCASE)`) |
| icon | TEXT NOT NULL | lucide icon name from allowlist |
| color | TEXT NOT NULL | `#RRGGBB` check via GLOB |
| isolated | INTEGER NOT NULL DEFAULT 0 | 1 = own partition `persist:ws-<id>` |
| partition | TEXT NOT NULL | actual partition string (derived, stored for stability) |
| position | INTEGER NOT NULL | ordering |
| is_default | INTEGER NOT NULL DEFAULT 0 | exactly one row 1 (partial unique index) |
| last_active_at | INTEGER NULL | |
| created_at, updated_at | INTEGER | |
Seeded: Personal (default), Development, Business, Research, Learning. IDX `(position)`; partial UQ `ON workspaces(is_default) WHERE is_default=1`.

### 2.3 workspace_tabs
Explicitly saved tab sets for a workspace (restore workspace session).
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NOT NULL FK workspaces(id) ON DELETE CASCADE | |
| url | TEXT NOT NULL | |
| title | TEXT NULL | |
| favicon_url | TEXT NULL | |
| pinned | INTEGER NOT NULL DEFAULT 0 | |
| position | INTEGER NOT NULL | |
| nav_history_json | TEXT NULL | max 10 entries |
| created_at | INTEGER | |
IDX `(workspace_id, position)`.

### 2.4 tabs
Live session snapshot (crash recovery) and recently closed tabs. Non-incognito only.
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| window_id | TEXT NOT NULL | session-local window key |
| workspace_id | TEXT NOT NULL FK workspaces(id) ON DELETE CASCADE | |
| url | TEXT NOT NULL | |
| title | TEXT NULL | |
| favicon_url | TEXT NULL | |
| pinned | INTEGER NOT NULL DEFAULT 0 | |
| position | INTEGER NOT NULL | |
| is_active | INTEGER NOT NULL DEFAULT 0 | |
| zoom_level | REAL NOT NULL DEFAULT 0 | |
| nav_history_json | TEXT NULL | |
| state | TEXT NOT NULL CHECK IN ('open','closed','discarded') | closed = recently closed stack |
| closed_at | INTEGER NULL | |
| created_at, updated_at | INTEGER | |
IDX `(window_id, state, position)`, `(state, closed_at DESC)`. Closed rows pruned to newest 25 and 30 days.

### 2.5 bookmark_folders
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE CASCADE | NULL = shared across workspaces |
| parent_id | TEXT NULL FK bookmark_folders(id) ON DELETE CASCADE | cycle prevention in service (not DB) |
| name | TEXT NOT NULL | 1-256 |
| position | INTEGER NOT NULL | |
| created_at, updated_at | INTEGER | |
IDX `(workspace_id, parent_id, position)`. UQ `(COALESCE(workspace_id,''), COALESCE(parent_id,''), name COLLATE NOCASE)`.

### 2.6 bookmarks
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE CASCADE | |
| folder_id | TEXT NULL FK bookmark_folders(id) ON DELETE CASCADE | NULL = root |
| url | TEXT NOT NULL | normalized, allowed schemes only |
| title | TEXT NOT NULL | |
| favicon_url | TEXT NULL | |
| position | INTEGER NOT NULL | |
| created_at, updated_at | INTEGER | |
Note: deleting a folder deletes its contents (DB cascade); the service asks for confirmation first. IDX `(folder_id, position)`, `(url)`, `(workspace_id)`. Search: FTS5 virtual table `bookmarks_fts(title, url)` with triggers (if FTS5 present in chosen driver build **[verify]**), else `LIKE` with index.

### 2.7 history
One row per visit.
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE CASCADE | |
| url | TEXT NOT NULL | stripped of fragments; credentials in URL removed |
| host | TEXT NOT NULL | for grouping and suggestions |
| title | TEXT NULL | |
| visited_at | INTEGER NOT NULL | |
| transition | TEXT NOT NULL CHECK IN ('typed','link','reload','bookmark','redirect','search') | |
IDX `(visited_at DESC)`, `(url)`, `(host, visited_at DESC)`, `(workspace_id, visited_at DESC)`. FTS5 `history_fts(title,url)` optional. Retention setting (default: keep; user can clear by range). Address-bar suggestions aggregate with `GROUP BY url` and frecency computed in a query/view.

### 2.8 downloads
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE SET NULL | |
| url | TEXT NOT NULL | final URL |
| referrer | TEXT NULL | |
| filename | TEXT NOT NULL | sanitized |
| save_path | TEXT NOT NULL | absolute, validated within user-chosen dir |
| mime_type | TEXT NULL | |
| total_bytes | INTEGER NULL | |
| received_bytes | INTEGER NOT NULL DEFAULT 0 | |
| state | TEXT NOT NULL CHECK IN ('in_progress','paused','completed','cancelled','interrupted','failed') | |
| can_resume | INTEGER NOT NULL DEFAULT 0 | |
| error | TEXT NULL | |
| etag / last_modified | TEXT NULL | for resume |
| started_at | INTEGER NOT NULL | |
| completed_at | INTEGER NULL | |
| created_at, updated_at | INTEGER | |
IDX `(state)`, `(started_at DESC)`. Progress writes throttled (every 2 s) and on state change. Incognito downloads are not stored.

### 2.9 password_vault
Holds the vault header (one row) and encrypted entries. All secrets encrypted; see section 5.
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| kind | TEXT NOT NULL CHECK IN ('header','entry') | partial UQ so only one header |
| origin_hash | BLOB NULL | entries: HMAC-SHA256(index_key, serialized origin); allows lookup without storing origin plaintext |
| payload | BLOB NOT NULL | entries: AES-256-GCM ciphertext (enc) of JSON `{origin,title,username,password,notes,totp?,customFields?}`; header: JSON of KDF params + wrapped keys (non-secret metadata, wrapped keys are ciphertext) |
| nonce | BLOB NULL | 12 bytes, random per write (entries) |
| tag | BLOB NULL | 16 bytes auth tag if not appended |
| format_version | INTEGER NOT NULL | crypto format version, bound as AAD |
| created_at, updated_at | INTEGER | |
| last_used_at | INTEGER NULL | |
IDX `(kind, origin_hash)`. No plaintext usernames, URLs, titles or passwords in this table. Trade-off: list view requires decrypting all entries after unlock (fine for expected size; decrypted in main and cached in memory only while unlocked).

### 2.10 search_engines
| id TEXT PK | name TEXT NOT NULL | keyword TEXT NOT NULL UQ (e.g. `ddg`) | search_url TEXT NOT NULL (contains `{searchTerms}`; `https` only) | suggest_url TEXT NULL | is_default INTEGER NOT NULL (partial UQ for 1) | is_builtin INTEGER NOT NULL | position INTEGER | created_at, updated_at |
Seeds are decided after D6 approval.

### 2.11 shield_settings
Global row plus per-site overrides.
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| scope | TEXT NOT NULL CHECK IN ('global','site') | |
| site_host | TEXT NULL | NULL iff global; lowercased registrable host as chosen |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE CASCADE | per-site rules may be workspace-scoped |
| enabled | INTEGER NOT NULL DEFAULT 1 | master toggle for scope |
| block_ads | INTEGER NOT NULL DEFAULT 1 | |
| block_trackers | INTEGER NOT NULL DEFAULT 1 | |
| block_malicious | INTEGER NOT NULL DEFAULT 1 | |
| block_third_party_cookies | INTEGER NOT NULL DEFAULT 1 | |
| custom_rules | TEXT NULL | user rules text (stored plaintext, parsed and validated, never executed) |
| created_at, updated_at | INTEGER | |
CHECK `(scope='global') = (site_host IS NULL)`. UQ `(scope, COALESCE(workspace_id,''), COALESCE(site_host,''))`. Allowlisted sites = `enabled=0` rows.

### 2.12 blocked_requests
Log for statistics and the popup; bounded.
| Column | Type | Notes |
|---|---|---|
| id | INTEGER PK AUTOINCREMENT | high volume; integer for speed |
| ts | INTEGER NOT NULL | |
| workspace_id | TEXT NULL FK workspaces(id) ON DELETE SET NULL | |
| page_host | TEXT NOT NULL | top-level site |
| request_host | TEXT NOT NULL | |
| resource_type | TEXT NOT NULL | script, image, xhr, ... |
| category | TEXT NOT NULL CHECK IN ('ad','tracker','malicious','custom','cookie') | |
| filter_list_id | TEXT NULL FK filter_lists(id) ON DELETE SET NULL | |
| created_at | INTEGER | same as ts |
IDX `(ts)`, `(page_host, ts)`, `(category, ts)`. Writes batched (buffer in memory, flush every 5 s inside one transaction). Retention: 30 days default via periodic prune; per-tab counters are in memory only. No rows for incognito. Full URLs are not stored (privacy).

### 2.13 filter_lists
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| name | TEXT NOT NULL | |
| kind | TEXT NOT NULL CHECK IN ('builtin','custom') | |
| source_url | TEXT NULL | https only; NULL for local/pasted |
| enabled | INTEGER NOT NULL DEFAULT 1 | |
| version | TEXT NULL | list's own `! Version:` header or our monotonic counter |
| etag, last_modified | TEXT NULL | conditional GET |
| sha256 | TEXT NULL | hash of accepted source content |
| rule_count | INTEGER NOT NULL DEFAULT 0 | |
| invalid_rule_count | INTEGER NOT NULL DEFAULT 0 | |
| cache_path | TEXT NULL | relative path under userData/filters (validated) |
| status | TEXT NOT NULL CHECK IN ('ok','updating','error','disabled') | |
| last_error | TEXT NULL | |
| last_checked_at, last_updated_at | INTEGER NULL | |
| created_at, updated_at | INTEGER | |
Seeds: EasyList, EasyPrivacy (source URLs recorded at implementation; they must be verified then).

### 2.14 ai_providers
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| kind | TEXT NOT NULL CHECK IN ('openai','anthropic','gemini','local') | |
| display_name | TEXT NOT NULL | |
| base_url | TEXT NULL | override (https, or localhost for local) |
| default_model | TEXT NULL | |
| api_key_enc | BLOB NULL | (enc) Electron safeStorage ciphertext |
| enabled | INTEGER NOT NULL DEFAULT 1 | |
| consent_given_at | INTEGER NULL | provider-level "I understand data goes to this provider" |
| options_json | TEXT NULL | non-secret (temperature, max tokens) |
| created_at, updated_at | INTEGER | |
UQ `(kind, display_name)`. Models list is fetched from the provider live or from a user-edited list; no hardcoded claim about availability.

### 2.15 ai_conversations
| id TEXT PK | workspace_id TEXT NULL FK workspaces ON DELETE SET NULL | provider_id TEXT NULL FK ai_providers ON DELETE SET NULL | model TEXT NULL | title TEXT NOT NULL | page_url TEXT NULL (origin+path of page context, no query) | archived INTEGER DEFAULT 0 | created_at, updated_at |
IDX `(updated_at DESC)`, `(workspace_id, updated_at DESC)`. Not created for incognito unless the user opts in.

### 2.16 ai_messages
| id TEXT PK | conversation_id TEXT NOT NULL FK ai_conversations ON DELETE CASCADE | role TEXT CHECK IN ('user','assistant','system','error') | content TEXT NOT NULL | status TEXT CHECK IN ('complete','streaming','cancelled','error') | error_code TEXT NULL | used_page_context INTEGER NOT NULL DEFAULT 0 | context_bytes INTEGER NULL | model TEXT NULL | input_tokens, output_tokens INTEGER NULL | seq INTEGER NOT NULL | created_at |
UQ `(conversation_id, seq)`. Page text sent as context is not stored, only metadata (`used_page_context`, `context_bytes`), to avoid persisting page contents (privacy). Message content is stored plaintext by default; option "encrypt conversations with vault key" is an open item for Phase 4 (not decided).

### 2.17 translation_settings
| id TEXT PK | workspace_id TEXT NULL FK ON DELETE CASCADE (NULL = global) | provider_kind TEXT NOT NULL (adapter id) | target_language TEXT NOT NULL (BCP-47 from allowlist: uz,en,ru,tr,de,fr,es,zh) | auto_detect INTEGER DEFAULT 1 | auto_translate_prompt INTEGER DEFAULT 1 | never_translate_languages_json TEXT | never_translate_sites_json TEXT | api_key_enc BLOB NULL (enc, safeStorage) | endpoint_url TEXT NULL | created_at, updated_at |
UQ `(COALESCE(workspace_id,''))`.

### 2.18 vpn_profiles
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| name | TEXT NOT NULL UQ | |
| provider_kind | TEXT NOT NULL CHECK IN ('windows_ras','wireguard','proxy', ...) | extend by migration |
| server_address | TEXT NOT NULL | |
| protocol | TEXT NULL | e.g. ikev2, l2tp, sstp |
| username_enc | BLOB NULL | (enc) |
| secret_enc | BLOB NULL | (enc) password/PSK/private key, safeStorage |
| config_json | TEXT NULL | non-secret provider options |
| system_entry_name | TEXT NULL | RAS phonebook entry created by us (for cleanup) |
| last_connected_at | INTEGER NULL | |
| created_at, updated_at | INTEGER | |

### 2.19 permissions
| Column | Type | Notes |
|---|---|---|
| id | TEXT PK | |
| origin | TEXT NOT NULL | scheme+host+port |
| workspace_id | TEXT NULL FK workspaces ON DELETE CASCADE | partition-scoped decisions (NULL = default partition) |
| permission | TEXT NOT NULL CHECK IN ('camera','microphone','geolocation','notifications','popups','clipboard-read','clipboard-write', ...) | Electron permission names mapped in a table |
| setting | TEXT NOT NULL CHECK IN ('allow','deny','ask') | |
| expires_at | INTEGER NULL | for time-limited grants |
| created_at, updated_at | INTEGER | |
UQ `(origin, COALESCE(workspace_id,''), permission)`. IDX `(origin)`.

### Supplementary (APPROVED by owner on 2026-12-17, D13)
- `schema_migrations(version INTEGER PK, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)`.
- `translation_history(id TEXT PK, workspace_id FK nullable, source_lang, target_lang, provider_kind, source_hash TEXT, source_excerpt TEXT NULL, translated_excerpt TEXT NULL, page_url TEXT NULL, kind CHECK IN ('page','selection'), created_at)`; IDX `(created_at DESC)`. Not written for incognito; excerpt storage optional (setting) because it persists page text.

## 3. Relationship overview

```mermaid
erDiagram
  workspaces ||--o{ workspace_tabs : has
  workspaces ||--o{ tabs : has
  workspaces ||--o{ bookmark_folders : scopes
  workspaces ||--o{ bookmarks : scopes
  bookmark_folders ||--o{ bookmark_folders : parent
  bookmark_folders ||--o{ bookmarks : contains
  workspaces ||--o{ history : scopes
  workspaces ||--o{ downloads : scopes
  workspaces ||--o{ shield_settings : site_overrides
  filter_lists ||--o{ blocked_requests : matched_by
  ai_providers ||--o{ ai_conversations : used_by
  ai_conversations ||--o{ ai_messages : contains
  workspaces ||--o{ permissions : scopes
  workspaces ||--o{ browser_settings : overrides
  workspaces ||--o{ translation_settings : overrides
```
Tables without relationships: `password_vault`, `search_engines`, `vpn_profiles` (global).

## 4. Migration strategy

- Files: `database/migrations/NNNN_name.sql` (forward-only SQL, pure DDL/DML) with a TS runner. Version = numeric prefix; `schema_migrations.checksum` = sha256 of file, mismatch on an applied migration aborts startup (tamper/dev error).
- Runner: at startup, before any service, in a single `BEGIN IMMEDIATE` transaction per migration; `PRAGMA user_version` mirrors latest version as a cheap check. SQLite DDL is transactional, so failure rolls back that migration.
- Before applying any pending migration: copy DB (`VACUUM INTO` or file copy after WAL checkpoint) to `backups/devbrowser-v<old>-<ts>.db`, keep last 3. If migration fails: restore not automatic, but app shows error with backup path; app does not run on a half-migrated schema.
- Downgrade: unsupported. If DB `user_version` is newer than the app knows, refuse to start with a message (prevents data loss from old binaries).
- Table rebuilds (SQLite limited ALTER): create new, copy, drop, rename, with `PRAGMA foreign_keys=OFF` handled around the transaction and `foreign_key_check` after.
- Seed data (default workspaces, search engines, filter lists, shield global row) inserted in migration 0001 or idempotent seeders recorded in migrations; never "insert if empty at each launch".
- Tests: migration from empty to latest; each migration applied on a snapshot fixture; checksum tamper test; newer-version refusal.

## 5. Repository pattern

```ts
// database/repositories/BookmarkRepository.ts (sketch)
export interface BookmarkRepository {
  insert(b: NewBookmark): Bookmark;
  update(id: Id, patch: BookmarkPatch): Bookmark;
  delete(id: Id): void;
  findById(id: Id): Bookmark | undefined;
  list(q: BookmarkQuery): Page<Bookmark>;
}
```
- One repository per aggregate, owned by one module; services depend on the interface, so tests inject an in-memory SQLite or fake.
- Only prepared statements with bound parameters; no string-built SQL (dynamic `ORDER BY`/columns via allowlist maps). Prepared statements cached per repository.
- Input validated by zod at the service boundary; repositories map rows to domain types (`snake_case` to `camelCase`) and validate enum values on read (defensive against corrupt rows).
- Transactions: `db.transaction(fn)` wrapper `UnitOfWork.run(repos => ...)` for multi-table operations (e.g., delete workspace + sessions + permissions; import bookmarks).
- Synchronous driver in main: keep each call short; heavy operations (history search over large tables, bulk import, filter-list parse) run in a `worker_threads` worker with its own connection (WAL allows concurrent readers) or in chunks. Shield hot path never queries SQLite per request (in-memory index; DB only for stats flush and settings load).
- Errors: driver errors mapped to `AppError{code:'DB'|'CONFLICT'|'NOT_FOUND'}`; SQL text never sent to renderers.

## 6. Encryption of sensitive fields

| Field | Mechanism | Key | Plaintext in DB? |
|---|---|---|---|
| `password_vault.payload` | AES-256-GCM, 12-byte random nonce per write, AAD = `id | format_version | kind` | Vault Key (VK), random 256-bit, itself wrapped (see SECURITY.md section 4) | never |
| `password_vault` header wrapped keys | AES-256-GCM wrap | KEK derived from master password KDF + safeStorage device secret; second wrap under recovery key | ciphertext only; KDF params + salt are public metadata |
| `ai_providers.api_key_enc`, `translation_settings.api_key_enc` | Electron `safeStorage.encryptString` (DPAPI-backed on Windows; Linux backend differs) | OS-managed | never |
| `vpn_profiles.username_enc`, `secret_enc` | `safeStorage.encryptString` | OS-managed | never |
| Everything else (history, bookmarks, conversations) | Not encrypted at rest in v1 | n/a | yes. Stated limitation; relies on OS account protection / disk encryption (BitLocker). |

Rules:
- `safeStorage.isEncryptionAvailable()` must be true before storing any `_enc` field; otherwise the UI says secrets cannot be stored securely and refuses (no plaintext fallback). On Linux `getSelectedStorageBackend()` **[verify]** returning `basic_text` counts as unavailable for our purposes.
- Repositories for `_enc` fields expose only `setEncrypted(blob)`/`getEncrypted()`; encryption/decryption lives in a `SecretStore` service in main so repositories never see plaintext and logs cannot capture it.
- Vault entries use the vault-key cipher, not safeStorage directly, so export/backup/recovery work independent of DPAPI.
- Process-memory hygiene: decrypted buffers are held as `Buffer` and zero-filled when possible; JS strings cannot be reliably wiped (known limitation, see SECURITY.md).

## 7. Implementation status (Phase 1B)

Implemented in `database/` (`connection.ts`, `migrate.ts`, `recovery.ts`, `migrations/0001_core.sql`, `repositories/`). Migration `0001_core` creates: `workspaces` (seeded), `browser_settings`, `search_engines` (seeded, D6), `tabs`, `bookmark_folders`, `bookmarks`, `history`, `downloads`; `schema_migrations` is created by the runner. Not yet created (later phases): `workspace_tabs`, `password_vault`, `ai_*`, `translation_*`, `vpn_profiles`. Phase 2 added `0002_privacy` (see section 8).

Deviations and clarifications relative to the sections above:
- `workspaces` exists with its five seed rows only so foreign keys are real; there is no workspace UI before Phase 3. All Phase 1 rows use `ws-personal`; `bookmarks`/`bookmark_folders` use `workspace_id NULL` (shared).
- `search_engines.search_url` uses `{searchTerms}`; seeds `duckduckgo` (default), `brave`, `google`, `bing`. The default is the single `is_default = 1` row (no copy in `browser_settings`). `suggest_url` is NULL: remote suggestions are not implemented.
- Search over bookmarks and history uses `LIKE` (wildcards escaped), not FTS5; the indexes above are created.
- `history` has no `created_at` column (the table in section 2.7 does not list one); `visited_at` is the timestamp.
- `tabs.zoom_level` stores the Chromium zoom factor (1 = 100%); the schema default 0 is read as "unset". `state = 'closed'` / `closed_at` / `nav_history_json` are unused: the recently-closed stack is in memory and `tabs` holds only the `open` snapshot, replaced atomically in one transaction (delete + insert).
- `browser_settings` keys in use (validated in `shared/schemas/settings.ts`): `ui.theme`, `startup.mode`, `session.clean_shutdown`, `newtab.speed_dial` (JSON array, max 12), `newtab.background` (JSON `{file,name}` or null), `meta.legacy_settings_imported`.
- `downloads`: progress is written at most every 2 s and on every state change; rows for downloads that were running at shutdown become `interrupted` on the next start. Incognito (non-persistent) sessions never write rows.
- Migration runner: per-migration `BEGIN IMMEDIATE`, checksum check, newer-database refusal, `user_version` mirror, `VACUUM INTO` backup in `<userData>/backups/` (keep 3) before pending migrations on an existing database, `foreign_key_check` before commit. A database that fails `quick_check` or is not a SQLite file is renamed `devbrowser.db.corrupt-<ts>` and a fresh one is created (the user is told).

## 8. Implementation status (Phase 2, migration 0002_privacy)

Creates `filter_lists`, `shield_settings`, `blocked_requests`, `permissions`. Deviations from sections 2.11, 2.12, 2.13 and 2.19:
- `filter_lists`: extra columns `category` (ad, tracker, malicious, custom), `position`, `cache_path`, `sha256`, `invalid_rule_count`, `last_error`, `last_checked_at`, `last_updated_at`; extra status values `pending` and `updating`. Source URLs must be `https://` (CHECK). Seeded rows: `easylist`, `easyprivacy`, `badware`, status `pending` until the first download. Parsed engines are cached as files in `<userData>/filter-lists/<id>/` (never in the database).
- `shield_settings`: reduced columns; one global row (`shield-global`, holds the global flag and custom rules up to 256 KB) plus one row per site override (`enabled = 0` means the site is allowlisted).
- `blocked_requests`: hourly aggregates (`bucket_ts`, `page_host`, `request_host`, `category`, `count`, unique on the first four) instead of one row per request; written in batches every 5 s or 500 rows in one transaction, pruned after 30 days, never written for incognito.
- `permissions`: unique per (origin, permission); permissions are camera, microphone, geolocation, notifications, popups, clipboard-read, clipboard-write; setting is allow or deny ("ask" means no row).
- New `browser_settings` keys: `privacy.send_gpc` (default true), `downloads.ask_where` (default false).

## 9. Implementation status (Phase 3, migration 0003_workspaces_vault)

- `workspaces`: new column `search_engine_id` (nullable, FK `search_engines`, ON DELETE SET NULL): per-workspace search engine override. The partition string is still derived (`persist:ws-<id>` when `isolated = 1`, otherwise `persist:default`).
- `workspace_tabs`: new table as in 2.3, plus `is_active` and `zoom_level`; saved for the workspace being left on every switch and kept in step with each session snapshot of the active workspace. `nav_history_json` is reserved and not written yet. Deleting a workspace either moves these rows to another workspace or deletes them (user's explicit choice).
- `password_vault`: new table. `kind` is `header` (one row, partial unique index) or `entry`. Differences from 2.9: no `format_version`, `last_used_at` or separate `title` columns; `nonce` is CHECKed to 12 bytes and `tag` to 16 bytes; the whole record is one ciphertext; the header payload is JSON with KDF parameters, salt, `protection`, wrapped keys and the failed-attempt counter. A test scans the database and WAL for sentinel secrets.
- `bookmarks.workspace_id` (existing column, now used): NULL = visible in every workspace, an id = that workspace only. Folders are always global. New bookmarks default to "this workspace"; existing rows stayed global.
- New `browser_settings` keys: `workspace.active`, `vault.autolock_minutes` (default 5), `vault.never_save` (JSON list of origins), `vault.last_backup_at`.
- Deleting a workspace runs in one transaction: scoped bookmarks and saved tabs move or are deleted, history rows are re-homed to the fallback workspace, and the default flag moves if needed.

## 10. Implementation status (Phase 4, migration 0004_ai_translate)

- `ai_providers` (`kind` openai|anthropic|gemini unique, `api_key_enc` blob, `selected_model`, `last_test_*`): holds only metadata and the encrypted key. The key is never stored as plaintext (a test scans the serialized database).
- `ai_conversations` (`id`, `workspace_id`, `title`, `provider_kind`, `model`, timestamps) and `ai_messages` (`conversation_id`, `seq`, `role`, `content`, `status`, `error_code`, `used_page_context`, `context_bytes`, `model`): not written for private windows. Page text that was sent is not stored.
- `ai_consents` (`origin`, `provider`, unique pair): "Always for this site". Shared by AI and translation; the provider key for translation is the translation provider id (AI translation uses the AI provider kind).
- `translation_providers` (`kind` google|libretranslate, `api_key_enc`, `endpoint_url`): replaces the sketched `translation_settings`.
- `translation_history`: `kind` page|selection, source/target language, provider, `source_hash`, `source_chars`, optional excerpts (only when `translate.store_excerpts` is on), page URL without query. Not written for private windows.
- New `browser_settings` keys: `ai.provider`, `ai.models` (selected model per provider), `translate.provider`, `translate.target` (default `en`), `translate.auto_detect` (true), `translate.never_languages`, `translate.never_sites`, `translate.store_excerpts` (false). They replace the sketched `translation_settings` table (2.17).

## 11. Implementation status (Phase 5, migration 0005_vpn)

- `vpn_profiles`: as 2.18 with these differences: `provider_kind` is CHECKed to `windows_ras` only (extend by migration for other kinds); new `source` column (`vpngate` or `custom`); `protocol` is NOT NULL (`l2tp`, `sstp`, `ikev2`); `system_entry_name` is NOT NULL and UNIQUE (the Windows profile `DevBrowser - <12 hex>` created by us, the only kind DevBrowser ever removes); `name` is the user-visible label (UNIQUE). `username_enc` and `secret_enc` are OS-key-store ciphertext; `secret_enc` seals JSON `{p: password, k?: pre-shared key}`. `config_json` holds non-secret options (`auth` method, `country`). A test scans the serialized database for sentinel passwords and keys.
- New `browser_settings` keys: `vpn.verify_ip` (true), `vpn.ip_echo_url` (`https://api.ipify.org?format=json`), `vpn.auto_reconnect` (true), `vpn.system_confirmed` (false until the first Windows profile was confirmed and created).
- The VPN Gate server list is not stored (in-memory cache for 10 minutes).

