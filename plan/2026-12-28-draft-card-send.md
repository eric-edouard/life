# One calm sequence after a tap, and one place to type [READY]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/draft-card-send-plan` (plan only)
Status: plan review cleared A1 + A2, A3, A4 and A5. The owner approved it on 28 December with two
changes, both folded in: where the matter line sits (A4), and more room above the button (A1). See Approval.

## Goal

On a request's page and in the Life chat, the button he taps becomes the progress, then the green check, in place. Nothing
else appears, moves or resizes, then the page goes back. A draft of several messages does the same, and each bubble turns
solid only when that message is sent. He types in one place, the composer. The last line of a request says what it is.

Out of scope, on `t3/request-page-arrival`: the scroll on arrival, the "Draft ready" pill, the gap above the composer.

## Milestones

- [ ] After-tap sequence, and a draft's messages turn solid one by one · A1 + A2
- [ ] "Your words" and every other field in a card go to the composer · A3
- [ ] The matter line says what it is, under the title · A4
- [ ] Floating pills leave a card's buttons free · A5

A1 and A2 are one PR. A3, A4 and A5 are one PR each. All start after `t3/keep-phone-pairing` lands: it touches the same
Android files, `LifeThread` and `RootView`. Agree the order with `t3/request-page-arrival` (same page, same pills) and
`t3/mic-starts-at-once` (same composer) first. Nothing here changes what is sent, or how often.

## What happens today

Measured on an iPhone simulator with made-up data, a fake Life and 0.8 s per server step. "Code" means read, not seen running.

| What he sees | Cause |
| --- | --- |
| All four messages look sent 0.3 s after Send. None is. | `LifeUI/DraftView.swift:62,169`: `isSending` alone makes every bubble solid. `ChatStrip.swift` `isDrafted` also counts a message as sent once it is handed over, or when it may have gone. |
| The page jumps up 84 pt at the tap, sits still for 8.5 s, then drops 55 pt at the end. | The button row and "No reply needed" are removed, later "✓ Sent" and "To … on WhatsApp" are inserted (`DraftView.swift:264-272`). Room is kept only on a matter's page (`DraftAnswerBar.swift` `isHeld`, `context == .matter`). |
| "Your words" is cut in half during the jump. | `PageShell.swift:517-525` clips to the last measured height while the content shrinks. |
| Stopped after 2 of 4: all four solid for 6 s, then two go back to dashed and a red line pushes in. | Same `isSending` rule, then `partlySent`. |
| A plain request that Life checks ("I've paid"): spinner beside the label for 0.2 s, a "Done" block pushes in above, everything drops 57 pt, the button is green while Life still checks, and 4 s later the block's words change. | A new read changes `cardVersion`, which clears `tapped` (`CardFullScreenView.swift:197-199`). The page then draws the card as answered earlier: `endedBlock` (:961) in the header, `picked` (`AskActionsSection.swift:77`) as the green pill. Clearing `tapped` also cancels the return. The fake Life marks the card answered at the tap; a real read during the check takes the same path (code). |
| A slow send says "May have gone" while it is still going, and its later confirmations are dropped. | The phone gives up after 15 s without a byte (`MCPClient.actionIdleTimeoutSeconds`), or 20 s without a step (`MacSilence.noAnswerAfter`, `ActionBook.endIfSilent`). `ActionRuns.perform` then skips every later event. The server's 2 s heartbeat covers `ask_life` alone (`mcp-tool.ts:752`). A mail may take over 2 minutes (`gmail-send.ts:195`), iMessage longer with files (`imessage-app.ts:289`). Android is the same (code). |
| The button comes back between the tap and the check. | `tapped = nil` when the result leaves the card open (`ThreadActionRequestBody.swift:298-302`), and `ComputerHandoffStatusView` replaces the buttons (`AskActionsSection.swift:106-124`) (code). |
| A text pops in after the tap. | `AnswerOutcome.of` puts "Checking your computer…" or "Looking in your bank…" in the header; `busyLabel` swaps "Sending…" for "Confirming…" (code). |
| The plain large pill is already right. | `PillStyle.swift:28` centres the spinner only when `size == .large`. This is the change he liked. |

