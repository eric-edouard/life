# agent-service/main-session/

Life's main session loop: prompt construction, turn execution, steering, thread entries/pushes, spoken/told asks, reminders, live activities, and plugin chat.

## What lives here

| Area | Key files |
| --- | --- |
| Turn loop & state | `main-session.ts`, `main-session-run.ts`, `main-session-turn-state.ts`, `main-session-steer.ts`, `main-session-fresh.ts`, `main-turn-end.ts`, `main-session-health.ts`, `host-updated-state.ts`, `host-updated-turn.ts`. |
| Prompts & context | `main-session-prompt.ts`, `main-session-situation.ts`, `main-session-open-items.ts`, `main-session-requests.ts`, `main-session-screen.ts`, `main-session-digest.ts`, `main-session-lines.ts`, `main-session-handed-work.ts`, `main-questions.ts`, `first-message-on-open.ts`. |
| Thread, pushes & live activities | `thread-entries.ts`, `thread-deletions.ts`, `thread-pushes.ts`, `live-activities.ts`, `live-voice-exchange.ts`, `tell-now.ts`. |
| Asks, answers & reminders | `ask-registry.ts`, `wake-intake.ts`, `spoken-and-told-ask-intake.ts`, `spoken-evidence.ts`, `stored-ask-answers.ts`, `follow-up-answers.ts`, `message-answers.ts`, `matter-list-answer.ts`, `handed-work-results.ts`, `reminders.ts`, `reminder-state.ts`, `change-reminder.ts`, `settle-reminder.ts`. |
| Plugin chat | `plugin-chat.ts`, `plugin-chat-lifecycle.ts`, `plugin-chat-http.ts`, `plugin-chat-messages.ts`, `plugin-chat-record.ts`, `plugin-chat-turn.ts`. |

## Where to start

- Main session entry and turn execution: `main-session.ts` → `main-session-run.ts`.
- Building what the model sees each turn: `main-session-prompt.ts`, `main-session-situation.ts`.
- Incoming spoken/told asks and wake routing: `wake-intake.ts` and `spoken-and-told-ask-intake.ts`.
- Reminders and follow-ups: `reminders.ts`, `change-reminder.ts`, `settle-reminder.ts`.
