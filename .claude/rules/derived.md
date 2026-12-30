---
paths:
  - "apps/server/src/memory/derived-stores.ts"
  - "apps/server/src/memory/store/**"
  - "apps/server/src/memory/index/**"
  - "apps/server/src/memory/search/**"
  - "apps/server/src/host/backups/**"
  - "apps/server/src/host/commands/rebuild-derived.ts"
  - "apps/server/src/host/night/**"
  - "scripts/gates/derived-stores.test.ts"
---
# State (`LIFE_STATE_DIR`)

The app uses its machine’s `state/` folder. A checkout defaults to `derived/`. Never hand-edit either. Only the rebuildable stores below can be discarded.
Logs are in `LIFE_STATE_DIR/log/YYYY-MM-DD.jsonl`; their `email.sent` lines are what keeps an alert from going out twice (`sendReport`), so deleting the last 8 days' logs re-sends alerts still due.

**State, not rebuildable: keep it.** `settings.json` (the engine, `bun life settings set engine`), `memory/nightly.json`, `memory/backup.json` (the schedule's tries), `memory/backfill.json` (the backfill range and how far it read), `memory/learned-skills-state.json` (the nightly learned-skills feedback cursor), `memory/matter-deliveries.json` (delivery marks: when Life showed him each open matter, and what; one writer, `recordMatterDelivered`, under its `.lock`; when missing, open matters baseline as delivered at `now` so a wipe never pushes en masse), `watch/cursor.json` (where the watcher is in the voice server's feed), `watch/unsent-appointment-pushes.json` (appointments whose push failed, retried for a day: one writer, `deliverAddedPushes`), `watch/exact-alerts.json`, `watch/matter-episodes.json`, `watch/matter-seen.json`, `watch/matter-waits.json`, `watch/meaning-hits.jsonl` and `watch/owner-step-seen.json` (what was already read, judged or sent; exported with the unsent pushes, `WATCH_READ_RECORDS`), `watch/seen-requests-for-owner.json` (the cards already pushed, never exported: its ids are signed by this install's key; and `unsentRemovals`, the removals retried for a day: one writer, `host/owner-requests/owner-request-push.ts`), `chat-marks.json` and `chat-read-through.json` (his chat marks and where Life read each chat through: one writer, `changeLocalChatState`), `portal-joins.json` (the portal joins gate: one writer, `recordPortalJoinProof`, by hand), `style-wants.jsonl` (style wants: single-line appends by any reader, rewritten only by `host/watcher/style-refresh.ts`, all under `oneAtATimeAcross`). `imessage-automation.json` (which iMessage acts the live test proved, on which build: only the test and his off write it, `core/imessage-automation.ts`). `draft-files/` (a typed card's files, one copy per hash, `host/owner-requests/draft-files.ts`: a copy no card names is swept after an hour).

Keep `vault/saves.json` as non-rebuildable state. Only encrypted explicit saves, the Vault ID and deletion IDs travel with backups and Move.

**Rebuildable and never exported (`KEPT_OUT`, `host/backups/export.ts`).** Memory's derived stores are one list,
`DERIVED_STORES` (`memory/derived-stores.ts`), each rebuilt by `bun life memory rebuild-derived [--only <name>]`
(`docs/operations.md`); `scripts/gates/derived-stores.test.ts` fails on a store under `memory/` listed in neither it
nor the state above, and on one this file does not name:

- `chat-filter-readings.json`: what a model made of each chat against his chat filters (`host/messaging/chat-filters.ts`); gone, every chat is listed and read again.
- `first-message.json`: what Life would say first today, or its silence, with the digests of what the call was shown (`host/life-thread/first-message.ts`); gone, the next pass asks again.
- `memory/index.sqlite` (and its `-wal`/`-shm`): the unified cursor-maintained memory & search index, a projection
  (`memory/store/projection.ts`, `memory/index/memory-store.ts`, `memory/search/index-writer.ts`) holding raw mirrors,
  `unit_quotes`, `ledger_lines`, `owner_request_lines`/`owner_request_cards`/`owner_request_refs` and projected search tables;
  rebuilt by the `index` step, compared equal to the night-by-night build by the gate.
