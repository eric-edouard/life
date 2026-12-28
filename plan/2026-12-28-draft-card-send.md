# One calm sequence after a tap, and one place to type [DRAFTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/draft-card-send-plan` (plan only)

## Goal

On a request's page and in the Life chat, the button he taps becomes the progress, then the green check, in place. Nothing
else appears, moves or resizes, then the page goes back. A draft of several messages does the same, and each bubble turns
solid only when that message is sent. He types in one place, the composer. The last line of a request says what it is.

Out of scope, on `t3/request-page-arrival`: the scroll on arrival, the "Draft ready" pill, the gap above the composer.

## Milestones

- [ ] After-tap sequence for every request · A1
- [ ] A draft's messages turn solid one by one · A2
- [ ] "Your words" and every other field in a card go to the composer · A3
- [ ] The matter line says what it is · A4
- [ ] Floating pills leave a card's buttons free · A5

A1 and A3 can each land alone. A2 follows A1. Nothing here changes what is sent, when, or how often.

## What happens today

Measured on an iPhone simulator with made-up data, a fake Life and 0.8 s per server step. "Code" means read, not seen running.

| What he sees | Cause |
| --- | --- |
| All four messages look sent 0.3 s after Send. None is. | `LifeUI/DraftView.swift:62,169`: `isSending` alone makes every bubble solid. `ChatStrip.swift` `isDrafted` also counts a message as sent once it is handed over, or when it may have gone. |
| The page jumps up 84 pt at the tap, sits still for 8.5 s, then drops 55 pt at the end. | The button row and "No reply needed" are removed, later "✓ Sent" and "To … on WhatsApp" are inserted (`DraftView.swift:264-272`). Room is kept only on a matter's page (`DraftAnswerBar.swift` `isHeld`, `context == .matter`). |
| "Your words" is cut in half during the jump. | `PageShell.swift:517-525` clips to the last measured height while the content shrinks. |
| Stopped after 2 of 4: all four solid for 6 s, then two go back to dashed and a red line pushes in. | Same `isSending` rule, then `partlySent`. |
| A plain request that Life checks ("I've paid"): spinner beside the label for 0.2 s, a "Done" block pushes in above, everything drops 57 pt, the button is green while Life still checks, and 4 s later the block's words change. | A new read changes `cardVersion`, which clears `tapped` (`CardFullScreenView.swift:197-199`). The page then draws the card as answered earlier: `endedBlock` (:961) in the header, `picked` (`AskActionsSection.swift:77`) as the green pill. Clearing `tapped` also cancels the return. The fake Life marks the card answered at the tap; a real read during the check takes the same path (code). |
| The button comes back between the tap and the check. | `tapped = nil` when the result leaves the card open (`ThreadActionRequestBody.swift:298-302`), and `ComputerHandoffStatusView` replaces the buttons (`AskActionsSection.swift:106-124`) (code). |
| A text pops in after the tap. | `AnswerOutcome.of` puts "Checking your computer…" or "Looking in your bank…" in the header; `busyLabel` swaps "Sending…" for "Confirming…" (code). |
| The plain large pill is already right. | `PillStyle.swift:28` centres the spinner only when `size == .large`. This is the change he liked. |

**Per-message truth: the server already sends it.** `sendBubbles` (`draft-send-parts.ts:180-261`) sends one at a time, in
order, at least 1 s apart, and reports `handed` then `confirmed {of, part}` for each. The phone already counts them
(`ChatPageSends.confirmedCount`, passed at `DraftCard.swift:251`). No server or contract change.

What `confirmed` proves: the bridge's database holds the message, or iMessage's own store marks it sent. Mail is one message
and is confirmed when Gmail takes it. It never means delivered or read.

## A1. After any tap

| Moment | What changes |
| --- | --- |
| Tap | The tapped button keeps its size, place and colour. Its label fades to a centred spinner. The other answers fade out and keep their room. |
| 5 s with no news from Life | "Still working" appears beside the spinner, inside the same button. A small Send has no room for it, so it goes where the pencil and sparkle were. Any new step resets the 5 s. |
| Confirmed | The same button turns sage with the tick. 1 s later the page goes back. |
| Failed | The label and other answers return where they were. The reason is one line under them. It is the only thing allowed to move the page. |
| May have happened | The button does not come back. "May have gone. Check WhatsApp." stands in the kept room. Never a second Send. |

