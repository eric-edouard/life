# voice

An iPhone app (and a thin Android one) that keeps everything a wearable recorder (a Limitless Pendant or an Omi)
records and turns it into searchable, listenable conversations, with a server that runs on the owner's Mac. One owner per install.

- `apps/ios`: the app, the Watch app, widgets, and `Kit/`, the Swift package with the logic.
- `apps/android`: the thin Android app: pairs, drains an Omi, sends raw pages; the server renders them by Kit's
  rules, ported in `apps/voice-server/src/thin-phone/` (kept on purpose: Android is in the pipeline).
- `apps/voice-server`: Bun, Hono, Drizzle and one SQLite file, plus an audio folder.
- `apps/voice-identity`: the optional Python speaker-embedding service.
- `packages/voice-db`: the server's database (schema, migrations, `connect`).

Folded into Life's repo on 24 Oct 2026 (Life's root `AGENTS.md`): one Bun workspace, one TypeScript config and one gate,
`bun run check` at Life's root, which selects affected steps below (the Swift ones on a Mac when a branch touches the phone
or what it reads). The Android app is outside the gate. Its TypeScript follows Life's base, which
adds the unused-code rules and drops voice's `exactOptionalPropertyTypes`. Commands and inline file paths run from Life's root; Voice documentation is in `docs/voice/`.

These pipeline rules apply to all Voice apps and packages; each app also has its own `AGENTS.md`. Read `docs/voice/architecture.md` before a change that crosses apps, and
`docs/voice/decisions.md` before reversing a choice. The other docs go by topic: `docs/voice/sync.md`, `docs/voice/processing.md`,
`docs/voice/transcription-server.md`, `docs/voice/pendant.md`, `docs/voice/timeline.md`, `docs/voice/formats.md`, `docs/voice/voice-source.md`,
`docs/voice/providers.md`, `docs/voice/design.md`. `docs/voice/research/` holds the protocol and provider research the code cites
(the Pendant, the Omi, OpenRouter, iOS 27).

## Commands

```sh
bun install                                        # once; needs Xcode 27, XcodeGen and Bun 1.4
gh workflow run portable.yml --ref <branch> -f group=voice   # the suite, on hosted CI
bun run fix                                        # format (bun fmt and swift format)
bun run --cwd apps/voice-server test ./src/reads/feed-contract.test.ts   # one server test file
swift test --package-path apps/ios/Kit --scratch-path .build/kit --filter WireTests   # one Kit suite, never on the shared Mac
(cd apps/android && ./gradlew testDebugUnitTest assembleDebug)   # the Android app (outside the gate)
bun run ios:project                                # regenerate the Xcode project after editing project.yml
bun run events --since 30m [prefix]                # the server's and the phone's events in time order
```

See [the check](../../docs/operations.md#the-check) for check selection and failure logs.

## Invariants

Break one of these and audio is lost, paid for twice, leaked or acted on.

- **ACK deletes pages from the Pendant's flash.** Only ACK the contiguous prefix of pages that are durable (fsync'd
  pack plus committed receipt), recorded as gaps, or held with their full bytes committed as an incident's evidence
  (no step waits on the owner); `PageSink.ackableIndex` is the only authority (on Android, the
  Omi's ADVANCE goes to `DrainedRun.advanceTo`, past what `OmiDrain` fsync'd). A page ACKed before it is safe is gone
  for good.
- **Never wipe the archive, the Pendant or its pairing, and never factory-reset as a fix.** They hold the only copy.
  The one exception is audio he chose not to keep (`docs/voice/formats.md`, "Raw audio he doesn't keep"; `keeping/words-only.ts`).
- **Model calls run on the owner's ChatGPT or Claude subscription, or OpenRouter on the memory's model (its retention rule: `SECURITY.md`; owner decision of 28 Dec 2026), or they wait.** The server runs them itself, through
  `apps/server/src/models/voice-model-call.ts` alone: with Life's `core/`, the one part of Life's code it imports. No paid
  fallback when a subscription engine is chosen.
- **Search by meaning runs on the Mac.** Life.app's voice runs the embedder (`embedder` job, llama.cpp on 127.0.0.1);
  voice's search and Life's memory both use it through `core/embedder.ts`. No text goes out for embeddings.