- `memory/passages.sqlite`: search passages, rebuilt by the `passages` step from his sources; when `SEARCH_TEXT_VERSION` moves, the next
  write makes its search column again from its own rows.
- `memory/vectors.sqlite`: search by meaning's vectors; the watcher's embed timer embeds every searched text again.
- `memory/exchange-counts.json` and `memory/mentions/`: per-month counts and mentions, rebuilt by their steps from
  a cold cursor (`forgetPeriodConsumer`).
- `memory/recorded-days.json`: the days the pendant recorded on, asked again of the voice server (`recorded-days`).
- `memory/period-cursors.sqlite` (and its `-wal`/`-shm`): the changed-periods cursors (`memory/units/changed-periods.ts`)
  and what each consumer keeps beside its cursor (closeness's day cells, the style samples, the persona inputs):
  delete it and every consumer reads cold once, outputs gated by their stored inputs (zero model calls,
  `night-cold-cursor-zero-calls`).
- `memory/matter-index.sqlite` (and its `-wal`/`-shm`), the matter index (`memory/matters/matter-index.ts`): delete it
  and the next read folds the matter log again in one transaction.
- `chat-search.sqlite`, the chat search index (`memory/search/chat-search-index.ts`): delete it and the next passes
  rebuild it in slices from each messaging source's own cursor.
- `screen-words-search.sqlite`, the screen words FTS5 search index (`memory/search/screen-words-index.ts`): delete it
  and the next screen-words search rebuilds it incrementally from `archive/screen.sqlite`.
- `memory/skill-selections.json`: observer-selected learned skill ids per matter (`memory/observer/matter-observer.ts`,
  `memory/reads/skill-guidance.ts`); deleted, the next observation passes select in-scope skills again.

`memory/appointments.json` is his data (`memory/`, rewritten whole by `appointments()`), not derived. `memory/home-arrival.json`
(the agent service's last arrival home) and `memory/runs/` (each model run's calls) are state, kept.

Host's own rebuildable state, also never exported: `chat-files/`, a chat file's thumbnails, playable and Lottie forms
(`host/http/chat-files-routes.ts`), least recently served evicted past 2 GB, made again on the next ask;
`chat-changes.sqlite` and `chat-changes.stamp` (`chat-sync`'s facts for the held `chat.changed` poll): delete them and
its next pass starts fresh, his app rereading once.
`message-translations.sqlite` and `message-translations.stamp` (received messages in his language, `host/messaging/message-translations.ts`):
delete them and a chat's messages are translated again when he opens it, at a model call each time.
`chat-leases.json` (the chats his phone has open now, 60 s leases, `host/messaging/chat-leases.ts`): deleted, his
phone's next read takes them again.
`visuals/` (`visuals/asks/<id>.json`, `visuals/matters/<id>.json`, `visuals/people/<id>.json` and `visuals/portraits/<id>.json`, host-local request & matter visuals, the tops of people's pages and their portraits, `core/paths.ts`): deleted, `watch` regenerates them: a request as it is written and at startup, a matter's (the matter briefing, `writeMatterBriefingsNow`) at startup, every 5 minutes and as a request changes; a person's (the person now, `writePersonNowPages`, and the portrait, `writePersonPortraits`, on Claude alone) at startup and every 5 minutes.

A derived store reset preserves Life-local columns and gates new judgments until caught up; display reads keep stored output available, never create/reset an off source, and never fail a night on refolding.

`voice-truth-stamp.json` is rebuildable: `syncVoiceUnits` records the truth stamp only after a successful full sync; missing, the watcher resyncs all voice names once. Search reindexing never consumes it.
