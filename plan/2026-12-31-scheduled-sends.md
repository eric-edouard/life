# Scheduled sends [IMPLEMENTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/research-scheduled-message-sends
Exposure: Strict (messages sent in the owner's name, later, with nobody watching)

## Goal

The owner, 31 Dec 2026: "Can life schedule send messages?", then, shown three steps (tell Ask Life about recurring
workers, a `sendAt` on cards, a narrow permission for unattended recurring sends): "i want it all".

1. "Send Ana happy birthday tomorrow at 9" is approved now and goes at 9 by code, with no model running then.
2. "Every Friday at 5, summarise X and send it to Marc, no need to ask me" works, for that work and that chat alone.
3. He sees what is scheduled, can cancel, edit or send it now, and hears when one did not go.

## Already there

- Workers wake on a recurring schedule (`set_assignment_wake_conditions` `schedule`, #5765), and since #6835 the main
  session's tool help says so ("a time, once or on a schedule"). Step 1 needs nothing but a check that Ask Life uses it.
- One send path: `answerSubmittedRequest` → `sendOnAnswer`, `via` `connector` (his tap) or `ask` (`sendCardOnHisAsk`).

## A. One message at a set time (`sendAt`)

**Decision: the card is `scheduled`, not answered.** An `answered` line whose send has not begun is voided within
minutes (`withOutcomeOf`, `SEND_STOPPED_BEFORE_HANDOFF`), and holds its chat (`isSendingOf`). So approval writes a new
line, and the `answered` line is written only when it goes.

- `Ask.sendAt` (optional instant, future, at most 365 days, only beside a `draft`; refused with `replacesMessage`,
  `cc` under `sendNow`, or `reviewFiles`). Part of `cardVersion`, so he approves the time he saw.
- New stored line `send-scheduled`: `id`, `at`, `sendAt`, `option`, `draftVersion`, `via` (`connector` | `ask`),
  `answerKey?`. New line `send-unscheduled`: `id`, `at`.
- **Approving a card with a future `sendAt` schedules it.** Same door (`answerSubmittedRequest`, all its checks, in the
  owner-requests turn), it appends `send-scheduled` instead of `answered`. So Send in either app, a notification and
  `sendNow` need no second path. Once `sendAt` has passed unapproved, his Send sends at once, as today.
- `answer_request_for_owner` gains two exclusive fields: `sendAtOnce: true` (his "Send now" on a scheduled card) and
  `unschedule: true` (Cancel: the draft is open again). Owner apps only (`isOwnersApp`).
- Fold: `schedule` on the card, cleared by `answered`, `withdrawn`, `send-unscheduled`, a `not sent:`. New state
  `scheduled` in `stateOf`, before delivery. It is not `open`: no badge, no push, no deadline lapse, holds no chat, is
  in no contest, and is not withdrawn because he wrote in that chat. It stays unsettled (`isSettledOf`) so the poll reads it.
- His hand edit of a scheduled card keeps it scheduled, on the edited draft: they are his own words, in his own app.
  An agent's `revises` never touches one; the main session's, on his words, replaces it and asks again.
- Firing: a tick phase `scheduled_sends` in `TICK_PHASES`, after the guards `agent_changes` and `withdrawn`. For each
  card with `sendAt <= now < sendAt + 2 h`: `sendScheduledCard(id)` (`host/owner-requests/scheduled-sends.ts`) answers
  its stored option through `answerWithResult` with the `via` of its approval. Not awaited by the tick; one in flight
  per card in process, and the `answered` line under the lock makes it once across processes.
- Checked again at firing, in code: draft version, `ask-before-send` set since on that person, chat, matter or
  everything, for `via: "ask"` (a tap of his on that exact card outranks it), host takeover, then every check of `sendOnAnswer`. The chat is always checked for
  someone writing since the ask (`isChatCheckedOf` true for a scheduled send, whatever `sentFrom` said).
- Missed (asleep, off): past 2 h the tick appends one `send-failed` line, `not sent: its time passed before your computer could send it`,
  and nothing late goes out. Never retried.
- **Any scheduled send that ends `not sent:` opens the card and pushes it once**: he is not looking. Success is silent.
- Draft files of a scheduled card are kept until it settles (`sweep` in `draft-files.ts`).

## B. Unattended recurring sends (standing send permission)

**Decision: a standing instruction, not a new store.** It already has his words, history, expiry, Undo and Settings.

- New effect `send-on-schedule` ("Send on schedule without asking"), `about` always `matter:<id>`, with `into`
  `{channel, chat}` (one chat by key) and a required `until` (at most 365 days). One of `SEND_CONTROLS`: a worker can
  neither set nor widen it; the main session quotes his words (`consent` mode: never tapped, never an earlier ask).
- `sendNow` opens to a worker only when every one of these holds, in code, read again at `send-started` (`heldNow`):
  1. a live grant on the assignment's matter names exactly the draft's resolved channel and chat;
  2. the turn was woken by its own time (`until`/`schedule`), never by a message, call or other event, at full power, and
     nothing was steered into it since from outside;
  3. nothing sent yet under that grant in this turn (one message per wake);
  4. a plain new text message: no file, `cc`, edit, reaction, forward or mention;
  5. no `ask-before-send` decides on that chat, person, matter or everything (`effectOf`: a refusal wins);
  6. everything `sendNowProblemOf` already refuses.
  Otherwise the card stays open for his Send with the reason, exactly as `sendNow` does today.
- The answer's `via` is `standing`, with the grant's `ins_…` id. Its one caller is pinned in `imports.test.ts`.
- He hears of each one: the sent card is in his thread with Undo, and Life pushes one quiet line naming who it went to.
- Residual risk, stated in `SECURITY.md`: what the worker reads can influence the words, though only into the one chat
  he named, once per scheduled wake, with him told each time. Everything else waits for his tap.

## Surfaces (iPhone, Mac, Android together)

Existing draft bar and row: before approval the button reads "Schedule" and the time stands under the bubble; once
scheduled "Goes tomorrow at 09:00", with Cancel and Send now. The owner picks the drawing before it is built.
The server ships first: an old client shows Send, which schedules, and the wire's outcome line says so.

### The wire (fixed 31 Dec 2026, so server and apps are built side by side)

- Every read that carries a card (`read_pending_owner_requests`, `fetch("dec_…")`, a chat page's drafts, the thread's row, a
  matter's requests, a closed card) gains two optional instants: `sendAt`, what the asker proposed, on an open card while it is still
  ahead; `scheduledFor`, set while he has approved it and it has not gone (state `scheduled`), with its `cardVersion`.
- A scheduled card stays on its chat page, its card page, its matter and its thread row (item state `scheduled`). It leaves the
  open requests, the badge and pushes.
- The thread's item for one is `isOpen: true`, `state: "scheduled"`, and its `requestForOwner` is the whole open-card projection
  (options, `cardVersion`, draft), as `fetch` gives it: the apps draw Cancel and Send now from it.
- `answer_request_for_owner` on a card whose `sendAt` is ahead answers `scheduledFor` and `send: null`. On a scheduled card it
  takes `sendAtOnce: true` with the outgoing option and `cardVersion` (goes now, same result as Send), or `unschedule: true`
  (the card is open again). Owner apps only.
- A failed one is an ordinary open card with `notSent` and, when someone wrote first, `blockedBy`: `sendAt` is past, so the button is Send.

## Input classes for the guard

His tap in an owner app; his phone's notification or Watch; the main session on this turn's words; the main session on
earlier or tapped words (refused); a worker with a grant on a timed wake; a worker with a grant on a message wake
(refused); a worker with none (refused); a reader, a paired agent, the CLI (refused); a stranger-started read-only turn
(refused). One test each.

## Tests

- State: scheduled is in no open list, badge, contest, push or lapse; restart and refold give the same.
- Fires once: two ticks, two processes, a crash after `answered`.
- Stops: someone wrote, `ask-before-send` added later, edited draft, takeover, slept past 2 h; each opens and pushes once.
- Cancel, Send now, hand edit, main session withdraw; his own unrelated message in the chat does not withdraw it.
- Grants: each of B1 to B6 refused alone; expiry and Undo mid-turn stop it before `send-started`.
- Stored lines: additive (category A); frozen fixtures plus the new lines. An older build cannot read the new kinds:
  check `rollback-shape.ts`.

## Plan review (31 Dec 2026, a8b91e00e9: reshape, folded in)

- Every reader it named handles `scheduled`: the fold's clock boundaries, `readOpenSubmittedRequest`, the answer door's reads,
  `hand-edit.ts`, `ownRevisedOf`, the fetch read, the thread's item state, draft files, a stopped agent's cards (withdrawn, unless he approved it).
- His hand edit appends a fresh `send-scheduled` on the edited draft in the same append.
- Cancel, Send now and firing each run in the owner-requests turn and refuse once an answer stands.
- The failure push ignores `silent`, a hand edit and an earlier push of the same card; ids only through Apple.
- A notification and the Watch offer no one-tap Send on a card with a future `sendAt`: their button could not say when.
- Unattended sends: `cause` is `deadline`, no other event in `turn_input`, no sibling line steered in, one per turn told from
  stored cards, and `ask-before-send` read on its own pair, never against the narrower grant.
- Not taken: holding a scheduled message because he sent another one there through Life. Both are his (`isReplacedBySendOf`).

Owner's picks (31 Dec 2026, "full send it"): design A; a scheduled message is held when someone wrote since.

## Not built

Recurring exact messages without a worker, quiet-hours logic, a scheduled list page, sending while the computer is off,
files in unattended sends. Each falls back to a card or to asking Life.

## Milestones

- [x] Plan review · D01
- [x] Server: sendAt · D02 (#6862)
- [x] Three apps: scheduled state · D03 (#6862)
- [x] Server: standing permission · D04
- [x] Docs, rules, SECURITY, prompts · D05
- [ ] Landed and proved live · D06
