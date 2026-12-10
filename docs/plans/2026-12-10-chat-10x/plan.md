# Messaging tab 10x: build plan

The goal is to make every Messaging request at least 10x faster, measured on his live data. All benches below are read-only. Every bench that writes runs on a copied state under `/Users/ericedouard/.t3/worktrees/life/messaging-run/perf/<area>/state`.

The main bench runs from `cd /Users/ericedouard/.t3/worktrees/life/chat-10x`:

```
WT=$PWD LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state" bun /Users/ericedouard/.t3/worktrees/life/messaging-run/perf/bench-all.ts
```

Each area also has its own bench. They take the same env, plus `LIFE_CODE_DIR=$PWD` for the list cases:

| Bench | Path under `/Users/ericedouard/.t3/worktrees/life/messaging-run/perf/` |
|---|---|
| List cases | `list/cases.ts` |
| One moved chat's refold | `list/moved.ts` |
| Answer hash against the baseline | `list/same.ts` |
| Chat page | `page/bench-page.ts` |
| Search | `search/bench.ts` |
| Read-through write and poll | `acts/cmp-read.ts`, `acts/cmp-poll.ts` (copied state only) |

Targets are 10x the baseline medians:

| Request | Baseline (median) | Target |
|---|---|---|
| `read_chat_list`, warm | 42 ms | 4 ms or less |
| `read_chat_list` with `ifNot` | 7 ms | 0.7 ms or less |
| `read_chat_page` | 13 to 15 ms | 1.4 ms or less |
| `search_chat_messages` | 160 ms (repeat) / 280 ms (first) | 16 ms / 28 ms or less |
| Read-on-open write | 28 ms | 3 ms or less |
| `chat.changed` re-poll | 14 ms | 1.4 ms or less |
| Refold after a message lands, iMessage | 200 ms | 20 ms or less |
| Refold after a message lands, WhatsApp | 18 ms | 2 ms or less |
| Refold after a message lands, bridged | 15 ms | 1.5 ms or less |

Every server piece reruns `list/same.ts`: its answer hash must match the baseline for `{}`, merged, archived and `limit 100`.

## Shape (one owner per cache)

There are three layers of cache, and each has exactly one owner:

1. **Store connections**: `withReadOnlyDb` in `sources/shared/chat-reads.ts` is the one door. It becomes kept-open and is invalidated by inode and by `schema_version`.
2. **File-derived values**: `keptReader` in `core/files.ts`, invalidated by stat. Values that read several files use a new `keptOver(paths, read)` beside it, keyed on `readChangeStamp`.
3. **The fold and the answers**: `chatFoldReader` owns the fold, gated on store `data_version` and file stamps. `chatListReader` owns the kept answer per version. Rows are kept per `ChatEntry` in a WeakMap: a moved chat gets a new entry, so its row is recomputed then.

Nothing else caches. Page results and search results are not kept: once these pieces land they are already under the target, so adding a cache for them is skipped (YAGNI).

## Pieces (one commit each, tree green, server before phone)

### S1. Keep every source store open (`withReadOnlyDb` becomes kept)

- **Files**:
  - `apps/server/src/sources/shared/chat-reads.ts:21` (`withReadOnlyDb`, `withMissingTablesEmpty` :44)
  - `apps/server/src/core/sqlite.ts:39` (`readOnlyKept`)
- **How**:
  - `withReadOnlyDb` reads through `readOnlyKept(file)`, still in one `BEGIN … COMMIT` per call, so no read transaction stays open between calls and the WAL is never pinned.
  - `readOnlyKept` also reopens when `pragma schema_version` moves. A temp table made by `withMissingTablesEmpty` would hide a real table created later; the reopen guards against that.
  - `withMissingTablesEmpty` runs once per kept connection (a WeakSet keyed on `Database` plus the schema string).
  - Statements are cached through bun's `db.query`.
  - Callers are unchanged: `imessage-chats.ts` (8 calls), `whatsapp-chats.ts` (2), `bridged-chats.ts` (1), `chat-changes.ts` (2) and `style-refresh.ts` (1).
- **Proof**:
  - `page/bench-page.ts`, bridged page: 1.1 to 0.5 ms or less.
  - `list/cases.ts` `ifNot`: 7 to 4 ms or less. This is partial; S3 finishes it.
