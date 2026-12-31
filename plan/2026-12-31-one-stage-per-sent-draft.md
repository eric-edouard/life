# One stage per sent draft [DRAFTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/one-stage-per-sent-draft
PRs: follows #6832

## Goal

The owner asked for the code behind "I press Send and nothing moves" to be easy for the next agent to change without a
regression. #6832 made it still. The rules are right, but where a sent draft stands is spread over several fields that must
agree, on each platform.

## What is there

A draft he sent stands at the chat's foot until its messages show. On the iPhone and Mac (`ChatSends`) its stage is read
from `activeDrafts`, `answeringDrafts`, `resting`, `rested`, `settledDrafts` and `landedByCard`; views combine them again
(`isAllLanded`, `holdsLine`, `rested != nil`). Android has the same without `resting` and `settledDrafts`. Nothing stops a
draft from being in `activeDrafts` and `rested` at once except the order of the writes.

## Change

1. `ActiveDraftSend` gets one `stage`, and lives in one collection from his tap until it leaves:
   `going` (his tap, until Life confirms it and every message shows), `landed` (all show, its tick stands a beat),
   `rested` (its row's room stays, holding "Sent"). One function moves it on; every reason to move it calls that function.
   `resting` and `rested` go as fields. `settledDrafts` stays: it is about a message's date line, after the send is gone.
2. Views ask the send for its stage, never for the fields behind it.
3. Android gets the same type, names and transitions. Its typed sends also learn how many bubbles went
   (`outgoingConfirmedCount` says 0 today until all went), from the progress it already receives.
4. The stillness check covers three more actions: a draft with a file, a message that arrives while one is sending, and
   typing while one is sending.

5. Two shifts already on main, seen while landing #6832: a long chat's messages move about 180 pt as its whole page
   lands over the read-ahead (`MS17`), and a long answer rests 144 pt over the composer where its test allows 130 (`C24`).
   Cause first, from film, then the fix. Flows that wait for words or a Back button the app no longer has are brought up
   to date.
6. The phone flow runner builds again when the project file is gone: it ran no flow at all and said "0 of 0".

No new layer, no shared state machine across a typed message and a draft: a typed message already has one `Phase`.
`humanizeRefusal` is one Swift function and its Kotlin twin, not a duplicate to merge.

## Out of scope

The server, the wire, anything he sees. A pixel that changes is a bug here.

## Proof

- A Kit test and its Android twin walk every transition, and assert that a send is never in two stages.
- The existing `ChatSends`, `DraftTaps` and `ChatPage` suites pass unchanged except for renamed reads.
- `MS23`, `MS11`, `MS21` and `AT1` flows pass, with the three new actions.
- Each new stillness case is shown to fail on a deliberately moved view.

## Milestones

- [ ] Plan reviewed · P1
- [ ] iPhone and Mac: one stage · P2
- [ ] Android: one stage, bubbles that went · P3
- [ ] Three more actions checked · P4
- [ ] MS17 and C24 still, runner fixed · P5
- [ ] Independent audit clear · P6
