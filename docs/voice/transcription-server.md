# Transcription on the server

How the phone's audio becomes a transcript, what the server keeps, how it avoids paying twice, and how the server
runs.

## Audio

- The phone uploads **speech fragments**: the kept speech of a run of whole Pendant pages the server doesn't hold, as
  Ogg Opus, with its pages and map (`PUT /sources/{sourceId}/speech/{firstPage}`). A page is in one fragment.
- The server measures each file's duration from its Ogg pages and refuses it when it differs from the declared one by
  more than 1 second, or when its map runs past its audio.
- A fragment waits in the audio store (`fragments/<sourceId>/<firstPage>-<sha>.ogg`) until the **cutter**
  (`cutter.ts`) closes its block: at 2 minutes of speech, at a pause the phone saw (`sentThrough`), or 30 s after the
  last speech by the server's clock. A closed block passes the Mac's gate and the quiet ranges, is joined into one Ogg
  (a remux, `joinOggOpus`, with the exact `starts` of each stretch in its map) and admitted as one job. The cutter is
  the only way a job is made.
- A job's audio is stored at `blocks/<sourceId>/<firstPage>-<sha>.ogg`, an older part's at `jobs/<sha>.ogg`. The **audio
  store** is a folder (`AUDIO_DIR`); the keys are relative paths under it. The server does not boot without it; only tests keep the audio
  in memory. If the store fails, nothing is kept and the answer is 503 `audio_store_unavailable`.
- Every send to MAI reads the audio from the audio store, so a retry never needs the phone. Jobs older than the
  audio store got theirs from the phone's one-time backfill (finished Dec 2026, its route since retired); one it
  could not render again has none, and nothing sends it again.
- Cloud requests require Azure via OpenRouter with zero retention requested and data collection denied.

## What the server keeps

- One row per fragment (`speech_fragments`): its pages, map and capture range; its audio's key while its block is
  open; the job it became. One with neither key nor job is covered: bought already, its pages held.
- One job row per block (or older part): state, attempts, provider ids, prepared duration, errors, the audio's key, its
  pages (`[[first, last], …]` JSON, its fragments' union), and its time map (`map`, `capture_start`, `capture_end`): how a
  position in the prepared audio maps back to capture time (`docs/voice/formats.md`). `capture_end` is the block's last
  instant of speech. A map never moves after admission; a span placed again more than 1 s off under a job's pages is
  logged (`job.span_moved`). An older part's map was copied once from the conversations that cited it (migration
  `rebuild`).
- With a recording choice that keeps only some voices (Settings › Pendant › Recording privacy), a pendant recording waits outside the
  archive instead, in `holding.sqlite` and `holding/` beside it. Its row in `held_pages` answers a repeated upload for
  good. `keeping/held-voices.ts` closes the waiting recordings into blocks, has this computer's speech service hear each
  one, and deletes a conversation the owner isn't in 24 hours later (7 days when it could not be heard). Under "My
  conversations" one the owner speaks in enters as fragments, each under the id it waited with (`releaseHeld`).
- `GET /sources/{sourceId}/blocks?from=<page>` answers the pages the server holds (every job's, any state, and every
  open fragment's) whose last page is at or after `from` (omitted: all), so the phone sends around them, and
  `handedOver`, whether the cutover happened.
- The provider's raw result and a parsed transcript (words with times on the uploaded audio's timeline, speaker
  labels, confidence, and turns split on speaker change). The raw result stays so transcripts can be re-parsed later.
- `turns`: one row per transcript turn in capture time (`start_at`, `end_at`, speaker label, text, language, its words
  on capture time), keyed by (job, turn index) as the owner's speaker assignments are. It is a cache, rebuilt from the
  parsed transcript and the job's map (`captureMillis`) in the same transaction as the job's completion; a transcript
  an older parser made gets its words again from its raw answer on the next rebuild. Each rebuild logs the job's
  turns for the feed. A conversation's words are the turns that start inside its range (`transcript.ts`); a job is
  bought once (the admission check and the identity index), so no turn is counted twice.