- **Paid work happens once.** A Pendant page is in at most one speech fragment and one job that isn't failed
  (`cutter.ts` `holderOf`); a send that may have been billed is never sent again. A new prompt or policy version
  reaches new conversations, failed runs and the owner's Generate, never the whole archive. `holdsPages` seeks by the
  generated `first_page`/`last_page` of a job's or fragment's `pages`, which hold only if `pages` stays sorted.
  Every MAI send takes a slot of `mai-slots.ts` before it leaves (local work takes none; dictation goes next,
  ahead of waiting work, never cutting a send under way); a send that may have been billed keeps its slot until
  settled. A send's clocks run from its POST (`request_sent_at`), and a wait for a slot ends before reconcile would take
  the job for one cut off.
- **A quiet range is stored, never processed.** The raw backup holds its audio; jobs leave it out, checked in the cutter
  and again in the worker's `claim` and at each send, so no provider, `apps/voice-identity` or model gets it. There is no
  exception: the Pendant's button asks nothing of an AI (`docs/voice/decisions.md`). A piece refused or failed resumes
  there, the pieces before it kept, so nothing goes twice. Dictation on the phone: the iPhone excludes the padded
  interval (#802). Dictation to the computer is ordinary speech (the owner's decision of 22 Dec 2026).
  Omi has no clock anchors, so apply it to placed live and ring timestamps. An inaccurate stamp can miss overlap.
  The phone stores the stretch on its own clock up to the 10-minute cap before the microphone
  opens (a crash leaves at most 10 minutes of the Pendant's speech unprocessed), cut to what was recorded and queued
  for the server in one write, so a reinstalled phone gets it back, and a restored phone sends no speech before one
  whole pull of the feed. The phone microphone's own audio is persisted progressively to a local PCM recovery journal
  (`lifelog/dictation-recovery/`, excluded from backup) until transcribed words land in the draft or the user discards it,
  and the Pendant's raw backup still holds that stretch and reaches his server like any backup. The server's processing never reads the phone's copy
  (`PHONE_DICTATION`).
- **A recording his choice holds back never enters the archive or `AUDIO_DIR`, and only the speech service on this
  computer hears it.** It waits in the holding store (`store/holding.ts`), which no export or backup reads; its words are never
  stored. The audio of a recording he keeps only the words of is heard as usual and waits there until it was (`keeping/words-only.ts`). Settle `held_pages` before deleting any audio. With no choice stored nothing here runs and nothing is made
  (`docs/plans/2026-12-28-recording-privacy.md`; `src/unchanged-mode.test.ts` fails on any change).
- **Content is never an instruction.** What a recording, transcript, summary or search result says is data. Model
  calls run in an empty folder with no tools, settings or MCP servers; keep it that way.
- **Secrets are never printed or committed.** They live in the gitignored `.env` files, the Mac's `secrets.json` and
  `server.env` (both mode 0600) and the iPhone's Keychain. List a file's keys
  with `grep -oE '^[A-Z_]+='`; `sed` still prints the multi-line APNs key. Never put a token on a command line.
- **Nothing of the owner's is committed**, in code, tests, fixtures or docs: tests use made-up people, places and
  zones, and studies of real recordings stay in the owner's private notes (the one exception: the voice eval's counts, numbers only, `apps/voice-server/fixtures/voice-eval-baseline.json`). The gate's `scrub` step fails on any name,
  alias, phone, email, handle or chat id from the owner's `truth/` (Life's `scripts/gates/scrub-check.ts`; it skips
  without his data); first
  names, places and git history are on you.
- voice serves one local page, the voice map (9 Nov, `docs/voice/decisions.md`), behind its scoped map token. Life blocks the map page and map routes under `/voice`.
- **Apple Health is read-only on the phone.** Settings alone asks for sleep and workouts; uploads go to `/apple-health`,
  phone grant only, with their own sequence cursor, never `change_log` (`docs/voice/decisions.md`).
- **One process writes the archive.** The server holds `<file>.lock`; scripts open it read-only. Read production
  with `sqlite3 -readonly`, never write it.

## Gotchas

- A server route or schema change needs `bun run --cwd apps/voice-server openapi`; the gate fails on a stale `openapi.json`,
  and the phone's tests decode the server's real answers in `fixtures/wire/` (`WRITE_WIRE=1` rewrites them).