- **Risk**: a long-lived connection over a store the copier writes. Covered by the per-call transaction and the inode check.
- **Guard (invalidation tests, in `core/sqlite.test.ts`)**:
  - A table created after the kept open is read through: the missing-tables temp table must not shadow it.
  - A file replaced at the same path is reopened.
  - A WAL checkpoint (TRUNCATE) succeeds between two kept reads, which proves no read transaction was left open.

### S2. Kept file reads: settings, truth, bridge config, files index, LID map, contacts

- **Files**:
  - `core/settings.ts:448` (`readSettings` / `readMessagingSignals`)
  - `memory/read-truth.ts` (`readOwnerEntry`) and `languages.ts:34` (`readOwnerLanguages`)
  - `sources/matrix/matrix-homeserver.ts:30,43` (`configOf`, `readOwnerAccount`)
  - `memory/message-files.ts:111` (`readFiles`)
  - `sources/whatsapp/whatsapp.ts:90,111,150` (`readWhatsappLidPhones`)
  - `sources/contacts/contacts.ts:353` (`readContacts`)
  - `core/files.ts` (new `keptOver`)
- **How**:
  - Single-file reads go through `keptReader`.
  - The LID map and contacts read several stores, so they go through `keptOver([db, db-wal, …])`.
  - The `whatsapp.ts:90/111` SQLite opens move onto `readOnlyKept`.
  - Values are shared and never mutated: every caller that spreads or edits a result is checked by `rg`.
- **Proof**:
  - `list/moved.ts` bridged refold: 15 to 5 ms or less.
  - Profile (`prof.py`): `readWhatsappLidPhones`, `readOwnerLanguages` and `configOf` disappear from warm reads.
- **Risk**: low. A change to a `-wal` file must count, so both files are in the stamp.
- **Guard (invalidation tests)**:
  - `keptOver` returns a new value after a write to the `-wal` path alone.
  - `readMessagingSignals` sees a `settings.json` rewrite.
  - `configOf` sees a `config.yaml` edit.

### S3. The fold gate: drain only the stores that moved, with a complete stamp (strict-adjacent)

- **Files**:
  - `host/chat-fold.ts:168` (`drainChanged`), :329 (`movedSince`), :438 (`chatFoldReader`), :524 (stamp)
  - `sources/shared/contract.ts` (`MessagingReads.changeStores: string[]`)
  - `memory/people-stamp.ts`
- **How**:
  - Before `drainChanged`, read each source's `changeStores` `data_version` (plus inode) on the kept connections. A source whose version and cursor are unchanged skips `changed` entirely.
  - **Pre-existing bug fix**: the fold's `stamp` gains a deletions stamp and the chat-pictures index stamp. Today a deletion alone answers `unchanged` to `ifNot`.
  - A source toggle (`fold.sources !== names`) no longer folds cold. It folds only the added source with `foldWhole` and drops the removed source's entries.
  - `peopleStampOf` gets cheap through S2's LID keep.
- **Proof**:
  - `list/cases.ts` `ifNot`: 7 to 0.7 ms or less.
  - `bench-page.ts` fold floor: 5.4 to 0.5 ms or less.
  - Toggle a source on a copied state: the 1.2 to 1.9 s cold fold becomes the added source's fold only.
- **Risk**: medium. A missed input gives a stale list until the next write.
- **Guard (`host/chat-list.test.ts`)**:
  - Regression case `fold-stamp-deletions`: a deletion alone changes the version.
  - `fold-stamp-pictures`: a new chat picture changes the version.
  - A source's store committed by another connection is drained.
  - A store not written is not drained (spy on `changed`).
  - Toggle on, then off, equals a cold fold (deep-equal entries).

### S4. Network reach without calling `takes` per chat on every read

- **Files**:
  - `host/chat-list.ts:447` (reach use) and :418 (`receiptsOf`)
  - `host/network-reach.ts:28`
  - `sources/matrix/matrix-send.ts:494` (`takes`)
  - `sources/messages-app.ts:482`
