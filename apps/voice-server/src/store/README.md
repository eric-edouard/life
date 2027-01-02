# voice-server/src/store/

SQLite store layer for the voice server: schema/transaction entry, audio durability, conversations, chapters/pages, jobs/holding, naming, recognition, and status reads.

## What lives here

| Area | Key files |
| --- | --- |
| Entry, transactions & housekeeping | `index.ts`, `in-transaction.ts`, `archive.ts`, `backups.ts`, `build-state.ts`, `change-log.ts`, `diagnostics.ts`, `error-reporting.ts`, `events.ts`, `heartbeats.ts`, `owner-clock.ts`, `push-tokens.ts`, `runs.ts`, `spending.ts`, `status-reads.ts`, `switches.ts`, `tiering.ts`. |
| Audio & sources | `audio-store.ts`, `sources.ts`, `samples.ts`, `presses.ts`, `location.ts`, `apple-health.ts`, `recording-choices.ts`, `quiet-ranges.ts`. |
| Jobs & holding | `jobs.ts`, `job-claim.ts`, `job-lifecycle.ts`, `job-status.ts`, `holding.ts`, `holding-sweep.ts`, `held-jobs.ts`, `held-job-audio.ts`, `held-keys.ts`, `held-pages.ts`, `held-raw-pages.ts`, `held-recordings.ts`. |
| Conversations, transcripts & chapters | `conversation-rows.ts`, `conversation-reads.ts`, `conversation-state.ts`, `transcript-rows.ts`, `turn-rows.ts`, `feed-rows.ts`, `fragments.ts`, `grouping.ts`, `passages.ts`, `pages.ts`, `old-chapters.ts`, `timeline-spans.ts`, `titles.ts`, `voice-note-hearings.ts`, `wake-reads.ts`, `hey-life-asks.ts`. |
| People, naming & recognition | `people.ts`, `profiles.ts`, `assignments.ts`, `naming-rows.ts`, `recognition.ts`, `vocabulary.ts`. |

## Where to start

- Store entry and transaction helper: `index.ts` and `in-transaction.ts`.
- Job queue lifecycle: `jobs.ts` → `job-claim.ts` → `job-lifecycle.ts` → `job-status.ts`.
- Held/encrypted recording custody: `holding.ts`, `held-jobs.ts`, `holding-sweep.ts`.
- Conversation and chapter reads: `conversation-reads.ts`, `pages.ts`, `passages.ts`.