- Every change of a job's state or pages is logged for the feed (`change_log`, kind `job`) in the same transaction;
  a withdrawal is logged as `withdrawn`, and the feed lists it as a removed job with its first page.

## The job worker

The worker reads queued jobs oldest first and checks the transcription switch and quiet ranges again at dispatch.
The local speech service supplies turns, language labels and words. See [Who transcribes](processing.md#who-transcribes)
for the boundary between local and paid work. Interactive dictation has priority over waiting requests.
While nothing listens for the speech service (down, restarting or still installing), a job stays queued and no attempt is
counted. A service that answers with an error or too late gets three tries, then the job fails.

On Windows and Macs without local speech support, an existing voice archive keeps the server available
for transcripts, audio and spending even without cloud permission. Without an authorized provider or
local speech service, pending recordings stay queued.

Paid sends use one allocator (`mai-slots.ts`). A job records its attempt before the synchronous POST.
The response is final. A rate limit or a refusal for missing credentials or credit can wait. A lost answer,
timeout, interrupted paid send or invalid transcript may have cost money and cannot trigger automatic resubmission.
Old submitted requests remain protected. A queued credit wait that was never sent can resume under the new
authorization, with the usual preflight checks. No previous recording is reprocessed to switch providers.

## Never buying twice

- A Pendant page is in one fragment and in one job that isn't failed. One process writes the SQLite file and a
  transaction runs to its end alone, so the check inside admission (`cutter.ts` `holderOf`) is the guard; a test
  admits overlapping blocks at once and only one wins. A fragment over pages a
  job (failed or not) or another fragment holds is refused with 409 `held`, nothing kept, and the phone renders again
  around `GET …/blocks`. The same pages and audio answer the same fragment, so an upload sent again buys nothing; the
  phone treats any 2xx as uploaded. A job's pages are its fragments', taken in its admitting transaction, which rolls
  back if any was taken meanwhile.
- A unique index on the audio hash plus settings keeps one job per audio, old jobs included.
- Each fragment is judged on its own when its block closes (`bought`): audio a completed or submitted job already
  bought (its map's segments, by more than 2 s) is covered, its audio deleted unread and its pages held. An old job the
  cutover left without pages is never bought again (`sources.handed_over_at`); the source's own jobs since its handover
  are judged by pages alone. Audio that starts before the Mac's first quiet range (`QUIET_RANGES_FROM`,
  2026-10-10 07:14 UTC) is covered too: no range hides the dictation it may hold.
- A quiet range never reaches MAI, checked twice on purpose. The cutter withdraws a fragment one touches: its row and
  audio go, and the feed lists it as a removed job with its first page, so the phone sends those pages again without the
  range. The worker's `claim`, the one way to MAI, checks again: a queued job a range touches (one that came after its
  block closed) is withdrawn with its fragments. The first check costs one fragment, the second the whole job.

## Vocabulary and pricing

The selected excerpts and keyterms go to [MAI via OpenRouter](research/mai.md) in one request.
The model detects languages and speakers. Life uses the returned usage seconds with no vocabulary surcharge.

## Latency

`GET /status` shows `transcription.latency`: over the blocks completed in the last day, the median and 90th
percentile seconds from the block's last speech (`capture_end`) to its upload (`created_at`), and from the upload to
its words (`completed_at`). Beside it, the seconds from a chapter's end to its first summary (`docs/voice/processing.md`).

## The pipeline