- **How**:
  - Stop at the first chat that takes both signals.
  - Keep `takes` per `ChatEntry` in a WeakMap; a moved chat gets a new entry and is recomputed.
  - Matrix `takes` uses `at.synapse ?? SYNAPSE` instead of `where()`, which re-reads the secrets file.
  - The iMessage automation-file stat moves to a once-per-read check.
- **Proof**: `list/cases.ts` recompute: 36 to 22 ms or less. The profile shows `networkReachOf` under 1 ms.
- **Risk**: low. It accepts the staleness chat-list.ts already accepts at :496.
- **Guard**: a moved chat's `takes` is re-asked (spy). An unmoved chat's is asked once per process.

### S5. Rows kept per chat entry, and people resolve kept per people read

- **Files**: `host/chat-list.ts:240-307` (`chatRowsOf`, `chatRowOf`, `chatRowNameOf`, `chatPictureOf`, `shownLastOf` :61), `host/chat-fold.ts` (where `fold.people` is set)
- **How**:
  - `WeakMap<ChatEntry, {key, row}>`. The key is `[fold.deletions, fold.people, cards.get(ref), marks[ref] JSON, pictures[ref], unread, unreadFrom]`, compared by identity. It includes unread because `recountUnread` mutates entries in place.
  - `fold.people` is wrapped so `resolve` and `partyOf` are kept until the next people read.
  - Merged rows reuse the member rows.
- **Proof**: `list/cases.ts` recompute plain: 36 to 2 ms. Merged: 38 to 4 ms. `same.ts` hashes match.
- **Risk**: low. Every input a row reads must be in its key.
- **Guard**: one test per key input: a card, a mark, a picture, an unread recount, a deletion and a people change each produce a new row for that chat only.

### S6. Kept answer per version, and warm the answer at start (strict: `host/http`)

- **Files**: `host/chat-list.ts:480` (`chatListReader`), `host/http/tools/messaging-tools.ts:461` (`warmChatFold`)
- **How**:
  - `chatListReader` keeps the last `{version, answer}` and returns it when the version matches.
  - `warmChatFold` runs the list read for `{}`, which also pays `sw_vers` (`automationBuildNow`), `takes`, people and the first answer off the request path.
- **Proof**:
  - `list/cases.ts` warm unchanged: 38 to 0.7 ms or less (prototype: 0.60).
  - The first `read_chat_list` after a gateway restart is 4 ms or less in the live `mcp.call` log.
- **Risk**: correct only if S3's stamp is complete, which is why it lands after S3.
- **Guard**: the S3 invalidation tests, re-run through `chatListReader` on full reads, not only `ifNot`. Also: a kept answer is not returned for a different request shape (filter or limit).

### S7. iMessage queries ordered by index

- **Files**: `sources/imessage/imessage-chats.ts:57` (`OF_CHAT`), :323-345 (`readSide`), :359 (`readPage`), :420 (incoming), :480 (`newestOf`), :511 (unread count)
- **How**:
  - Resolve the chat ROWIDs for the identifier.
  - Per ROWID, query `from chat_message_join j … where j.chat_id = ? <window on j.message_date> order by j.message_date desc, m.guid desc limit ?`.
  - Merge the per-ROWID results in JS by `(date, guid)`.
  - The files subquery runs only on returned rows.
  - The unread count is bounded from the newest `is_from_me = 1` row.
- **Proof**:
  - `list/moved.ts` iMessage refold: 200 to 20 ms or less.
  - `bench-page.ts`, 67k-message chat: 121 to 1 ms or less.
- **Risk**: medium (keyset paging).
- **Guard (`imessage-chats.test.ts`)**:
  - Paging across a same-nanosecond tie.
  - One identifier with two chat rows (SMS plus iMessage), interleaved.
  - Unread equals the old full count on a fixture with read and unread rows on both sides of his last reply.

### S8. WhatsApp queries: one key per query, bounded page CTEs, no active scan for a named refold

- **Files**:
  - `sources/whatsapp/whatsapp-chats.ts:286-330`
  - `sources/whatsapp/whatsapp-window.ts:25` (`windowSqlOf`), :81, :100
  - `sources/shared/chat-reads.ts:89` (`readChatsActive`)
  - `host/chat-fold.ts:402` (`refoldMoved`, the call site only)
