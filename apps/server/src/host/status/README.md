# host/status/

Read-only status snapshots, overview assembly, activity timeline formatting, node health checks, and readiness probes for paired apps and the CLI.

## What lives here

| Area | Key files |
| --- | --- |
| Top-level status & CLI answer | `life.ts` (`lifeStatus` for `bun life status`), `app-answer.ts` (`bun life app`), `mac.ts`, `snapshot.ts`, `pilot-build.ts`, `android-version.ts`. |
| Overview & controls | `read-overview.ts`, `overview/` (overview section builders), `overview-reads.ts`, `overview-headline.ts`, `overview-words.ts`, `overview-controls.ts`, `overview-control-builders.ts`, `overview-satellite.ts`. |
| Activity & words | `activity-page.ts`, `activity-causes.ts`, `activity-words.ts`, `host-activity.ts`, `screen-words-today.ts`, `saved-conversation-text.ts`. |
| Nodes, setup & health | `life-nodes.ts`, `life-nodes-ai.ts`, `life-nodes-backup.ts`, `source-nodes.ts`, `agent-service-status.ts`, `look-for-broken-setup.ts`, `setup-steps.ts`, `move-summary.ts`, `job-cards.ts`, `computer-load.ts`, `spending-read.ts`, `fact-within.ts`. |
| Voice & Hey Life readiness | `hey-life-readiness.ts`, `hey-life-request-end.ts`, `live-voice-running.ts`, `spoken-health.ts`. |

## Where to start

- `bun life status`: `life.ts`.
- App overview payload: `read-overview.ts` → `overview-reads.ts` → `overview-headline.ts`.
- Activity feed text and causes: `activity-page.ts`, `activity-causes.ts`, `activity-words.ts`.
- Health/setup problem detection: `look-for-broken-setup.ts` and `life-nodes.ts`.