**Per-message truth: the server already sends it.** `sendBubbles` (`draft-send-parts.ts:180-261`) sends one at a time, in
order, at least 1 s apart, and reports `handed` then `confirmed {of, part}` for each. The phone already counts them
(`ChatPageSends.confirmedCount`, passed at `DraftCard.swift:251`). No contract change.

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

**Room above the button.** On a request's page with no draft, the gap between the description and the first answer grows:

| | Before | After |
| --- | --- | --- |
| iPhone, Duo folded or upright, Mac | `Metrics.Spacing.l` (16 pt), `PageShell`'s stack spacing | `Metrics.Spacing.xl` (24 pt) |
| Android | 10 dp, `RequestCard`'s column spacing | 24 dp, the same step |

It is the gap at rest, and it stays the same while running, at "Still working", at the check, after a failure and when it may
have happened. `PageShell` takes it as one value, since its scroll restore uses the same number (`PageShell.swift:174,291,325`).
On the Duo opened flat the answers start their own pane, so nothing changes there. A draft keeps its gap between the last
message and Send, and cards in the chat keep theirs.

**What ends the wait, for every answer.** Silence only shows "Still working". Three things end it:

- The connection is lost: the stream is cut, or 15 s pass without a byte, the limit the phone already has. For silence to
  mean lost and not slow, the server's 2 s heartbeat also covers `answer_request_for_owner`. This is the one server line in
  this plan. Both apps already ignore a heartbeat, since it carries no step.
- The server's own limit passes: `limitSeconds` in its plan, counted from the plan's arrival.
- No plan came within 20 s.

A send then follows `DraftDelivery`'s existing rule, the same for a cut and for 15 s of silence: "May have gone". Any answer
that acts once outside Life (a send, a calendar add) is not offered again when it may have happened. Any other answer
returns with its reason.

While its call is open, the attempt still holds the card, so no other answer can start on it. A late `confirmed` or final
result of that attempt is applied, and the bubbles and button turn.

Rules:

- **Which answer is running** comes from the request (`runs.runningAnswer(on:)`), not from the local tap. A send started from
  a notification, a widget or the Watch shows the same sequence. Today no iOS view reads it.
- **The check belongs to this tap.** The tap clears an ended state on that card. Only a success of the action this tap
  started counts, never an old one (an Undo) and never a read that says the card is answered.
- The running answer stays shown until it ends and through the 1 s. A new `cardVersion` or read no longer clears it.
- An answer that ends with the card still open (Life looked and saw nothing yet) shows no check: the buttons return with that
  reason under them.
- If a step must happen on his computer, the button says "On your computer" beside the spinner, at once.
- Reopened later, a settled card still shows its header block, and a stored computer step still shows its result and next step.

Delete: `busyLabel` and its two words, the leading spinner in non-large pills, the running case of `ComputerHandoffStatusView`
in the answer area, the running cases of `AnswerOutcome.of`, and the "✓ Sent" and "To …" lines. In the same PR, update the
older picks in the `life-ui-ux-design` skill: "Sending…", "Confirming…", "✓ Sent", the 2 s return, "Sending: no buttons".
`docs/product.md:339` too.

**iPhone and Duo:** `PillStyle`, `AnswerPills`, `AskActionsSection`, `CardFullScreenView`, `ThreadActionRequestBody`,
`ActionBook`, `ActionRuns`.
**Mac:** the same shared views. Return and Space press the focused button once and keep focus on it. On the wide window the page
beside the chat closes and the chat stays put. Hover never changes a running button.
**Android:** `RequestCard.kt` `OptionButton` replaces the pill with a bare spinner and later the whole column with a line of
text (code). It keeps the pill instead. `CardRoute.kt` no longer switches to "already handled" during the 1 s. Both return
delays go from 1.2 s to 1 s. The same `ActionBook` and `ActionRuns` rule.

## A2. A draft of several messages

Same sequence, and the Send button is the one that spins and turns green.