- **How**:
  - `chat = ?` per key, merged in JS, instead of `chat in (json_each)` with ORDER BY.
  - The `gone` CTE is bounded by the touched range.
  - `touched cross join phone_calls`.
  - `refoldMoved` passes `{named: refs}`; `readChatsActive` skips the scan.
- **Proof**:
  - `list/moved.ts` WhatsApp refold: 18 to 3 ms or less.
  - `page/wa-sql.ts`: page SQL 9 to 0.9 ms or less on the largest chat.
- **Risk**: medium (keyset across phone JID plus `@lid`).
- **Guard (`whatsapp-window.test.ts`, `whatsapp-chats.test.ts`)**:
  - A page across two keys of one chat interleaves correctly.
  - A placeholder outside the page range stays out.
  - A placeholder at the page edge is hidden.

### S9. Phone calls index by contact key

- **Files**: `sources/phone/phone.ts:178` (`readPhoneCallsWith`, `callsWith`)
- **How**:
  - `keptOver([phone.sqlite, -wal, …readContactStores()], …)` builds `Map<contactKey, calls sorted by at>`.
  - `callsWith` becomes a map lookup plus a binary-search slice.
- **Proof**: `page/parts.ts` `callsWith`: 12 to 0.05 ms or less. `bench-page.ts` WhatsApp 1:1: 28 to 2 ms or less.
- **Risk**: low.
- **Guard**: a new call row in a copied `phone.sqlite` shows on the next page. A Contacts edit that links a new phone re-keys.

### S10. Page fixed costs

- **Files**: `host/chat-page.ts` (`shownOf`), `memory/chat-deletions.ts:31`, `host/chat-leases.ts:16` (`takeChatLease`), `host/http/tools/messaging-tools.ts` (`sealedOf`, strict)
- **How**:
  - The deleted message-key Set is kept in a WeakMap on the `Deletions` object, whose identity moves through `keptReader`.
  - `takeChatLease` writes only when the lease is new or has 30 s or less left.
  - `secretIn` is read once per page.
- **Proof**: `bench-page.ts` all sources: 1.4 ms or less median (bench-all `read_chat_page` 14.7 to 1.4 ms or less).
- **Guard**:
  - Regression case `page-deletion-after-fold`: a deletion added between two pages hides the message on the second.
  - A lease renew skips the write within 30 s and writes past it.

### S11. Search answered from the index alone (owner's yes: rebuild of the derived search index, and a looser guarantee)

- **Files**:
  - `memory/chat-search-index.ts` (SCHEMA, `indexMessage`, `searchChatIndex` :394-421, `storedKeysOf` :338)
  - `host/http/tools/messaging-tools.ts:373-377` (strict)
  - `docs/SCHEMA.md`
  - `chat-search-index.test.ts`
- **How**:
  - Rows store only source, chat, id and instant; sender fields come from the exact source re-check.
  - The rowid `n` is `at_ms * 1e5 + tie`, with `prefix = '1 2 3'` on `hits`/`hits_thai`. The query orders by `t.rowid desc` with a `rowid < ?` cursor, and the last token is matched as a prefix.
  - The per-hit `page(around)` read (`readerOf`/`readMessage` :114-124) is deleted. Each hit is filtered through `chatMessagesShownOf` against the fold's deletions, so his deletions stay exact.
  - The connection goes through `readOnlyKept`.
  - The handler stops calling `chatRowsOf`: names come from fold entries, kept on `fold.entries` identity, and pictures are looked up only for shown hits.
  - Schema change is "delete the file, chat-sync rebuilds it", plus a VACUUM. It touches no memory and no archive, and costs CPU only.
- **Owner's yes needed**:
  1. A rebuild of the derived search index.
  2. The doc guarantee "edited since the last pass is never answered" loosens to "until the next index pass (seconds)" for source-side edits and unsends; his deletions stay exact.
- **Proof**: `search/bench.ts` repeat median 160 to 16 ms or less, first-pass median to 28 ms or less. `search/fts3.ts` FTS max 17 to 1 ms or less.
- **Guard**:
  - Regression case `search-hides-deleted-before-reindex`: a deletion correction not yet reindexed hides the hit.
  - A newest-first order tie at one instant pages without a gap or a repeat.
  - A prefix query `hel` finds `hello`.
  - A rebuilt index file (new inode) is reopened.

