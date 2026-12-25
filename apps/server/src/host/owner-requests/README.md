# host/owner-requests/

Reference: what runs on the host around an owner request — executing the effects of the owner's answer, pushing cards, undoing answers, and handling host-only checks.

Memory owns the request log and card state (`memory/owner-requests/` and `memory/needs-owner/`); this folder owns the side effects on the owner's computer and devices.

## What lives here

| File | What it does |
| --- | --- |
| `answer-result.ts` | Executes the side effects of an owner's answer (sends, calendar adds, to-do updates, agent wakes) and reconciles the outcome. |
| `answer-result-view.ts` | Formats an answer outcome for the UI and thread. |
| `answer-undo.ts` | Undoes a reversible answer (e.g. unsending a draft or reopening a card) within the undo window. |
| `send-on-his-ask.ts` | Handles immediate send when the owner explicitly asks to send in the main session (`sendNow`). |
| `draft-files.ts` | Resolves and stages attachment files for outgoing drafts. |
| `done-seen.ts` | Detects when an open request's underlying step was already completed externally and records `done-seen`. |
| `owner-request-event-calendar.ts` | Adds an approved event card to the owner's calendar. |
| `owner-request-push.ts` | Sends push notifications for newly delivered or actionable owner requests. |
| `owner-state.ts` | Tracks the owner's current host-side state for notification/delivery timing. |
| `face-id-check.ts` | Coordinates inline Face ID / Touch ID confirmation for privileged asks. |
| `unlock-host-ask.ts` | Handles remote Mac unlock requests over the Mac link. |
| `yesterday-notifications.ts` | Builds and sends the yesterday notification summary. |
| `yesterday-at-levels.ts` | Computes yesterday's notification counts across notification levels. |

## Where to start

- What happens when the owner taps an option on a card: `answer-result.ts` → `answer-result-view.ts`.
- Undoing an answer: `answer-undo.ts`.
- Pushing a card to the owner's phone: `owner-request-push.ts`.
- Send and action invariants: `.claude/rules/acts-and-sends.md`.
