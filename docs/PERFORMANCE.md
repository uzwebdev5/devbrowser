# Performance

Measured with `xvfb-run -a npm run perf` (`scripts/perf-bench.mjs`) on the Linux container, 2026-12-18, software rendering, no GPU. Numbers are RELATIVE evidence only; Windows hardware will differ. Not measured on Windows.

## Startup

Cold start (process launch to the tab strip rendered in the chrome UI): 595 ms median (runs 587, 595, 602), development build under Playwright. A packaged build was not benchmarked. No "before" number exists: no startup change was made in Phase 6 (heavy modules such as the updater are lazily imported, and only when packaged).

## Memory (sum of working sets of all Electron processes)

| State | Processes | MB |
|---|---|---|
| 1 tab | 5 | 662 |
| 10 tabs loaded (the "before" case: discard off) | 14 | 1510 |
| 10 tabs after discarding 9 background tabs (the "after" case) | 6 | 776 |

An unloaded `WebContentsView` costs no renderer process, so discard destroys the live view and puts an empty one in its place. Defaults: discard on, after 30 minutes inactive (1 to 1440), sweep every 60 s. Never discarded: the active tab, pinned tabs, tabs with unsaved form input (probe in the page; "unknown" means keep), audible or loading tabs. Settings: `tabs.discard_enabled`, `tabs.discard_minutes` (Settings, Performance). Cost: the back/forward list is kept, but scroll position and page JavaScript state are lost; the tab reloads when activated.

## History autocomplete

Hot query: `aggregates()` in `database/repositories/history-repository.ts` (substring `LIKE` on url or title, grouped by URL). Query plan on 100,000 synthetic visits: `SCAN h USING INDEX idx_history_url` plus a correlated subquery that SEARCHes `idx_history_url`. Time per query: about 43 ms (prefix pattern 43, contains 47, no match 42). A `%text%` pattern cannot use any B-tree index, so no new index helps; the existing indexes already serve the subquery. Decision: no schema change. At roughly 100k visits it is acceptable; a much larger history would need an FTS5 table (not done).

## Filter lists

Parsing and matcher construction stay on the main thread (approved decision 27). Moving it to a `worker_thread` was NOT done: the engine object cannot be shared across threads, so every request would need an async hop or a second copy, which is not low-risk. Measured stall during a list update: not measured. Listed as open.

## Not done

Bundle-size analysis, packaged-build startup, Windows numbers, real EasyList matcher benchmark (list hosts are blocked in the container).