### S12. Read-through prune scoped to the advanced sources, and the decision cards memo (strict: send path `memory/decisions/agent-questions.ts`)

- **Files**: `host/chat-marks.ts:352-382` (`readThroughAfter`), `memory/decisions/agent-questions.ts:125` (`agentQuestionsNow`), `host/chat-changes.ts:128`
- **How**:
  - Prune only sources in `new Set(advances.map(a => chatOf(a.ref).source))`.
  - `agentQuestionsNow` is kept on the decisions file stamp plus the earliest pending deadline, so a lapse still moves it. The fold and the poll share it.
- **Proof** (copied state only):
  - `acts/cmp-read.ts`: 28 to 10 ms (scoped prune). S13 removes the duplicate write.
  - `acts/cmp-poll.ts`: 14 to 1 ms or less.
- **Guard**:
  - A card appended to the ledger shows on the next poll.
  - A card lapses at its deadline with no ledger write (fake clock).
  - An untouched source's stale entries survive the write, and reads still take the later of Life's and the network's read-through.

### S13. One read-on-open request (server then phone; the phone part lands in P2)

- **Files**: `host/chat-acts.ts:106-130`, phone `ChatMarking.swift:90/141/208`
- **How**: one way. The phone sends `act_in_chat read` when the network takes receipts, else `change_chat_marks readInLifeThrough`, never both. The server is unchanged; the act stays the one writer through `changeChatMarks`.
- **Proof**: read on open, Mac side: about 60 to 5 ms or less, measured as the sum of the two legs in `acts/bench-acts.ts` before and after.
- **Guard**: a Swift test that an open with receipts on issues exactly one marking request.

### S14. Chat files: stable token and phone cache in memory only (security review)

- **Files**: `core/chat-file-token.ts:48`, `host/http/chat-files-routes.ts:345` (strict), phone `MacLinkURLProtocol` / `URLCache` setup
- **How**:
  - The IV is `HMAC(key, JSON(named))[0..12]`, SIV-style, so one file has one URL.
  - Responses carry `cache-control: private, max-age=604800, immutable`.
  - The phone's `URLCache` is memory-only (`diskCapacity 0`), per SECURITY.md:272.
  - A `deleted`/`hidden` fact from `chat.changed` evicts that chat's files.
- **Proof**: second open of a chat makes no `/chat-files` requests (mac-link log count 0). A warm thumb costs 0 Mac ms.
- **Risk**: medium. A deterministic IV needs a security review: it is safe only because the plaintext fully determines it. Thumbnail prefetch is skipped; add it if a cold-thumb `sips` (67 ms) is measured on the phone's critical path.
- **Guard**: same file means same token, and a different file means a different IV. A delete fact evicts from the cache. `scripts/what-leaves.test.ts` is unchanged.

### P1. Single-flight list read, no cancel on tab switch

- **Files**: `Kit/Sources/LifeConnector/Messaging/ChatListStore.swift:126-146`, `MessagingStore.swift:251,306`, `LatestRead.swift:33`
- **How**:
  - `refresh()` joins an in-flight read with the same shape.
  - `follow()` cancels only the badge loop's sleep, not a read in flight.
- **Proof**: the live log after a launch on the Life tab then a switch to Messaging shows one full `read_chat_list`, not a pair.
- **Guard**: Swift tests for refresh during refresh (one request) and a shape change mid-flight (newest wins).

### P2. Chat open: parallel reads, no extra list read, one marking request

- **Files**: `ChatPageStore.swift:189-214`, `ChatMarking.swift:142,213-229`
- **How**:
  - `async let` the suggestions with the page.
  - Drop `await refresh()` while the held poll runs, and keep it when the poll is off.
  - Send receipts concurrently.
  - Carries S13's one-request rule.
- **Proof**: live log of one open: 4 to 5 requests instead of about 7, and suggestions start right after the page.
- **Guard**: the unread shows 0 through `chatsReadHere` until the poll's refresh. With the poll off, an explicit refresh still runs.

### P3. Prefetch the top chats' newest pages into memory

- **Files**: `MessagingStore.swift` (after page one), `ChatPageStore.swift` (`seed(page)`)
- **How**:
  - After each list read, take the top 5 to 8 rows whose `last.id` differs from the held page's newest.
  - Read each one at a time with `read_chat_page limit 20`.
  - Seeding fills `pages` only: it never sets `mineAtOpen` and never triggers a read on open.