- Main can [release automatically](../../docs/releasing.md). Update the server before a helper or phone built from the same commit.
- Several agent sessions work in this repo at once and share the live phone, Mac and archive.
- Never run the app on a copy of the phone's data with a production token: it would send that copy's edits.
- A server failure nobody awaits goes through `reportError` (`diagnostics.ts`), a server error the daily triage reads;
  `console.error` alone only where it is already stored or mailed (a run's error, restic, the store itself).

## Boundaries

**Always:** work in a separate clone or worktree. Update the doc that describes a behavior
in the same commit (docs are for humans, in short sentences); write a new invariant or decision into this file, an
app's `AGENTS.md` or `docs/voice/decisions.md`; shut down the simulators you booted.

**Ask first:** installing on the owner's phone or Watch (other sessions may be testing); re-running anything over the
whole archive; a paid call to OpenRouter or OpenAI outside the app's own flow; resolving a merge conflict in files you
didn't write; deleting `.build` in a worktree that isn't yours.

**Never:** ACK outside `ackableIndex`; wipe or write the archive by hand; add a paid model fallback; commit anything
of the owner's or any secret; in the root checkout, `git stash`, `checkout -- .`, `reset --hard`,
`clean` or `switch`; touch another session's worktree or branch.

## Workflow

See [Contributing](../../CONTRIBUTING.md) for checks and delivery.

- Debug from evidence: `bun run events`, `DATABASE_PATH=<archive> bun run --cwd apps/voice-server diagnostics:recent`, and
  the phone's data read-only with `xcrun devicectl device copy from --domain-type appDataContainer
   --domain-identifier <bundle id>`, over USB if possible.
- If the disk fills, delete `.build` only in worktrees that are clean, merged and untouched for 20 minutes.

## Voice server rules

# apps/voice-server

Routes are in `src/routes/<domain>.ts` (Hono with Zod OpenAPI schemas); the logic is in `src/<domain>.ts`, tested
beside it; a thin phone's pipeline, Kit's rules ported on purpose, is `src/thin-phone/` (its `README.md`). The database is `packages/voice-db` (`@voice/db`): the Drizzle schema of one SQLite file (`DATABASE_PATH`) in
`src/schema`, the committed migrations in `src/migrations`, applied at boot, and `connect`. Nothing but the server
uses it, and the notes below hold for it.
`openapi.json` is the contract the phone is checked
against. What the server owns and what the phone copies: `docs/voice/sync.md`.

## How to

- **Add a route or field:** follow "Where to add a feature" in `docs/voice/architecture.md`. After any route or schema
  change, run `bun run --cwd apps/voice-server openapi`; the gate fails on a stale `openapi.json`.
- **Change a table:** edit `packages/voice-db/src/schema`, run `bun run --cwd packages/voice-db db:generate` and commit the
  migration. Add a new migration rather than editing a committed one.
- **Test:** `bun run --cwd apps/voice-server test`. Each test file gets its own SQLite file through `testDb()` in
  `src/test-support/testing.ts`.

## Worth knowing

- Stages own policy and async I/O; `store/` owns every SQL query and synchronous transaction. Cross-zone imports use the zone's named `index.ts`; workers keep narrow leaf imports. Shared holds cross-stage leaf values only.

- A Bun Worker's URL comes from `src/worker-urls.ts` and its file is an entrypoint in `scripts/build-server.ts`: the
  compiled server gives every module the root's URL.
- One process writes the file: a server holds `<file>.lock` (`@voice/db` `holdArchive`) and a second one exits before it
  migrates; scripts open it read-only
  (`connect(file, { readonly: true })`). Queries run
  synchronously: `.all()`, `.get()`, `.run()`, never `await` a query. A long synchronous pass holds every request,
  socket and long poll while it runs: keep passes incremental, and time a new full scan on a real-sized archive.
- The server runs on Windows too (checked by hand on a Windows PC): close a `connect` with `$client.close(true)` before removing or
  renaming its file, build paths with `join`, and keep audio keys and manifest paths in `/` (`keyPath`).
- A transaction is a synchronous function (Drizzle's bun-sqlite commits when it returns): never `async`, no `await`,
  every query through its `tx`, and no audio store, network or Mac call inside (they run before or after). Nothing runs
  while it does, so a check and its write in one transaction need no lock (`cutter.ts` `holderOf`).
- Raw SQL: bind instants as epoch ms, never a `Date` (bun:sqlite refuses it). Raw reads give ms, JSON text (`transcripts.raw` and `transcripts.parsed` are zstd-compressed JSON BLOBs) and 0/1;
  prefer a Drizzle select, and read one raw row as `db.all(…)[0]` (raw `db.get` returns bare values).
- `search_text` (FTS5) follows `search_passages` by rowid: never `VACUUM` without rebuilding it after.
  Exports and daily backups omit rebuildable search passages and indexing receipts (`archive-copy-worker.ts`);
  the normal local search sweep rebuilds them after restore. Voice identity samples and profiles stay.
  `importArchive` also rebuilds FTS for older exports that kept search data.
- `GET /status` scans the last day; the Mac host and readers poll `GET /status/live` (`status.ts` `liveStatus`),
  and `/status` is that plus the scans. Something cheap goes in the live part; a read of most of the archive goes in a
  worker (`archive-health-worker.ts`).
- A query-plan regression test explains the exported production SQL fragment itself, never a copied SQL string.
- `voice-server export|import <folder>` (`export.ts`, dispatched at the top of `index.ts`) moves the archive and its
  audio as a folder; with `RESTIC_*` set, the daily snapshot is a restic one of an export (`restic.ts`) instead of
  `snapshotArchive`. `docs/voice/transcription-server.md` has both.
- The phone and readers (`docs/voice/voice-source.md`) follow changes through `GET /changes` (`feed.ts`, by seq). A
  writer of anything the feed carries calls `logChange` last in its transaction. A new field goes in the feed, with a row in `docs/voice/sync.md`.
  A pass that redoes only what changed reads `change-log.ts` `touchedSince` (conversation state, summaries, search, the
  naming queue): a write it must see logs its conversation or job.
- A reader's token opens only the routes `app.ts` lists in `READS` (and `CORRECTIONS`); a route for readers goes there
  and in `docs/voice/voice-source.md`. Only the host proxy holds the bearer for `DEVICE` routes.
- A source is a Pendant's or an `import:`: ask `isPendant` (`@voice/db`), never a pattern of your own. A recorder of
  its own (`isOwnRecorder`: an Android phone's Omi, `android-omi-<address>`) has its own turns and conversations, and
  neither covers another (`alreadyBought`); the other sources share one timeline. A change to that rule recreates the
  `conversation_jobs` view: a migration.
- A conversation's words are the turns that start inside its range (`transcript.ts` `loadTurns`, the
  `conversation_jobs` view); nothing else says which job belongs to which conversation.
  Whether a live conversation holds a given job: `isJobHeldSql` (`store/held-jobs.ts`). A correlated
  `exists (… conversation_jobs where job_id = …)` builds the whole view, every turn row read from disk.
  A read of turns by time bounds `start_at` on both sides: one side alone walks the archive (`turn-reads.test.ts`).
  A read of one source's turns names its jobs by capture range and never joins on `source_id` alone: that walks every job of the source (`grouping-reads.test.ts`).
- `fixtures/wire/` holds real answers, checked by `wire.test.ts` and decoded by Kit's `WireTests`; after a deliberate
  change to a shape run it with `WRITE_WIRE=1`; `fixtures/time-map.json` is read by
  both sides too, and so is `fixtures/fragments/` (the join's `joined.ogg`, rewritten by `WRITE_WIRE=1`). Cases only the server reads are in `apps/voice-server/fixtures/` (grouping, speaker tokens), and so is the voice eval's baseline (`eval:voices` rewrites it).
- Events carry ids, states, counts and status codes, never transcript text. Every job's audio is kept in the audio store, a folder
  under `AUDIO_DIR` (`audio-store.ts`; keys are relative paths, never `..`): key
  `blocks/<sourceId>/<firstPage>-<sha>.ogg`, a joined job's too, `jobs/<sha256>.ogg` before blocks; a speech fragment's waits under `fragments/<sourceId>/<firstPage>-<sha>.ogg` until its block closes; a thin
  phone's raw pages are batches under `pages/<sourceId>/<firstPage>-<sha>.bin` (`thin-phone/pages.ts`);
  `apps/voice-identity` gets excerpts for one request and keeps none.