Rules:

- The check needs Life's final answer to this tap, never a read that says the card is answered.
- `tapped` stays until that answer is final. A new `cardVersion` or read no longer clears it while the action runs or during the 1 s.
- An answer that ends with the card still open (Life looked and saw nothing yet) shows no check: the buttons return with that
  reason under them.
- If a step must happen on his computer, the button says "On your computer" beside the spinner, at once.
- Reopened later, a settled card still shows its header block. Only the live tap stops inserting it.

Delete: `busyLabel` and its two words, the leading spinner in non-large pills, `ComputerHandoffStatusView` in the answer area,
the running cases of `AnswerOutcome.of`, and the "✓ Sent" and "To …" lines. Restore the still-working wait that
`MacSilence`'s comment names but the code lost.

**iPhone and Duo:** `PillStyle`, `AnswerPills`, `AskActionsSection`, `CardFullScreenView`, `ThreadActionRequestBody`.
**Mac:** the same shared views. Return and Space press the focused button once and keep focus on it. On the wide window the page
beside the chat closes and the chat stays put. Hover never changes a running button.
**Android:** `RequestCard.kt` `OptionButton` replaces the pill with a bare spinner and later the whole column with a line of
text (code). It keeps the pill instead. `CardRoute.kt` no longer switches to "already handled" during the 1 s.

**Proof:** state tests for a read arriving mid-action and during the 1 s. One end-to-end flow each for plain, checked,
failed and left-open answers, which records the frames of the matter line and header and fails if either moves before a
failure. Android: the same states in `LifeActionsTest` and one Compose bounds test. Mac: one window run with the keyboard.

## A2. A draft of several messages

Same sequence, and the Send button is the one that spins and turns green.

- A bubble is solid only when `i < confirmed`, or the whole send is `sent`. The cross-fade stays `Motion.undrafted`.
- Handed over but not confirmed stays dashed.
- Stopped in the middle: sent ones stay solid. The others never were. The row returns for the unsent ones through the
  existing remainder card, with "2 of 4 sent. Lena wrote since." under it. A new Send is always his tap.
- The next one may have gone: it stays dashed, no Send, "Message 3 may have gone. Check WhatsApp."
- One message or a mail: one bubble, same sequence.
- Leaving the page: the send continues, as today. Coming back shows the bubbles where they really stand.
- Computer out of reach before the tap: Send stays off, as today; sends are never queued. Lost during a send: the spinner,
  then "Still working", then the existing uncertain wording. No retry.
- Reduce Motion: fades only, and the spinner pulses. VoiceOver: "Sending", then "2 of 4 sent" as it changes, then "Sent". No focus jump.
- Haptics: one at the tap, one at the end. None per message.

Files: `DraftView.swift`, `ChatStrip.swift` (`isDrafted`), `DraftAnswerBar.swift` (`isHeld` everywhere, `progress` deleted).
Android: `AnswerWords.kt:22-28`, `DraftBlock.kt`.
**iPhone, Duo, Mac** share the view; bubbles widen with the Mac's page. **Android** counts confirmed, not handed over.

**Proof:** `ChatStripTests`, `DraftCardTests` and `DraftStripTest.kt` over 0 to 4 confirmed, handed only, stopped and may have
gone. The `DS1` and `MS11` flows check that bubble 3 is dashed while 2 is confirmed. Existing send tests pass unchanged.

## A3. One place to type

An answer that needs his words is an ordinary button, never greyed for missing words.

1. He taps "I called". It stays lit and the composer opens.
2. The bar above the composer says "I called", then "Call the bike shop". The placeholder is "What should Life know?".
3. Send answers that option with his words as `note`. The button then runs A1.

Extend `LifeThread.ReplyTarget` with one case: request, option id, its label and the `cardVersion` he saw. `FieldBar` already
draws the bar. No second mechanism.

- Never a loose ask: while the bar shows, Send goes only to `answer_request_for_owner`. Never a send: the server sends only on the outgoing option picked alone with no words (`submitted-request-state.ts:563`).
- He leaves with ✕, Escape on the Mac, Back, or by tapping another answer. His words stay as the field's draft.
- The card changes meanwhile: the bar closes, his words stay, and nothing is sent. He taps again on the new card.
- Several open requests: one target at a time. A new tap replaces it. The bar always names the request.
- Dictation works as in the composer. While the pendant holds the field, the bar waits, as today.
- Offline: the existing rule for answers applies. It is kept and sent once when Life is back.
- Files on such an answer: the + is hidden, since `note` takes words only.

