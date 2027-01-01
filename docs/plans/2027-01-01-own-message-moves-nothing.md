# His own message takes a draft's place, and nothing moves [IN PROGRESS]

Created: 2027-01-01
Branch: t3/own-message-no-shift
Follows: `2026-12-31-own-message-over-draft.md` (what each screen says, unchanged), #6832 (the every-frame check)

## Goal

The owner, 1 Jan 2027, on "You answered Ben" appearing as the card settles: "exactly the kind of layout shift that's going
to fuck up all of the entire animation. No layout shifts."

From his tap on Send, nothing already on screen moves, in the chat, on the draft's card page and in Life's thread, when it
settles too. iPhone, Mac and Android. The rule is `surfaces.md`, "An action moves nothing already on screen".

## What moves today

Measured on every drawn frame with `FlowTest.nothingMoves` (numbers: Findings).

1. Chat: the draft's bubbles and buttons close as his bubble opens: all above it travels by the difference.
2. Card page: "✓ You answered Ben" is inserted under the title; the draft's view is swapped for another of his own words.
3. Life's thread: the open request becomes a one-row settled one, and the thread glides by the height it gave up.

## The design

One idea: **what he is looking at keeps its room; words cross-fade inside it. The compact, settled form is what he finds
when he comes back.** The card still collapses by itself, where he can't see it happen.

| | While he looks | Next time he comes |
| --- | --- | --- |
| Chat | His bubble stands where the draft's first stood. The rest of the draft's room stays empty under it until something new moves the chat | Tight |
| Card page | His words stand in the bubbles' room from his tap, dimmed while they go. In the buttons' room "Your message takes its place" cross-fades to "✓ You answered Ben" | The line under the title, his message, as today |
| Life's thread | The same, on the open request; a folded one says it in its second line, its pill out of sight in its room | One settled row, as today |
| It did not go | The draft cross-fades back in the same room, on the card and in the thread | |

What still moves, on purpose: his message taller than the draft's whole room opens the difference, as any message he
sends; in the chat, "Not sent" stands with the draft back under it, so the chat makes room for both.

## Changes

Swift (iPhone and Mac)
- `ChatPageSends`: the foot keeps a floor: its height as he taps, held while his message stands in, less its height once the
  page shows it. The floor goes (one glide) when a newer message shows or the page closes. View state, nothing stored.
- `ThreadRequestView` and `CardFullScreenView`: an ask that settles by his own message (`ownMessage`) while its page is in
  front keeps being drawn as it stood open, its end handed to `DraftCard`; let go when the page or tab leaves the front.
- `DraftCard`: while his message takes the draft's place, its words (`ChatSends`, then the card's `ownMessage.words`) over the
  hidden draft, in one room. `DraftAnswerBar.Aside` gains "You answered Ben" with its tick, "Your message may have gone" with its clock.

Kotlin: the same three, in `ChatPageSends`/`ChatPageScreen`, `GroupedThreadRequestRow`, `CardRoute`.

Not changed: what is sent, withdrawn, stored, or read; the words of the settled row and page; the server.

## Proof

- D01 `MS23OwnMessageTakesTheDraftsPlaceTests`: `nothingMoves` in a chat longer than the screen, on the card page and in
  Life's thread, from the tap until settled. Red on today's code, green after.
- D02 The same flow: come back to each place and it is compact, his message there; a failed send gives the draft back with its Send.
- D03 Android: `DraftSendStillTest`'s way, for the foot, the card and the thread row.
- D04 One film on a slow connection, looked at frame by frame. MS21, MS11, MS22, DS1, RP1 still pass.

## Findings

- Baseline, iPhone 1 Jan, on main 45ef30da84 (the sends, chat, card and thread code is the installed build's): in the long chat every message above
  moved 138 pt and the draft's bubbles 62 pt, from 0.24 s after his tap. On the card the bubbles dropped 29 pt and the head
  grew as it settled. In Life's thread the request changed by 202 pt. All three new tests are red, the three older ones pass.
