# His own message takes a draft's place, and nothing moves [DONE]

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

"While he looks" is one fact, held in one place: Life's thread, a card or a matter is in front and the app is not in the
background. It ends 0.6 s after he leaves for another page or tab, at once as the app leaves. Going from the thread to the
card or its matter keeps it.

What still moves, on purpose: his message taller than the draft's whole room opens the difference, as any message he
sends; in the chat, "Not sent" stands with the draft back under it, so the chat makes room for both.

## Changes

The thread's store (`ThreadRequests`, `ThreadModel`)
- Keeps each open draft as last read. When one closes with his own message while he looks, `ask(ref)` / `shownPage` still
  gives the open item, whole, so its row, card and matter draw as they did; `replacedInView` says how it ended. Nothing
  answers or edits it meanwhile. A matter's list keeps the row's place (`withReplacedInView`).
- `ChatSends.replaced` carries his words, until Life's thread has read the end too: the draft never flashes back between
  the chat's read and the thread's.

The card (`DraftCard`, `DraftView`, `DraftAnswerBar.Aside`; `RequestCard`, `DraftBlock`, `DraftAside`)
- His words over the hidden draft in one room, dimmed while they go. The line in the buttons' room cross-fades. A folded
  row says it in its second line's room, its pill out of sight in its own.

The chat (`DraftRoom`, `ChatSends.keepsDraftRoom`)
- The foot keeps its height at his tap. His bubble stands at its top, and each message of his, standing or landed, takes
  from that room, so what is left never changes as they land. Given back in one glide when someone writes or types, or out
  of sight when he leaves.
- The line under his message before it ("Read") fades and keeps its place until then.

Not changed: what is sent, withdrawn, stored, or read; the words of the settled row and page; the server.

## Proof

- D01 `MS23OwnMessageTakesTheDraftsPlaceTests`: `nothingMoves` in a chat longer than the screen, on the card page and in
  Life's thread, from the tap until settled. Red on today's code, green after.
- D02 The same flow: come back to each place and it is compact, his message there; a failed send gives the draft back with its Send.
- D03 Android: `OwnMessageStillTest` (the foot, the card), `ThreadModelTest` and `ChatSendsTest` (what each read shows).
- D04 One film on a slow connection, looked at frame by frame. MS21, MS11, MS22, DS1, RP1 still pass.

## Findings

- Baseline, iPhone 1 Jan, on main 45ef30da84 (the sends, chat, card and thread code is the installed build's): in the long chat every message above
  moved 138 pt and the draft's bubbles 62 pt, from 0.24 s after his tap. On the card the bubbles dropped 29 pt and the head
  grew as it settled. In Life's thread the request changed by 202 pt. All three new tests are red, the three older ones pass.

- Plan review (1 Jan): reshape, folded in above: the whole item stands, its matter page too; what "looking" means and when it
  ends; later messages take from the room. Left as is: a person's page where only one of two networks' drafts is replaced, and
  a draft known only from a matter's read, close as before.
- Not this change: a draft sent from Life's thread itself also folds its card in view.
- Found on the way: a chat opened on the few messages it holds, then read whole, kept its "oldest drawn" at one of those
  few, so every message that landed took one off the top and the chat hopped by its height (38 pt). It is held again as
  older messages come in.
- After, same flow: 0 pt for everything on screen in the long chat, from his tap to past his message landing (6.2 s).
- Landed 1 Jan as #6914 (583ca3cdec). All 6 flows pass, 3 of them on every drawn frame; the film of the card was looked through. MS21, MS11, MS22, DS1 and RP1 pass.