- **Proof**: opening a top chat draws on the first frame with no spinner (agent-device screenshot timing). The page request leaves the tap path.
- **Guard**: a seeded page sends no marks and no receipts. A seeded page is replaced when `last.id` moves.

### P4. Messaging first at launch when it is the selected tab

- **Files**: `Life/Root/RootView.swift`, `Life/Connector/LifeStore.swift:194`
- **How**: await the (joined) list refresh before the thread and matter reads.
- **Proof**: the launch list read is under 50 ms Mac-side in the log (was 800 to 900 ms queued).
- **Guard**: ordering test with a stub client.

### P5. Search: local name hits, 150 ms debounce, cancel superseded queries

- **Files**: `ChatSearchStore.swift:24`, `LatestRead.swift`
- **Proof**: name hits show on the next frame, and a superseded query is never sent (stub count).
- **Guard**: typing `abc` quickly sends one request.

### P6. Credentials kept in memory in `LifeSession`

- **Files**: `LifeSession.swift:26-50`
- **How**: cache the loaded credentials; drop the cache on save, refresh, clear or a pairing change; reload on a 401.
- **Guard**: a 401 reloads from the Keychain (the extension refreshed the token).

### P7. (Owner's yes: changes SECURITY.md:272 "nothing on the phone's disk") Encrypted list cache for cold launches

- **Files**: `ChatListStore.swift`, `ReadCache.swift`, `SECURITY.md:272`
- **How**: page one is stored `NSFileProtectionComplete` and excluded from backup. Launch draws it stale, then reads `ifNot`.
- **Proof**: cold-launch first list frame under 100 ms.
- **Status**: this is the only way a cold launch meets 10x. Not built without his yes.

Skipped: the Mac-link `[...chunk]` spread (0.6 ms, waits on an iroh Buffer API); a page cache and a search result cache (not needed once the pieces above land); the thumbnail prewarm (see S14).

## Debt plan

```
## Debt plan
Track: strict (host/http/tools/messaging-tools.ts, host/http/chat-files-routes.ts, memory/decisions/agent-questions.ts send path, core/chat-file-token.ts crypto)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: rg ran on withReadOnlyDb (imessage-chats.ts x8, whatsapp-chats.ts x2, chat-changes.ts x2, bridged-chats.ts x1, style-refresh.ts x1), openReadOnly (chat-search-index.ts:394, chat-reads.ts:29, whatsapp.ts:90/111), keptReader users (memory-files.ts:227/300/310/433); hot spots chat-fold.ts:168/329/438/524, chat-list.ts:61/240-307/418/447/480, network-reach.ts:28, matrix-send.ts:494, matrix-homeserver.ts:30/43, imessage-chats.ts:57/323/420/480/511, whatsapp-chats.ts:286-330, whatsapp-window.ts:25/81/100, chat-reads.ts:21/44/89, phone.ts:178, contacts.ts:353, chat-marks.ts:352-382, agent-questions.ts:125, chat-changes.ts:128, chat-file-token.ts:48, chat-files-routes.ts:345, messaging-tools.ts:373/461
Shape: three cache layers, one owner each: store connections in withReadOnlyDb (kept, schema_version + inode); file-derived values in core/files keptReader/keptOver (stat); fold in chatFoldReader (data_version gate, complete stamp) with the list answer and rows keyed off it (WeakMap per ChatEntry). Search hits come from the index alone. Phone: one list read in flight, one marking request per open.
State: kept DB connections (process, per path); keptOver values (process, per path set); per-ChatEntry takes and rows (WeakMap, die with the entry); kept list answer (chatListReader, one); cards memo (agent-questions.ts, one); search index time rowid (derived file, rebuildable); phone: in-memory seeded pages, memory-only URLCache, cached credentials in LifeSession. Nothing new in memory/ or the archive.
Deletes: per-call open/close and per-call missing-tables check in withReadOnlyDb; readerOf/readMessage per-hit source read in chat-search-index.ts; chatRowsOf call in the search handler; json_each key lists in WhatsApp list and page SQL; the readChatsActive scan for named refolds; the cold fold on a source toggle; the duplicate read-through write on open; ChatMarking's post-read list refresh; random-IV file tokens and no-store on chat files.
Net lines: expected +600 / -350 (server +420/-260, phone +180/-90)
Regression case: fold-stamp-deletions (host/chat-list.test.ts), also fold-stamp-pictures, page-deletion-after-fold, search-hides-deleted-before-reindex, whatsapp-last-incoming-tie, page-merge-binary-order, network-reach-capability-refresh
```

