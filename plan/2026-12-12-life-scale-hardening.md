# Life scale hardening [DONE]

Created: 2026-12-12
Updated: 2026-12-12
Branch: t3/life-scale-voice
Thread: mcp:launch:b40c3b6b9c2c1dff3885f158af14c0bfc77b0d46c642266dcc3dba7ef7709970
Worktree: t3-life-scale-hardening-344826a05f32d869
PRs: #3093, #3095, #3096, #3097

## Objective

Bound archive reads and imports without losing records, changing decisions or truncating a queue. Verify growth, retry safety and client compatibility with synthetic data.

## Current state

Implementation and focused verification complete. The final landing checks and merge are recorded on #3097.

## Decisions

- D01 · 2026-12-12 · Agent. Share the existing 60-row sizing rule across both callers. Preserve the book's tie breaking after indexed lookup.
- D02 · 2026-12-12 · Agent. Stream assistant records and stage Instagram rows on disk so validation precedes archive writes.
- D03 · 2026-12-12 · Owner. Restore old import results in a fourth, corrective PR and check the path to the phone. The original plan allowed three PRs.
- D04 · 2026-12-12 · Agent. Scope reads by recording only where the caller knows every recording it needs. Keep whole groups and global order. First-page truncation could hide eligible voices.
- D05 · 2026-12-12 · Agent, review F1. Stream every changed conversation through a single SQLite cursor within the worker snapshot. The initial fallback after 128 changes reread all 259 conversations for an edit to 129. The regression now checks the exact 129.

## Open questions

None for the scale work.

## Milestones

- [x] D01. Matters (PR #3093, 940d743be). Blocked by: none. matter-arrival.ts:545, matter-thread.ts:289, matter-index-reads and related tests. Arrival and matter-catch.ts:100 share the first 60 active rows in log order via indexed merge before chunking. Compare cuts with old rule. Use primary key and matter_matches for step, unit, predecessor and linked to-do refs, then shared matterBookOf and matterFinderOf tie breaking. Test shared step and step lookup. Hydrate related records only, retaining merged IDs, deletions, citations, payments and pagination. Test growth, due rechecks, marks and recent closures.
- [x] D02. Capture (PR #3095, 23d03ea7d). Blocked by: none. assistants-exports.ts:47-124 and retained copies, instagram-export.ts:170 and instagram-export-copy.ts:320, imports and export tests. Use a JSON array record scanner for isExport, plan and keep, with exact joined JSON.stringify bytes. Stream validated JSON array records and byte hashing into atomic copy path, preserve single bytes and canonical multipart order. Retain only necessary projected conversation data for latest-version judging. Preflight Instagram owner and matching before writes, iterate chats and bounded row batches with files alongside messages and crash replay tests, preserve cross-chat matching, clone deduplication, counts and safe retries. Test malformed tails, duplicate imports, growth and failure.
- [x] D03. Capture compatibility correction in #3096 (7c086f07b) after #3095. Owner requested restoring behavior and checking the whole path to the mobile UI. Scope only the three reproduced differences, no product changes. Inventory: rg readAssistantRecords, exportRecords, firstFormat, chatFolders. assistants-records.ts:12,105; assistants-exports.ts:50,68; instagram-export.ts:180. Match the former flatMap of numbered JSON parts by framing one root object as a one-record array only for numbered files. Reuse the scanner for discovery and reading. Keep object-shaped conversations.json rejected. Preserve original single-file bytes and rehash joined bytes. Match Buffer.toString UTF-8 replacement across blocks with streaming StringDecoder, preserving BOM as data. Instagram: keep first folder contents as before, position by last occurrence (old reverse-Map-reverse), validate every part including ignored duplicates with no writes before validation. Pin old results with synthetic multi-part, invalid-byte boundary, duplicate-box and retry cases. Existing no-overwrite and hash protections remain. Match synthetic inputs against 23d03ea7d^ for output, SHA-256, kept bytes and chat/row order. Test already-kept malformed bytes, paused status and fetch. Reject oversized duplicate parts before writes. No new state. Expected +150/-15. Regression case: capture-export-compatibility.
- [x] D03. Verify host to mobile UI with deterministic synthetic import to host read, real API/Swift decoding, and iPhone UI flows where available. Pass when assistant fetch reads the full imported conversation, Instagram archived chat reads agree, host wire tests, Swift ChatWireTests and LifeLinkRead decode fixtures and iPhone MS2 MS3 P1 U1 V1 flows pass. Assistant exports have a fetch read, no dedicated phone import screen. No live data, live prompt calls or external actions. Result: partial, 52 host and 30 Swift passed, 7 of 9 iPhone flows. Photo swipe and person link fail in isolation with unchanged recorded scenarios and unchanged phone code since d51709933, no server involved.
- [x] D04, D05. Voice (#3097, df1971822, F1 stream all touched ids on overflow, regression confirmed 259 reads for 129 changed). Blocked by: none. naming-queue.ts:503, naming-rows.ts:6, voice-map worker/cache, routes/speakers.ts:467, contract and consuming clients, naming-cache and queue-bounds tests. Reuse change log for incremental updates, bounded cold pages retaining global grouping and ordering. Replace full live enumeration on small touched sets. Filter complete groups by recent job IDs for arrival to bound response size, no first-page truncation, keep old clients compatible, test ties, invalidation, fairness, open fragments and query plans. Synthetic warm change: 129/1,025 conversations caused 2/9 full enumeration pages. One recent job at 20/160 cards took 1,194 bytes versus 23,861/190,881 bytes. Filter the fresh naming-basis read too, retaining all jobs the talks use. Unfiltered decisions and map require global order. Open fragments already keyset-page through 128 rows into decided blocks (queue-bounds.test.ts covers 259 ties).

## Outcome

Each single-edit growth fixture now reads zero full enumeration pages. Cold reads remain paged, and global views still require the whole queue. All three import edge cases matched the previous importer on synthetic files.
Phone verification remains partial. Investigate the photo swipe and person link separately with the MS3 and P1 recorded scenarios. No app behavior was changed to make those tests pass.

## Debt plan

Size: big
Risk: strict (import integrity and matter writers)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Life scale hardening (mcp:launch:b40c3b6b9c2c1dff3885f158af14c0bfc77b0d46c642266dcc3dba7ef7709970)
Inventory: rg readOpenMatters, readMatterBookAndRecords, readAssistantExport, readExportChats, liveNamingConversations, queue.items. Locations above.
Shape: existing indexes, export readers and naming worker remain authoritative. Current eager materialization at callers is the weak point.
State: temporary import staging owned and cleaned by importer, derived naming cache owned by worker. No new durable state.
Deletes: whole book reads, whole raw exports, flattened archive rows and repeated naming rescans.
Behavior: bounds are internal work units, never totals. Preserve all eligible records and retry semantics. Check deterministic synthetic scale fixtures and scoped gates before landing.
Net lines: expected +950 / -450 across the three original PRs including regression coverage.
Regression case: matters-bounded-passes, capture-bounded-ingest, capture-export-compatibility, voice-queue-progress