- A bubble is solid only when `i < confirmed`, or the whole send is `sent`. Handed over but not confirmed stays dashed. The
  cross-fade stays `Motion.undrafted`.
- All messages confirmed is final: the button turns green without waiting for the last reply.
- **Confirmed messages stay solid however it ends**, uncertain included. Every end state carries the count. Today both apps
  lose it when the connection drops (`ChatPageSends.confirmedCount`, Android `MayHaveGone`).
- Stopped in the middle: the page keeps drawing the first card's sent bubbles. The row returns for the unsent ones, with
  "2 of 4 sent. Lena wrote since." under it. Send then answers `stopped.remainder` with `remainderCardVersion`, as
  `ChatSends.tryAgain` does (`ChatSends.swift:348`). It is always his tap.
- The next one may have gone: it stays dashed, no Send, "Message 3 may have gone. Check WhatsApp."
- One message or a mail: one bubble, same sequence.
- Leaving the page: the send continues, as today, and coming back shows where each bubble stands.
- After a relaunch or on another device: nothing is claimed per message. The bubbles stay dashed and the button busy until
  the final answer. If the computer goes out of reach, the busy button ends as "May have gone", with no Send. No server
  change for this.
- Computer out of reach before the tap: Send stays off, as today; sends are never queued.
- Messaging's own chat page keeps its layout of 23 December. It shares the view, so only the truth rule applies there:
  dashed until confirmed.
- Reduce Motion: fades only, and the spinner pulses. VoiceOver: "Sending", then "2 of 4 sent" as it changes, then "Sent". No focus jump.
- Haptics: one at the tap, one at the end. None per message.

Files: `DraftView.swift`, `ChatStrip.swift` (`DraftDelivery`), `ChatPageSends.swift`, `DraftAnswerBar.swift` (`isHeld`
everywhere, `progress` deleted). Android: `AnswerWords.kt`, `DraftBlock.kt`.

**Proof for A1 and A2.** Each test must fail on today's code:

- `DraftView` drawn with a send running and 2 of 4 confirmed: 3 and 4 are dashed. The main fault is in this view, so
  `ChatStripTests` alone would miss it. `DraftStripTest.kt` and a Compose test do the same on Android.
- Over 20 s of silence, then `confirmed`: "Still working", then solid and green. Also: past the limit, then `confirmed`; a second
  answer refused meanwhile; 15 s without a byte; a stream cut midway. Server: the heartbeat test in `mcp-progress.test.ts` for this tool.
- A calendar add silent for 25 s with heartbeats, then success: "Still working", then the check, never offered again.
- A relaunched page with a busy button, then the computer out of reach: the button ends, no Send.
- 2 of 4 confirmed, then the connection is lost: two stay solid, no Send.
- A send started outside the page shows the sequence.
- An old success (Undo), then an answer that first asks for Face ID: no check until its own success.
- After a stop, Send carries the remainder's ref and version.
- A read during the action and during the 1 s moves nothing.
- The gap above the first answer is 24 pt (24 dp on Android) and identical at rest, running, "Still working", green, failed
  and uncertain. The button's frame does not change between them.
- One flow each for plain, checked, failed and left-open answers records the frames of the matter line and header, and fails if
  either moves before a failure. `DS1` and `MS11` check bubble 3 is dashed while 2 is confirmed. Android: one Compose bounds
  test. Mac: one window run with the keyboard. The old tests that expect an end after 20 s of silence change: only a missing plan ends there.

## A3. One place to type

An answer that needs his words is an ordinary button, never greyed for missing words.

1. He taps "I called". It stays lit and the composer opens.
2. The bar above the composer says "I called", then "Call the bike shop". The placeholder is "What should Life know?".
3. Send answers that option with his words as `note`. The button then runs A1.

Extend the `draftEdit` path the composer already has (`RootView.swift:1248`), which works on card pages and in the chat. Add one
kind: request, option id or none, label, and the `cardVersion` he saw. Not `ReplyTarget`, which shows only in the chat.

- **An ordinary answer:** option, note and version go through `answerTapped`, with the ordinary offline rule. It is never a
  draft change. It can never become a send: the server sends only on the outgoing option picked alone with no words
  (`actOf`, `submitted-request-state.ts:607`).
