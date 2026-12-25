# Screen Words: Fast 10-Year Recall, Incognito Filter, and Background OCR [DONE]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/screen-memory-research
Thread: 0a61d5f6-156f-4142-ae26-62c63e6f977d

## Objective

Upgrade Life's existing cross-platform `screen.remembersWords` pipeline (macOS + Windows) with high-leverage SOTA techniques while preserving all security, gate, and anti-bloat invariants:
1. **10-year fast multilingual search:** Replace the linear full-table scan in `screen-words-read.ts` with a rebuildable derived SQLite FTS5 index (`LIFE_STATE_DIR/screen-words-search.sqlite` in `memory/search/screen-words-index.ts`), using `unicode61 remove_diacritics 2` + selective `trigram` (only for rows containing Thai/CJK scripts, preventing 10-year Latin/code trigram bloat), BM25 column weighting (`title` > `words`), `pragma secure_delete = on`, deletion/cut scrubbing + `'optimize'`, and shrunk/replaced archive detection.
2. **Session-grouped recall:** Collapse contiguous matching rows from the same `(app, title)` within 10 minutes into one timeline stint (`14:20–14:28, App, window "Title"` + best snippet). Single-row stints emit `screen-words:<id>`; multi-row stints emit the app-scoped span ref `screen-words:<first.at>/<last.at+1ms>/<app>` so deleting returned refs deletes every matched row without over-deleting other apps.
3. **Browser-scoped localized incognito filter:** Skip private/incognito browser windows in shared `screen-words.ts` using known browser bundle IDs / executables / names + localized Chromium/Firefox/Safari title markers (avoiding bare `"private"` false positives like `"Private API docs"`). Known limitation: macOS Safari drops `"Private Browsing"` from `kCGWindowName` after navigating off its start page.
4. **Background OCR thread priority (macOS + Windows):** Move `WordsReader.words(in:)` off `@MainActor` onto `Task.detached(priority: .background)` on macOS, and call `SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL)` in `apps/windows-screen/src/words.rs` on Windows. *(Dirty-region OCR cropping intentionally dropped after plan review: cropping would strip unchanged secret labels/PEM headers needed by `withoutSecrets()` and break line-level deduplication.)*

## Affected Callers & Constraints

- **Invariants & gates (`scripts/gates/screen-words.test.ts`, `scripts/gates/memory-read-purity.test.ts`, `scripts/gates/derived-stores.test.ts`, `.claude/rules/sources.md`):**
  - `archive/screen.sqlite` is untouched (no DDL change, no migration).
  - `SCREEN_WORDS_SEARCH = join(LIFE_STATE_DIR, "screen-words-search.sqlite")` lives in `memory/search/screen-words-index.ts` (outside `READER_FILE`), registered in `DERIVED_STORES` (`memory/derived-stores.ts`), `.claude/rules/derived.md`, and `docs/data-architecture.md`.
  - `screen-words-read.ts` stays read-pure (no `openWritable`, `mkdirSync`, or mutating SQL) and passes row-reading callbacks into `screen-words-index.ts` (named `searchScreenWordsIndex`), keeping `scripts/gates/screen-words.test.ts` untouched.
  - `sources/screen/screen-words.ts` adds `afterId?: number` (`where id > ? order by id asc`) to `readScreenWordRows` for incremental indexing.
  - Deletions, span-deletions, and cuts are synced into `screen-words-search.sqlite` on digest change (`secure_delete = on` + `'optimize'`) AND re-verified against `deletionsNow()` + `blankCuts()` at read time.
  - Shrunk/replaced archive detection (`archiveMaxId < indexedMaxId` or first-row `(id, at)` mismatch) triggers clean rebuild.
- **Explicitly out of scope (Ponytail ultra):**
  - No dirty-region OCR cropping, no AX tree walker, no AppleScript URL extractor, no video recording, no phone Global Search UI (separate UI PR).

## Milestones

- [x] Plan review · M01
- [x] Derived FTS5 index + session-grouped search (`screen-words-index.ts`, `screen-words-read.ts`, `derived-stores.ts`, docs) · M02
- [x] Browser-scoped localized incognito title filter (`screen-words.ts`) · M03
- [x] Background OCR thread priority (macOS `WordsReader.swift` & Windows `words.rs`) · M04
- [x] Tests, repo gates, independent PR review, and land on main · M05

## Verification Plan

- Unit tests for FTS5 incremental indexing, shrunk-archive rebuild, BM25 title weighting, Thai/CJK selective trigram queries (including 1–2 char fallback), deletion/span-deletion/cut scrubbing (`secure_delete` + no leaked cut terms), and 10-minute session grouping (single-row `screen-words:<id>` vs multi-row `screen-words:<from>/<to>/<app>` deletion completeness).
- Unit tests for browser-scoped incognito title filter covering every input class (English/French/German/Spanish/Portuguese/Italian/CJK browser private titles blocked; normal browser titles like `"Private API docs - Google Chrome"` and non-browser titles containing `"Incognito"` allowed).
- Repo gates: `scripts/gates/screen-words.test.ts`, `scripts/gates/memory-read-purity.test.ts`, `scripts/gates/derived-stores.test.ts`, plus `screen-words.test.ts` and `screen-words-read.test.ts`.
- Independent PR review via `model-router` (`--task review`) before landing on `main`.