Owner's yes needed:

- **S11**: rebuilding the derived search index, and the looser guarantee for source-side edits.
- **P7**: list text on the phone's disk.
- **S14**: no yes needed (memory-only cache), but it needs a security review of the deterministic IV.

Nothing new leaves the Mac, and no archive table or memory migration is involved.
## Plan review (Gemini, 10 Dec) and owner's answers: these amend the pieces above

Owner (10 Dec): P7 yes (encrypted page-one list cache on the phone, NSFileProtectionComplete, excluded from backup; update SECURITY.md:272 in the same PR). S11: he accepted "a few seconds", but the review found an exact way within the target, so search STAYS EXACT: shown hits are re-checked against their sources in one batched read per source over kept-open stores (1 to 3 ms), and the doc guarantee does not loosen. S7: the iMessage unread count stays EXACT (no reply-bounding); make it fast with an index-friendly query instead.

Blocking fixes to apply:
1. S11 rowid: `at_ms * 1000 + tie` (safe to year 2255), never `* 1e5`.
2. S11: `prefix = '1 2 3'` and last-token `*` only on `hits` (unicode61), never on `hits_thai` (trigram).
3. S11: the search head cache keys on `fold.stamp`, not `fold.entries` identity; `readerOf`/`readMessage` stay (reindexDeleted, indexChatsOnce use them), only the per-hit call in `searchChatIndex` goes (replaced by the batched exact re-check); each hit's chat still goes through `m.readChatKeyOf()`; an old-schema `chat-search.sqlite` (pragma user_version) answers empty until chat-sync rebuilds it.
4. S2: `readFiles` memoized on `(keptFileLines(), deletionsNow())` identity, never `keptReader(FILES)` alone.
5. S2 and S9: `keptOver` keys on each path's `readFileStamp` (with inode), never the collapsed `readChangeStamp`; for SQLite stores use S3's `(openSeq, data_version)` on the kept connection.
6. S3: the store gate keys on `(openSeq, data_version)` (a monotonic counter per readOnlyKept open); `MessagingReads.changeStores` optional so fakes still drain; a source toggle recomputes `fold.sentBy` and drops removed cursors.
7. S7: exact unread count; keyset paging uses the cursor's `j.message_date`, not `m.date`.
8. S12: the agentQuestionsNow memo keys on (DECISIONS stamp, matter-log stamp, withTyped) and `now` inside `[cachedAt, earliest next transition)` covering every timer (deadline, send timeout, CONTEST_WAIT).

Non-blocking, also apply: S14 IV = `HMAC(key, "chat-file-iv-v1\0" + canonical JSON)[0..12]`, phone URLCache memory-only via `cacheStoragePolicy: .allowedInMemoryOnly`, a deleted/hidden fact calls `removeAllCachedResponses()`; S1 run withMissingTablesEmpty before BEGIN (never leave a temp table on a kept connection); S2 add person-pictures.json (`readIndexFile`) to keptReader and WeakMap the lids hash in peopleStampOf; S4 never cache iMessage takes per ChatEntry (chat-independent, behind keptReader of imessage-automation.json); S5 cache `ChatRow | null` and make recountUnread replace entries instead of mutating; S8 reuse `{chats, only?: true}` (no new option name) and skip the active scan in imessage-chats.ts and bridged-chats.ts too; S9 bypass the cache when a caller passes custom contacts; S10 skip refKeyOf for msg:/file: refs and short-circuit empty deletions; S13 folds into P2 (no server commit); P6 the credential cache lives in TokenStore.

Gate amendment: sources declare `hasChatIndependentTakes` when every chat shares capabilities. Messaging refreshes those once per fold; all other takes stay per entry. This replaces the source-name branch while keeping S4 reuse and automation freshness.