`GET /status/live` is the cheap part, for polling every 30 s (readers included): `pipeline`,
`backup`, `mac`, `pendant`, `phoneHeartbeats` (each phone's newest), `phones` (each phone's build), `switches`, a few small queries. `GET /status`
is the same, on demand, plus the scans of the last day (the archive's invariants, latency, chain steps, problems).
`pipeline` holds:

- `transcription.waiting`: queued jobs (`blocks`) and the audio seconds they hold; `atProvider`: submitted jobs and
  the oldest send; `fragments.seconds`: speech uploaded whose block is still open; `failedLast24h`; `lastTranscriptAt`,
  the latest job completed.
- `ai.running`: the runs in flight, with the conversation's title (the owner's, else the summary's); `waiting`: the
  conversations whose summary is due or waits, as the rolling drain last found them (`rolling.ts` `due`; the rule is
  `runs.ts`'s), the running ones aside; `blockedBy`: `macAway` (summaries on, the Mac away)
  or null, the reason `conversation-state.ts` gives; `lastSummaryAt`, the latest valid run. With summaries on, the
  drain works out what is due every tick, the Mac away or not, so the count holds while it is away; off, nothing is
  due.

## Spending

Life reads `GET /spending`. The recorded job transcriber or voice note route determines which rate to use.
A job belongs to the day of admission. MAI uses its send date for pricing even if it waited for credit.
New paid jobs record `mai` or `speech-mai`. A voice note records `mai` or `mai-turns`. Older jobs and notes
keep their original rates. Uncertain charges are incomplete. See `apps/server/src/core/prices.ts`.

## Running the server

The server runs on the owner's Mac, inside Life.app (`apps/server/src/host/processes/voice.ts` runs it as a launchd job): one
binary, the SQLite file and the audio folder under `~/Library/Application Support/Life/voice`, listening on 127.0.0.1
only. Phones
reach it through Life's origin over the Mac link (iroh, by the Mac's key in the pairing link), or wherever Life's
connector is served (its web address, for ChatGPT and Claude.ai).

- `bun run --cwd apps/voice-server build:server [out]` writes `voice-server`, one file with its migrations inside; it needs
  no Bun or checkout, and migrates its file at boot. `bun scripts/packaging/app.ts` puts it in the app.
- One process writes the file: the server holds `<file>.lock` and a second one exits before it migrates.
- Variables are `Env` in `apps/voice-server/src/services.ts`; `apps/voice-server/.env.example` lists them. Life.app's voice sets the
  archive's paths, the token hashes, the keys, restic and the identity service; anything else (APNs, Resend) goes in `server.env` beside the archive, mode 0600.
- Life mints the proxy key on the computer. The pairing QR authorizes the phone with Life only.
- For development, `bun run --cwd apps/voice-server dev` runs it from a checkout with a gitignored local .env file loaded by Bun.

### Speaker recognition

On a capable Mac, Life runs `apps/voice-identity` on loopback and supplies `IDENTITY_URL` and `IDENTITY_SECRET`.
Local and hybrid transcription need this service even when speaker recognition is off.
On Windows and smaller Macs with cloud transcription, it only recognizes voices, and the server also gets
`IDENTITY_TRANSCRIPTION=off`: a local transcription job then stays queued, with no attempt spent.
Turning off recognition sets `IDENTITY_RECOGNITION=off` and stops the server from collecting speaker samples.
`GET /status/live` reports the sampler's configuration and last response under `identity`.
See `docs/voice/providers.md` for standalone setup.

### Export, import and restic

- `voice-server export <folder>` writes `archive.sqlite` (a WAL-consistent copy prepared off the server thread),
  `AUDIO_DIR`'s files under `audio/` (not `.part` files, not `archive/`), and `manifest.json` (`format: 1`, each
  file's size and sha256, each table's rows). Search passages, embeddings and indexing receipts are omitted;
  the normal local search sweep rebuilds them when the restored server starts. Voice identity samples and
  profiles stay in the copy. It refuses a folder with anything in it, and runs while the server does.
