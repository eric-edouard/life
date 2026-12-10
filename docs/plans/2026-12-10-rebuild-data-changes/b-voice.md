# B-VOICE data changes, 2026-12-10

Initial migration: `apps/voice/packages/db/src/migrations/20261210112155_a_round_schema.sql`, applied only by the normal voice migrator. This build used synthetic databases. It did not open or migrate `watch/voice.sqlite`, the archive, or the owner's data.

- `transcription_jobs.last_attempt_at` is nullable epoch milliseconds. Never-attempted queued rows stay null. Existing rows with attempts, a next-attempt time, or a non-queued state receive `coalesce(request_sent_at, created_at)`. This is a scheduling approximation for historical rows, not new evidence that a provider was contacted. Actual claims, dispatches, retries and put-backs stamp the field thereafter.
- The queued-claim index becomes `(last_attempt_at, created_at, id) WHERE state = 'queued'`. A second partial index orders submitted reconciliation by `(request_sent_at, id)`. Claims preserve the due time, audio-present and Mac-watermark guards. Reconciliation takes 50 oldest sends per pass; a worker-local keyset position advances past still-unanswered rows and wraps at the end. Restart begins at the oldest send.
- The follow-up `20261210122311_retain_job_state_index.sql` restores `(state, created_at)` for busy-capture and completed-job reads. The queued and submitted partial indexes gain `state` as their leading column so SQLite continues to seek them in queue order after the general index returns. Query-plan tests cover all four production readers. No row changes occur in this step.
- Audio-object lookup indexes on jobs and fragments let crash cleanup check durable ownership without scanning historical audio.
- `search_passage_people` is derived, with primary key `(person_id, passage_id)`, a reverse passage index, and a cascading foreign key to `search_passages`. The migration inserts links from existing `person_ids`; subsequent passage replacement updates both atomically. Retirement deletes passages and their links. Search backup copies omit both rebuildable tables.
- Passage indexes order model/cluster candidates by capture time descending and id ascending. Meaning search materializes at most 2,000 passages across at most 32 clusters; short substring search retains its existing all-history reach. Recognized split candidates have a partial job/turn index.
- The restic hash cache (`restic-hash-cache.json` beside the voice archive) is disposable derived state, atomically replaced. It reuses a file hash only for the same source-relative key, size and mtime; `archive.sqlite` is always hashed. Non-restic daily archive snapshots remain enabled.

No source table is dropped. `quick_transcriptions`, its rows, legacy `speakerKinds` results, chapter history, `change_log`, nullable pre-bucket audio and the audio backfill route are retained. Existing page and turn identities remain byte-identical. The Life-side voice store remains version 3; tests cover upgrades from versions 0, 1 and 2 without changing that migration.

## Final-migration preflight

The final-migration owner must inspect **key names only** in the private voice `server.env`, and refuse the operational cutover if any unresolved `S3_*` key remains. Move any actual hosted audio to the approved local audio store before using this build. This batch did not read that file and does not claim those keys are absent. The runtime now requires `AUDIO_DIR`; it no longer supports hosted S3 storage. Local archive snapshots and legacy missing-audio recovery remain available.

## Verification

Every committed voice journal prefix upgrades through the real migrator, retains synthetic legacy quick-transcription rows, passes integrity checks, and upgrades idempotently. The journal test rejects missing SQL files and unordered timestamps. Query-plan guards use the production migration indexes and production query helpers. No paid provider or live migration ran during the build.

2026-12-11 A polish: writable voice connections use SQLite synchronous=FULL; the ordered migrator adds non-destructive completed_at and failed(state,updated_at) indexes, preserving every stored row and existing index.

Synthetic bench timings on this Mac (one run per mode, NORMAL first): job-bench admission/send 31.2 ms NORMAL, 6.3 ms FULL; page-processing-bench ingest/label/cut 2155.7 ms NORMAL, 624.4 ms FULL. Warm-up dominates this small sample; these timings establish successful FULL execution, not a speed comparison. Audio uses ordinary fsync, matching SQLite FULL without macOS fullfsync; Windows flushes file contents but Node cannot flush directory handles. No live archive was opened.
