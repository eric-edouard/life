# agent-service-reads/

Reference: read-only views over the agent service's SQLite store (`agent-service.sqlite`).

Both `../host/` and `../agent-service/` read through this layer without mutating agent state or importing `../agent-service/`.

| Area | Key files | What it does |
| --- | --- | --- |
| Schema & store access | `agent-service-schema.ts`, `agent-service-shape.ts`, `agent-service-read.ts` | Store schema, shape checks, core read-only queries. |
| Agents, turns & work | `agent-reads.ts`, `assignment-reads.ts`, `turn-event-reads.ts`, `agent-service-turn-reads.ts`, `handed-work-reads.ts`, `requested-work.ts`, `forwarded-ask-reads.ts`, `cannot-run.ts`, `active-helpers.ts`, `agent-choices.ts` | Active agents, role/assignment lookups, turn & queued-event reads, turn usage/spending, handed/requested work, forwarded asks, model choices. |
| Main session & thread | `main-session-status.ts`, `main-session-activity.ts`, `standing-main-read.ts`, `thread-reads.ts`, `thread-history-reads.ts`, `thread-activity-reads.ts`, `thread-visual-reads.ts`, `ask-files.ts`, `prompt-suggestion-read.ts` | Ask Life status, thread entries, history/exchanges, activity/quiet lines, visual blocks, attachments, prompt suggestions. |
| Wakes, moves & questions | `wake-policy.ts`, `matter-wake-reads.ts`, `meaning-wait-reads.ts`, `move-read.ts`, `open-questions.ts`, `owner-request-assignment-reads.ts` | Wake policy, matter waits, runtime moves, open agent questions. |
| Reminders & safety | `reminder-reads.ts`, `reminder-ringing.ts`, `reminder-schedule.ts`, `reminder-words.ts`, `assignment-power.ts`, `deleted-content-sessions.ts`, `owner-day.ts` | Reminder schedules/ringing, read-only power checks, deleted-content sessions. |

## Where to start

- Store schema and invariants: `agent-service-schema.ts`.
- Entry point for read-only queries: `agent-service-read.ts` (`readAgentServiceStore`).
- Wake event policy: `wake-policy.ts`.
