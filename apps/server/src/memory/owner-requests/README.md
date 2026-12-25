# memory/owner-requests/

Reference: the owner-request record — its append-only log (`requests-for-owner.jsonl`), folded card state, drafts, lock and send path.

## What lives here

| Area | Key files |
| --- | --- |
| Public doors | `requests-for-owner.ts` (order, model types, re-exports for external callers), `submitted-requests.ts` (read/write entry points), `defer-owner-request.ts` (snooze/deferrals and version/text helpers). |
| Log, index & fold | `submitted-request-events.ts` (schemas and `OWNER_REQUESTS` path), `owner-request-store.ts` (SQLite index over `requests-for-owner.jsonl`), `submitted-request-state.ts` (folds events into `SubmittedRequestForOwner` state), `submitted-request-windows.ts` (lapsed/settled windows). |
| Lock & version | `owner-requests-lock.ts` (`inOwnerRequestsTurn` — the one short lock guarding check-then-write on a card), `owner-request-version.ts` (stale-revision checks), `owner-request-problems.ts` (refusal/problem shapes). |
| Delivery & gate | `owner-request-delivery.ts` (pure delivery/visibility rules: `deliveryOf`, `isVisibleToOwner`), `record-delivered.ts` (writes `delivered` verdicts), `gate-verdict.ts` (verdict shapes). |
| Drafts & sends | `draft-ask.ts` (building and validating draft asks), `draft-contest.ts` (per-chat send contestation), `draft-send.ts` and `draft-send-parts.ts` (executing approved sends beside the card's lock and version check), `owner-request-send.ts` (in-turn send and outcome appends), `send-outcome.ts`, `sent-drafts.ts`, `send-files.ts`, `draft-unsend.ts`, `draft-visibility.ts`, `edit-original.ts`. |
| Submission & lifecycle | `request-submission.ts`, `owner-request-add.ts`, `owner-request-after-answer.ts`, `owner-request-actions.ts`, `owner-request-pages.ts`, `owner-request-preview.ts`, `owner-request-text.ts`, `later-time.ts`, `answer-owner-request-helpers.ts`, `payment-slip.ts`, `fix-owner-requests.ts`, `sign-in-refusals.ts`, `ask-visual-cache.ts`, `ask-visual-backfill.ts`. |

## Where to start

- Card event schemas and folded state: `submitted-request-events.ts` → `submitted-request-state.ts`.
- Check-then-write card lock: `owner-requests-lock.ts` (must wrap any answer, send, or background verdict check).
- Sending an approved draft: `draft-send.ts` and `owner-request-send.ts` (kept beside the lock; never bypass or retry a send).
- Who may write `requests-for-owner.jsonl`: `.claude/rules/memory.md` and `.claude/rules/acts-and-sends.md`.
