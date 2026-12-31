# One stage per sent draft [IMPLEMENTING]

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

1. `ActiveDraftSend` gets one `stage`, and lives in one collection from his tap until it leaves. The fields `resting` and
   `rested` go. The stage says only how it stands in for its messages. How the send ended stays `DraftDelivery`'s, and
   `answeringDrafts` stays the fence on a card Life is still answering (it also covers files, reactions, changes to a draft
   and sends from other pages, which never stand in).

   | From | To | When |
   | --- | --- | --- |
   | (none) | `going` | He sends a draft of words from the chat's page. Any `rested` one leaves. |
   | `going` | (none) | It did not go, or only partly: Life's card says so. |
   | `going` | `landed` | Every message shows and Life no longer answers it. One that may have gone waits here. |
   | `landed` | `going` | A message of it is no longer shown. |
   | `landed` | `rested` | A beat later, and its last message is the chat's last. |
   | `landed` | (none) | A beat later, with something under it. |
   | `rested` | (none) | A newer message, another draft or send, someone typing, or he leaves the page. |
   | `going`, `landed` | (none) | He leaves the page or reach is lost, unless Life still answers it. |

2. `activeDraft(_:)` and `activeDrafts` never give a rested one; `holdsLine` counts all three stages.
3. Android gets the same collection and rules. Compose counts the beat there, so it has no `landed`: `isRested` says it all.

No new stillness case: a message that arrives while a draft goes moves the chat on purpose, and the unit tests cover what
stands then.

`settledDrafts` stays: it is about a message's date line, after the send is gone. No shared state machine for a typed
message and a draft: a typed message already has one `Phase`. `humanizeRefusal` is one Swift function and its Kotlin twin,
not a duplicate to merge.

## Out of scope

The server, the wire, anything he sees: a pixel that changes is a bug here. In PRs of their own: Android's count of the
bubbles of a typed set that went, the two shifts already on main (`MS17`, `C24`), and the flow runner that ran nothing.

## Proof

- A Kit test and its Android twin walk every transition, and that a rested remainder leaves the caption to its last
  message, and that a rested send is never given as an active one.
- The existing `ChatSends`, `DraftTaps` and `ChatPage` suites pass unchanged except for renamed reads.
- `MS23`, `MS11`, `MS21` and `AT1` flows pass.

## Milestones

- [x] Plan reviewed · P1
- [x] iPhone and Mac: one stage · P2
- [x] Android: one collection · P3
- [ ] Independent audit clear · P4
