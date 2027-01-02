# voice-server/src/store/

SQLite store layer for the voice server: schema/transaction entry, audio durability, conversations, chapters/pages, jobs/holding, naming, recognition, and status reads.

## What lives here

| Folder | What it holds |
| --- | --- |
| Root | `index.ts` (public store facade), `in-transaction.ts`. |
| `housekeeping/` | `archive.ts`, `backups.ts`, `build-state.ts`, `change-log.ts`, `diagnostics.ts`, `error-reporting.ts`, `events.ts`, `heartbeats.ts`, `owner-clock.ts`, `push-tokens.ts`, `runs.ts`, `spending.ts`, `status-reads.ts`, `switches.ts`, `tiering.ts`. |
| `audio/` | `audio-store.ts`, `import-staging.ts`, `sources.ts`, `presses.ts`, `location.ts`, `apple-health.ts`, `recording-choices.ts`, `quiet-ranges.ts`. |
| `jobs/` | `jobs.ts`, `job-admission.ts`, `job-claim.ts`, `job-lifecycle.ts`, `job-status.ts`, `held-jobs.ts`, `holding.ts`, `holding-sweep.ts`, `held-job-audio.ts`, `held-keys.ts`, `held-pages.ts`, `held-raw-pages.ts`, `held-recordings.ts`. |
| `conversations/` | `conversation-rows.ts`, `conversation-reads.ts`, `conversation-state.ts`, `transcript-rows.ts`, `turn-rows.ts`, `feed-rows.ts`, `fragments.ts`, `grouping.ts`, `passages.ts`, `pages.ts`, `old-chapters.ts`, `timeline-spans.ts`, `titles.ts`, `voice-note-hearings.ts`, `wake-reads.ts`, `hey-life-asks.ts`. |
| `people/` | `people.ts`, `profiles.ts`, `assignments.ts`, `samples.ts`, `naming-rows.ts`, `recognition.ts`, `vocabulary.ts`. |

## Where to start

- Store entry and transaction helper: `index.ts` and `in-transaction.ts`.
- Job queue lifecycle: `jobs/jobs.ts` → `jobs/job-claim.ts` → `jobs/job-lifecycle.ts` → `jobs/job-status.ts`.
- Held/encrypted recording custody: `jobs/holding.ts`, `jobs/held-jobs.ts`, `jobs/holding-sweep.ts`.
- Conversation and chapter reads: `conversations/conversation-reads.ts`, `conversations/pages.ts`, `conversations/passages.ts`.