- **Never a loose ask:** while the bar shows, Send goes only to that answer. Queue and the + for files are off.
- **The card changes:** the bar closes and nothing is sent. A draft edit follows the new version (`draftShown`,
  `ThreadRequests.swift:267`); this kind never does.
- **His words on ✕, Escape, Back, another answer or a changed card:** set aside with that card and option, and back in the
  composer when he taps that answer again. They are kept while the app runs and never left in the plain field, where Send
  would ask Life. What he had typed there before comes back.
- **Free words to an agent's question:** a target with no option, on both apps. Android has it as a field in the card
  (`CardRules.kt:183-198`). On iOS words typed on that page go to Life as a new message about the card, not as the answer.
  Both get a last quiet answer, "Something else", the words questions in the chat already use. Only on an agent's question
  with no draft: never on Life's own (`isLifesOwn`, `RequestForOwner.swift:697`), sign-in, administrator or Face ID cards.
  The button has a local id, like `donePicks`. A running answer with a note and no option maps to it, so it spins and
  turns green.
- Several open requests: one target at a time. A new tap replaces it. The bar always names the request.
- Dictation works as in the composer. While the pendant holds the field, the bar waits, as today.

**Fix inside this PR:** today's question bar has the same leak. `queueSend` (`RootView.swift:1316`) ignores the question, so
words queued under "Your answer" become a loose ask. Queue goes off there too. Android has no Queue in its composer.

**iPhone and Duo:** card page and chat, keyboard opens at the tap. **Mac:** the cursor lands in the visible composer, which is
the chat's when the page sits beside it. Return sends, Escape leaves the answer, a second Escape goes back. **Android:** the
same kind in its composer, shown on card pages too.

### Every field outside a composer

| Field | Do |
| --- | --- |
| iOS "Your words" on a card's page (`CardFullScreenView.swift:743`) | Remove. Draft: pencil, sparkle and Ask Life cover it. Other cards: composer |
| iOS "Your words" in the chat (`ThreadActionRequestBody.swift:206`) | Remove, composer |
| Android "Your words" (`RequestCard.kt:638`, chat, card and matter pages) | Remove, composer. Free words to an agent's question: "Something else" |
| Android editing a draft by hand (`HandEditDraftBar.kt`, in cards and chats) | Move to the composer, as iOS does |
| Android "What should Life change?" (`ChatPageSends.kt`, in the scroll) | Move to the composer, as iOS does |
| Android finding a person in a who-is-this card (`CardExtras.kt:183`) | Move to the composer, as iOS does |
| iOS unsent messages given back (`GivenBackRows.swift`) | Keep, already in the composer |
| Naming a voice, both apps (`VoicesFullScreenContent.swift`, `VoicesPage.kt`) | Keep, a sheet for one value |
| Sign-in, password, code and key forms | Keep, never through Ask Life |
| Search in Messaging, Search, Settings and pickers | Keep |
| Settings, profile and filter values | Keep in this work. They are not in a card or a chat. Any that sit in a scrolling page rather than a sheet are listed for the Settings work, not changed here |

**Proof:** routing tests for the new kind: right option and version, no option, card changed, ✕ and back, offline, two requests,
pendant. "Something else" is absent on each excluded kind; on an agent's question the request has `options: []`, the note and
the version he saw, and that button runs A1. A guard test that Send, Queue, files and an open page never reach `ask_life` or a send while the bar shows, and that
Queue is off under a question. One flow per app. `design-system.test.ts` fails on a text field in a card file: `TextField`,
`Field(` and `DictationField(`, except sign-in and the voice sheets.

## A4. The matter line

It came with #5721 on 25 December as a bare grey name and chevron at the bottom. Only VoiceOver said "Open matter".

**"Part of** Sort out the summer train trip ↗" goes directly under the request's title, above where it stands, the settled
block and the description. It is gone from the bottom. Same place on iPhone, Mac and Android; on the Duo opened flat it is in
the left pane, with the title.