- Running beside the server, the archive is snapshotted before the audio is copied. If a file the snapshot refers
  to is gone by then (a fragment its block replaced), the export takes a fresh snapshot and copies the new files,
  up to 3 snapshots, and only while each finds fewer missing. No file under `AUDIO_DIR` is ever left out, so a block
  whose job came after the last snapshot is still there. What is still missing after that (audio lost from
  `AUDIO_DIR` itself) is counted as `missingAudio`. A missing pack, source snapshot or completed job's audio still
  fails the export, as before; for anything else (a fragment, a queued job's block) the daily restic snapshot still
  goes and reports the count as a server error. A file copied and then gone from `AUDIO_DIR` stays in the export,
  hashed from its copy.
- `voice-server import <folder>` needs the server stopped (it takes the archive's lock). It refuses an archive with
  conversations or jobs, or audio in `AUDIO_DIR` other than the export's own, checks every file against the manifest
  before writing, copies into fresh temporary folders beside the destinations, checks the archive's rows against the manifest's counts, migrates
  it, rebuilds its keyword index, then moves both in, the archive last. On any error nothing was changed. If it
  crashed between the two moves, run it again: it takes the audio already there when every file matches the manifest.
- Export, resumed export and import also check the files against the archive's own receipts for raw packs,
  source snapshots and completed jobs with stored audio. A missing file or digest mismatch stops the operation
  even when the manifest matches the damaged bytes. Jobs awaiting their first backfill remain pending.
- Both print one JSON line, `{ ok, files, bytes }` (export adds `missingAudio`), or `{ ok: false, error }` with exit code 1.
- With `RESTIC_REPOSITORY`, `RESTIC_PASSWORD` and `RESTIC_BINARY` (restic ≥ 0.17; Life.app bundles 0.19.1) set, the
  daily copy is an incremental restic snapshot of an export (`restic.ts`), staged in `restic-staging/` beside the archive and
  removed after, tagged `daily` from host `voice`. The repository is made the first time (exit 10, or restic's
  words for no repository). On Sundays by the Mac's clock: `forget --keep-daily 14 --keep-weekly 8 --keep-monthly 24
  --prune`, then `check --read-data-subset=5%`. Three tries a local day at most, an hour apart. A snapshot restic
  saved without some file (exit 3) is incomplete, stays retryable and never triggers retention. `GET /status` `backup.restic` gives
  the last snapshot and the last error; never the repository or the password (readers see `/status`).
- To restore: `restic restore latest --host voice --tag daily,voice,complete --target <dir>`, then
  `voice-server import <dir>/…/restic-staging` into an empty install. To recover locally pruned cold raw packs, restore their `backup_files.cold_snapshot_id` snapshot
  (`restic restore <cold_snapshot_id> --target <dir>`, or `--host voice --tag cold-packs,voice,complete`).
- Once a night after 04:00 in the owner's time zone (`tiering.ts`), the server tiers older audio locally:
  - 0–30 days (tier 0): raw packs and 24 kbps speech blocks stay untouched.
  - 30–90 days (tier 1): settled completed blocks are transcoded with `ffmpeg` (`FFMPEG_BINARY`, PATH, or Homebrew) to
    16 kbps mono 16 kHz Opus VOIP VBR without silence trimming, duration-checked against the original before replacing
    the object and digest. When restic is configured, raw packs older than 30 days are snapshotted under
    `--tag cold-packs --tag voice --tag complete` (excluded from Sunday's `daily` forget pass), verified in the repo,
    recorded with `cold_snapshot_id` and `pruned_at`, and then deleted locally; `GET /backup` still reports them held
    so the phone does not re-upload them.
  - ≥ 90 days (tier 2): settled completed blocks are transcoded to 12 kbps mono 16 kHz Opus VOIP VBR.

### A restore from a daily copy

Without restic, the server prepares the same archive copy off-thread and streams it once a day into the audio store (`archive/<date>-<sha>.sqlite`, the last
7 dates). To go back to one, stop the server, put it beside the archive under a new name and point
`DATABASE_PATH` at it. Search rebuilds locally on startup. For a copy from before search was omitted, first rebuild
its keyword index (`sqlite3 <file> "insert into search_text(search_text) values ('rebuild')"`). The phone's and readers' cursors are then
past the archive's last change, so the feed starts them over from the beginning instead of skipping
(`routes/sync.ts`).

### Reading the archive

Open it read-only, never write it: `sqlite3 -readonly "$HOME/Library/Application Support/Life/voice/archive.sqlite"`.
`transcripts.raw` and `transcripts.parsed` are stored as zstd-compressed JSON BLOBs (decompressed transparently by `@voice/db`).
The server's scripts take the same path: `DATABASE_PATH=<that path> bun run --cwd apps/voice-server check:archive` (the
archive's invariants) or `diagnostics:recent [days] [--json]` (crashes and errors); both open it read-only.

Backup exports walk directory entries asynchronously without collecting the whole audio tree. Completed staging files
survive a failed daily export; the retry copies only missing or changed files.