**iPhone and Duo:** card page and chat, keyboard opens at the tap. **Mac:** the cursor lands in the visible composer, which is
the chat's when the page sits beside it. Return sends, Escape leaves the answer, a second Escape goes back. **Android:** one
target replaces `replyingTo` and `answeringQuestion`, and its bar also shows on card pages.

### Every field outside a composer

| Field | Do |
| --- | --- |
| iOS "Your words" on a card's page (`CardFullScreenView.swift:743`) | Remove. Draft: pencil, sparkle and Ask Life cover it. Other cards: composer |
| iOS "Your words" in the chat (`ThreadActionRequestBody.swift:206`) | Remove, composer |
| Android "Your words" (`RequestCard.kt:638`, chat, card and matter pages) | Remove, composer. Free words go through Ask Life about that card, as on iOS |
| Android editing a draft by hand (`HandEditDraftBar.kt`, in cards and chats) | Move to the composer, as iOS does |
| Android "What should Life change?" (`ChatPageSends.kt`, in the scroll) | Move to the composer, as iOS does |
| Android finding a person in a who-is-this card (`CardExtras.kt:183`) | Move to the composer, as iOS does |
| iOS unsent messages given back (`GivenBackRows.swift`) | Keep, already in the composer |
| Naming a voice, both apps (`VoicesFullScreenContent.swift`, `VoicesPage.kt`) | Keep, a sheet for one value |
| Sign-in, password, code and key forms | Keep, never through Ask Life |
| Search in Messaging, Search, Settings and pickers | Keep |
| Settings, profile and filter values | Keep in this work. They are not in a card or a chat. Any that sit in a scrolling page rather than a sheet are listed for the Settings work, not changed here |

**Proof:** routing tests for the new case: right option and version, card changed, cancelled, offline, two requests, pendant.
A guard test that a target never falls through to `ask_life` or a send. One flow per app. `design-system.test.ts` fails on a
text field in a card file.

## A4. The matter line

It came with #5721 on 25 December as a bare grey name and chevron. Only VoiceOver said "Open matter".

Proposed: **"Part of** Sort out the summer train trip ↗", with the name in the blue every matter link has. Add an optional
lead to `ChatLinkRow` and delete the hand-made row (`CardFullScreenView.swift:647-678`). Android: `QuietLinkRow` in
`CardRoute.kt`. The Mac adds the pointer's highlight. If he prefers none, it moves under ••• on all three.

**Proof:** one flow opens the matter from the line; pictures at the largest text size, both themes, three platforms.

## A5. Floating pills in the Life chat

`ThreadJumpButton` (`RootView.swift:1508`) and `AgentWorkPillSlot` (:1531) are drawn over the thread, so they cover an open
card's answers (code; Android `ThreadScreen.kt:550-572`). While an open card's answers are in that strip, both fade out. They
return once it is clear. Nothing else is laid out again.

The call card in the chat shows its title, one line of what to ask, the number and its answers. The rest is on its page. This
uses the existing shortened form (`ThreadRequestPresentation.swift:228,307`).

**All three:** same rule. On the Mac it is the chat column, whatever page sits beside it. Another lane edits these pills:
agree on the order before starting.

**Proof:** a test of the overlap rule, one flow that taps "No answer" with both pills due, and the pills' return on scroll.

## Approval

Decided by his own words, no approval needed: the in-place sequence with nothing else moving, the check only when confirmed,
bubbles one by one, "Your words" gone, typing only in the composer, a reply bar that names what he answers.

New, to approve:

1. "Still working" after 5 s, and "On your computer" for a step there, inside the button.
2. The small Send turns into a tick with no word.
3. The unsent messages offered again in the same place, reason under the row.
4. The bar and placeholder: "I called", "Call the bike shop", "What should Life know?".
5. "Part of …" on the matter line.
6. The pills fade while a card's answers are under them.
7. The call card in the chat cut to one line.

Open question, with a default: keep the matter line, labelled, or move it to •••? Default: keep it, labelled.

## Not seen running

Android and the Mac window (code and drawings only), a send while the computer goes out of reach, leaving during a send, the
computer handoff block, and the pills on top of the buttons. Each needs a before capture in its PR.