- **Look:** "Part of" in `Palette.muted`, the name and ↗ in `Palette.ai`, both `.body15`. No icon before it. The gap to the
  title is `Metrics.Spacing.xs` plus the row's own `xs`, 8 pt in all. What follows keeps its gap. Android: 15 sp, `brand.muted`
  and `brand.ai`, 8 dp.
- **Tap:** opens the matter with the same zoom, as today. The tap area is 44 pt (48 dp) without adding visible room. The Mac
  adds the pointer's highlight. VoiceOver and TalkBack: "Part of", the whole name, a button.
- **No matter:** no line and no gap. The page looks as it does today without one.
- **A matter with no name yet:** "Part of a matter ↗", in place of today's fallback "Matter".
- **Long names:** the title wraps in full, as today. The line below reads as one sentence, wraps to two lines at most, then
  ends in "…". At accessibility text sizes it wraps in full. Neither shortens the other.

`ChatLinkRow` takes an optional lead, which replaces its icon and uses the smaller type. `AskHeader` draws it, and the
hand-made row goes (`CardFullScreenView.swift:647-678`). Android: `RequestCard` gets a slot under its title, filled by
`CardRoute.kt` alone, and the `QuietLinkRow` there goes (`:276`). Its "Already handled" and "Draft discarded" pages show no
title, so the line sits under that notice. The skill's "one quiet row" pick gets the new wording and place.

**Proof:** a test that the line is the first thing under the title and appears once; one that a request with no matter has the
same layout as before. One flow per app opens the matter from the line and comes back. A long title with a long matter name
wraps as above.

## A5. Floating pills in the Life chat

`ThreadJumpButton` (`RootView.swift:1508`) and `AgentWorkPillSlot` (:1531) are drawn over the thread, so they cover an open
card's answers (code; Android `ThreadScreen.kt:550-572`). While an open card's answers are in that strip, both fade out. They
return once it is clear. A faded pill takes no taps. The live
"Hey Life" row never fades. Nothing else is laid out again.

The call card in the chat shows its title, one line of what to ask, the number and its answers. The rest is on its page. This
uses the existing shortened form (`ThreadRequestPresentation.swift:228,307`). Android: an empty `context` draws no empty
column (`RequestCard.kt:218`).

**All three:** same rule. On the Mac it is the chat column, whatever page sits beside it. Another lane edits these pills:
agree on the order first.

**Proof:** a test of the overlap rule, one flow that taps "No answer" with both pills due, and the pills' return on scroll.

## Approval

Decided by his own words, no approval needed: the in-place sequence with nothing else moving, the check only when confirmed,
bubbles one by one, "Your words" gone, typing only in the composer, a reply bar that names what he answers.

**Approved by the owner on 28 December**, from the running demo: "Let's go with that and my small changes. No need for new
proposals."

1. "Still working" after 5 s, and "On your computer" for a step there, inside the button. His change: more room between the
   description and the button (A1).
2. The small Send turns into a tick with no word.
3. The unsent messages offered again in the same place, reason under the row.
4. The bar and placeholder: "I called", "Call the bike shop", "What should Life know?".
5. "Part of …" on the matter line. His change: at the top, directly under the title (A4). It does not move to •••.
6. The pills fade while a card's answers are under them.
7. The call card in the chat cut to one line.
8. "Something else" as the last quiet answer on an agent's question.

Nothing is left to approve.

## Screenshots to take

From the built app with made-up data, on iPhone, Mac and Android, light and dark:

- A plain request at rest, at "Still working" and green: the same 24 pt above the button in all three.
- "Part of …" under the title: a plain request, a draft, and a request with no matter.
- A long title with a long matter name, at the normal and the largest text size. Also on the Duo opened flat.
- Four messages with two confirmed, and stopped after two.
- An answer that needs his words, with the bar above the composer.
- A call card in the chat, with the pills gone from over its answers.

## Not seen running

Android and the Mac window (code and drawings only), a send while the computer goes out of reach, leaving during a send, the
computer handoff block, and the pills on top of the buttons. Each needs a before capture in its PR.
