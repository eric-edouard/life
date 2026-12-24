# Android parity: the work orders [BUILDING]

Reference: every piece of work left, in order, each sized for one builder and one PR. How to do one is in
[Finishing Android parity](finish.md): read it first. How they are handed out is in [Coordinating and reviewing](coordinate.md). Row ids point into the three inventories beside this page. Swift paths leave out
`apps/ios/`; `K/` is `Kit/Sources/`. Kotlin paths leave out `apps/android/app/src/main/kotlin/com/ericedouard/life/`.

An order gives the outcome, where to look, and the rules most easily missed or most costly to break. **It never lists every rule:** the Swift code, its callers and its tests are the specification, and where they
disagree with an order, they win. Where it says **Decided**, don't reopen it.

**Risk:** *strict* needs the independent strict review. *Device* stays unproven until a real phone shows it.

## State

Only the coordinator edits this table.

| Order | Title | After | Risk | State |
| --- | --- | --- | --- | --- |
| F1 | One green main, true rows, short notes | | | done |
| F2 | A day on a real phone | F1 | device | todo |
| F3 | Drafts: two honest endings | #5131 | strict | done (#5346) |
| M1 | Photos, videos, GIFs and stickers in a chat | F1 | | done (#5350) |
| M2 | Voice notes and documents in a chat | M1 | | todo |
| M3 | Sending in a chat: wire, composer and the door | F1 #5124 #5131 | strict | done (#5368) |
| M3b | Sending in a chat: the queue | M3 | strict | in progress |
| M3c | Sending one of Life's drafts from its chat | M3b F3 | strict | todo |
| M4 | Writing in a chat | M3b | strict, device | todo |
| M5 | React, reply, edit, unsend, forward | M4 | strict | todo |
| M6 | Files in a chat, and "Draft a reply" | M4 M1 | strict | todo |
| M7 | Translation and better wording | M4 | strict | todo |
| M8a | Chat info, reconnect, offline list | M1 | strict | in review (#5369) |
| M8b | Chat list & timeline polish | M1 | | todo |
| M8c | Read-receipts grid & OTP autofill | M1 | | todo |
| K1 | A card, complete: states, answers, own words | F1 #5131 | strict | todo |
| K2 | Who is it, one after another, rate and undo | K1 | strict | todo |
| T1 | What a card needs: pay, call, codes, appointments | K1 | strict | todo |
| T2 | Receipts, reactions and spoken asks in the thread | F1 | strict | todo |
| T3 | Reminders that ring by themselves | F1 #5056 | strict, device | todo |
| T4 | One sealed page for visuals and previews | F1 #5119 | strict | todo |
| T5 | Editing a draft by hand | F3 M3c | strict | todo |
| T6a | Shared playback, quiet ranges and speed | F1 | strict | in progress |
| T6b | Cited recordings and read-along player | T6a | strict | todo |
| T6c | Voices to name | T6b | strict | todo |
| T6d | Owner voice confirmation and clips sheet | T6b | strict | todo |
| T7 | People pages, instructions, agents at work | #5043 #5045 #5093 | | todo |
| T8 | Loose ends of links, field and offline reading | T7 M8 | | todo |
| S2 | Settings: what its pages still lack | #5097 | | todo |
| S1 | Setup as the iPhone has it now | the iPhone's setup settles | | waits |
| P1 | Push through Google | #5127 | strict, device | landed; one real push is in F2 |
| P2 | Notifications that show everything | #5049 #5056 | strict | todo |
| P3 | The live notification | V5b, P1 for a closed app | strict, device | todo |
| P4 | Life on the home screen, tile and shortcuts | F1 | | todo |
| V1 | Dictation without a choice | F1 | strict, device | todo |
| V2 | Teaching Life the owner's voice | V1 | strict, device | todo |
| V3 | Live audio from an Omi | F2 | strict, device | todo |
| V4 | Hearing "Hey Life" | F1 | strict, device | todo |
| V5 | One spoken ask, from wake to answer | V4 | strict, device | todo |
| V6 | "Just heard", readiness and Hey Life's page | V5 | | todo |
| C1 | The computer's screen | F1 #5095 | strict, device | todo |
| C2 | Networks that sign in on their own page | #5120 | strict | todo |
| C3 | Unlock the computer | iPhone's rebuild | strict, device | waits |
| C4 | A web address for a phone that isn't Apple's | coordinator's design | strict | waits |
| C5 | Approve a Mac admin command | F1 | strict, device | todo |
| O1 | Location | | strict, device | landed (#5130); a real phone is in F2 |
| O2 | Health | owner | strict, device | waits |
| O3 | Checks, reports and crashes | F1 | strict | todo |
| O4 | Omi firmware update | a real Omi | strict, device | waits |
| W1 | The watch: status, pause, answers | P2 | strict, device | todo |
| Q1 | Large text, TalkBack, wide windows | M8 T7 | device | todo |
| Q2 | Speed, battery and size | V5 | device | todo |
| Z | The independent check of every row | all | | todo |

Tracks for three builders: **M** then **C**, **K** then **T** then **P**, **V** then **S** and **O**. W, Q and Z come last.

## Foundation

### F1. One green main, true rows, short notes
Coordinator only. Every PR already written lands or is closed with a reason, main's Android run and pictures are green, and the inventories match the code. In this order, each group with one hosted build and its strict re-check:
1. Settings: #5029 #5057 #5053 #5086 #5097.
2. Google push: #5127, then the repository variable in `docs/releasing.md`, and check that the push relay runs the new code.
3. Answers, people, matters: #5030 #5043 #5045 #5093 #5099 #5119.
4. Sign-in: #5028 #5054 #5078 #5095 #5120. They need one rebase after group 1.
5. Location: #5130 (order O1).
6. The corrected inventories, #5230 #5231 #5232, **last**: every PR above edits rows too. Turn the rows of landed PRs into `present`, or `partial` with what the PR leaves out.

**Stay open on purpose:** #5050 #5058 #5065 #5069 #5081 (parts for V1), #5091 (O4), #5102 (waits for #5112). #4614 is the pilot's: don't touch it.

### F2. A day on a real phone
**Outcome:** a dated page `device-day.md` that says what really works. Everything built so far has only run in tests.
**Do:** a script of at most twenty steps a person can follow on a Samsung in about an hour, then a night, each with what should be seen. Cover: install the signed file; pair by QR away
from home Wi-Fi; ask, stop, ask offline then online; answer a card and a notification from the lock screen; share a photo in; pair an Omi, walk out
of range for ten minutes, come back; leave it overnight; restart the phone; update the app over the old one.
**Goes wrong:** Samsung puts apps to sleep. Note the battery setting before and after, and whether the service survived the night.
**Then:** each failure is an issue and goes before any later order.

### F3. Drafts: two honest endings
**Outcome:** a draft discarded here and brought back on another device is open here too. A discard whose answer was lost says Life may not have
discarded it, never "Draft not discarded".
**Look:** `cards/` and `answers/` (`Discards`, `Answers`), `App.kt`'s discard toast. The review of #5131 has both failing cases.
**Must hold:** a read already under way when the discard succeeded still hides the draft. Only a read that *started* after it counts.

## Messaging

All of Messaging follows `docs/plans/2026-12-08-chats-tab/spec.md` and, since #5151, the iPhone's newer look. **Decided:** nothing is ever queued offline (D18), and there
is no search of chats while the iPhone has none.

### M1. Photos, videos, GIFs and stickers in a chat
**Outcome:** media shows at its true size before it loads, opens full page, and says why when it can't. Rows A221 A222 A253 to A255.
**Look:** `Life/Messaging/{MessageRow,FileBubble,StickerView}.swift`, `K/LifeMessaging/Messaging/ChatPageStore.swift`; `files/FilePage`, `messaging/MessageView`.
**Must hold:** size comes from the message, so nothing moves when the picture arrives. Files stay in memory or in a cache that goes with the page. Another pairing's file is never shown.
**Goes wrong:** a WebP or HEIC that Android decodes differently; an animated sticker that keeps running off screen; a video whose codec the phone lacks
(say so, offer its own app). Compare what `apps/server` converts media to with what Android plays.
**Prefer** what the app already has. Lottie stickers need a library: ask with its size, and show the emoji until then.

### M2. Voice notes and documents in a chat
**Outcome:** play a voice note with its waveform, speed and words that light up as heard; tap a word to jump. A document opens in the phone's viewer. Rows A223 A224.
**Look:** `VoiceNoteBubble.swift`, `K/AudioPipeline/Playback.swift`; `voice/ClipPlayer`.
**Must hold:** one sound at a time in the whole app. Audio played aloud becomes a quiet range, so the pendant's copy isn't transcribed (`PlaybackQuiet.swift`: 2 s padding, a 30 s reservation
renewed every 15 s, headphones don't count). On Android read the audio route. For a Bluetooth speaker or headphones (A2DP looks the same for both) read the Bluetooth device class; unknown counts as out loud. If T6 landed first, use its player.

### M3. Sending in a chat: wire, composer and the door
**Outcome:** the parts a send needs, in plain Kotlin with tests. No screen, so its rows close with M4: A238 A239 A242 A243.
**Look:** `K/LifeMessaging/Messaging/{ComposerStore,MessagingStore}.swift` (its `answerSend` only), `LifeWire/Sources/LifeWire/Messaging/ChatSendWire.swift`, and the rules inside `Life/Messaging/ChatComposer.swift`.
Suites in `Kit/Tests/LifeConnectorTests/`: `ComposerStoreTests` without translation, `ChatWireTests`, and from `ChatSendsTests` the cases about asking, answering, reach and pairing.
**Wire first:** Android's chat page doesn't decode `sentByCard`, `drafts`, `sendVia` or whether Messaging may send from this phone, and has no call for `submit_request_for_owner`.
**Decided, the door:** everything that goes out still leaves through `Answers`. A typed send has no card the phone has read, only the ref, the version and the draft Life stored. So `Answers` gets two suspending entries, both under the pairing captured at the start and with the caller's reach check, since reach is per network:
1. ask the card of the owner's own words, hand back its ref and version at once, then answer them with `send`;
2. answer a typed card already asked, by ref and version, for "wrote since" and for the rest of a stopped run.

No other class calls either tool.
**Must hold:**
- `seenUpTo` is the newest message **of the chat the send goes into**, not of the merged page: when the first key was typed, else at Send. Switching network sets it to that chat's newest. `sameSecond` carries the other messages shown in that second. A new message without `seenUpTo` doesn't go. An edit and a reaction carry none.
- One bubble goes as `text`, two to six as `bubbles`, files alone as neither. A reply names the bare message id.
- Reach is checked before the ask and again before the answer. Out of reach is a refusal: nothing is queued.
- Words, files, reply and edit are kept per chat, **in memory only**, and dropped with the pairing.
- The asking call has no key. Don't add one: a lost ask leaves a card nobody answers, and it lapses.

### M3b. Sending in a chat: the queue
**Outcome:** `ChatSends` for typed messages. Same place, no screen, rows A240 and A241 close with M4.
**Look:** `ChatSends.swift` and `ChatSendsTests`, without the cases on Life's drafts (M3c and M6), edits (M5), typing (M4) and translation (M7). List each case left out with its order.
**Must hold:**
- One send at a time per chat, later ones held. Any stop, lost reach or leaving the page gives them back to the field in order, before what is there now, with their files and reply but without their `seenUpTo`.
- **Wrote since:** nothing went and the words come back. The next tap on an unchanged draft (words, files, reply and network) answers the **same card** again, through the door's second entry. Changed words, or a card past its hour, ask a new one seen up to the newest.
- A send that may have gone never offers Try again, frees the held ones, and doesn't block the next. A stopped run offers only the rest.
- The stand-in leaves when the page shows as many messages with its card's ref (`sentByCard`) as it had. A file that lands before its caption counts only when the send was files alone.
- A chat with an unfinished send is never dropped from memory.
- Refusals are said in plain words. A schema's words never reach the screen.

### M3c. Sending one of Life's drafts from its chat
**Outcome:** a draft in a chat is sent, changed or left from there, by the same rules as on its card. Rows A156 A159 A160.
**Look:** the draft half of `ChatSends` (`answerDraft`, `reviseDraft`, `redrafted`), after reading what #5040, #5101 and #5131 already put in `answers/`. Reuse them: two ways to send a draft is a bug.
**Must hold:**
- The stand-in is kept only when sent from the chat page itself.
- Reach is checked on the draft's own network, not the page's. One answer at a time per card.
- A send that may have gone stays drawn as sent. A change names the version seen. The owner's own edited words are never redrafted.

### M4. Writing in a chat
**Outcome:** type and send, one or several bubbles, on the right network of a merged chat, and see it land without a jump. Rows A238 to A243 A246 A250 A251. The composer's own suites are done in M3: here the screen calls them.
**Look:** `ChatComposer.swift`, `ChatPageSends.swift`, `ChatPageBar.swift`; `messaging/ChatPageScreen`, `thread/AskField`.
**Must hold:** Send is off, with its reason, when Life, the network or the pairing can't send. A typed-code pairing says "Pair again to send from Messaging". Typing shows only where the owner allowed it.
On a merged chat the network is fixed when writing begins: a message arriving on another one never moves it. A reply or an edit goes where its message is. Words given back to an empty field return to the network they were sent to
(`via`, `begunIn`, `sentInto` in `ChatComposer.swift`). Test each: a mistake sends to the wrong network.
**Goes wrong:** the keyboard covering the newest message; the send key of some keyboards sending twice; the field keeping words after they went.
**First real send:** the owner's, to a chat they pick. Never send one to prove it.

### M5. React, reply, edit, unsend, forward
**Outcome:** a long press offers them, each only where the network allows it. Rows A225 to A232 A234.
**Look:** `ReactionBar.swift`, `MessageFocus.swift`, `ForwardSheet.swift`, `K/LifeMessaging/Messaging/ChatMarking.swift`; the server's `actInChatByHisWord`.
**Wire first:** decode the chat page's `takes`, per chat. What shows is what the message's **own** chat takes now, on a merged page too, never a list in the app.
**Two ways out:** react, edit and forward are typed cards through `Answers`; a reaction never waits behind the queue. Taking back a reaction and unsending are `act_in_chat`, which answers done, skipped, unsure or refused: decode all four, and never offer an unsure unsend again as if it failed.
**Must hold:** Unsend confirms and names its time limit. Forward shows the target chat's newest message and exactly what goes, and
its digest matches the server's byte for byte: port the server's own test. An edit keeps the words that were in the field and gives them back.
**Also:** open the chat in its own app. The three apps' links need a real phone.

### M6. Files in a chat, and "Draft a reply"
**Outcome:** attach photos, camera pictures and files; ask Life for a reply and see it arrive in its own bubble. Rows A244 A247 A237.
**Look:** `DraftReply.swift`, `ChatSends`' "Life's drafts on this page"; `files/FileTray`.
**Must hold:** Send waits for every upload. A draft that lands after Stop is there but never announced. A changed draft keeps the bubble it had. A newer message ends the ask.

### M7. Translation and better wording
**Outcome:** read a message in the owner's language, write in theirs and see what will go, in the chat's language, with what it says back. Rows A233 A248 A249.
**Decided:** the computer translates. No Google models on the phone.
**Look:** `TranslationReview.swift`, `LifeUI/MessageTranslation.swift`, `ComposerStore.translate`; the server's `adapt_message_to_chat_language`.
**Must hold:** what is shown is what is sent. While a bubble is being translated, Send is off. A result for words changed since is dropped.

### M8. Chat info, reconnect, offline list
**Outcome:** chat info with people and marks; a network that can't send offers Reconnect; the list opens at launch from its last read. Rows A193 A198 A205 A207 A211 A212 A214 A215 A217 A235 A268 A269 B157 B239.
**Must hold:** keeping the chat list on disk needs a line in `SECURITY.md`: propose its text first. It goes with the pairing, stays out of backups, and holds no messages.

## The thread, cards, matters and people

### K1. A card, complete: states, answers, own words
**Outcome:** a card says where it stands and takes every kind of answer. Rows A109 to A113 A116 to A120 A122 A123 A132 A165.
**Look:** `LifeUI/RequestCard.swift`, `Life/Cards` or where the card page lives today, `LifeWire` `RequestForOwner`, `ActionState`; `answers/CardRules`, `cards/{CardRoute,CardStanding,RequestCard}`.
**Must hold:** a card that replaced another is followed. "Already handled", not found and out of reach are three different states. Under each answer stands what it does, in Life's words. Ticking several sends once, on Done.
Which answers show, where and under what words follows `RequestForOwner.swift`, already ported in `CardRules.kt`: change neither. Decide by an option's role and marks, never by its words; a voice card's own wording goes by option id.
Never offer an answer Life didn't send. On a card of several ticks only its plain no is one tap.
**Reuse** `ActionRuns` for the 20 seconds of silence. A send with no answer reads "may have gone", never "not sent".
**Goes wrong:** own words sent to a sign-in card, which takes none.

### K2. Who is it, one after another, rate and undo
**Outcome:** say who someone is from suggestions, everyone Life knows, or a new name; walk people cards one by one; undo an answer; rate a finished card. Rows A106 A121 A124 A127 A128.
**Must hold:** naming a person is stored as the owner's word. Two people with one name are told apart on screen. Undo goes to the server's own undo and says what it undoes: hiding the row is not undoing.

### T1. What a card needs: pay, call, codes, appointments
**Outcome:** a card that asks for a payment shows facts to copy, a QR to scan and the bank's app; others offer a call, a code, a place or an appointment. Rows A129 to A131 A133 to A136 A138 A146.
**Look:** `LifeWire/Sources/LifeWire` `Need` and payment models, `LifeUI/{NeedRows,AmountBox,CallBox,CardBlocks}.swift`; `answers/{Need,Payment}`.
**Must hold:** the payment code's text is built by a tested function against the shared fixtures: a wrong IBAN is real money. Warn when the code's amount differs from the card's. A copied IBAN or code is marked sensitive on the clipboard. "I've paid" is the owner's word, not proof.
**Goes wrong:** a dark theme behind the QR (it is always black on white); opening a bank app that isn't installed.

### T2. Receipts, reactions and spoken asks in the thread
**Outcome:** each answer says which instruction or memory it changed, and a tap opens it. Reactions both ways. A question asked aloud shows as such, with "It was me" when refused for its voice. Rows A033 A036 A050 A052 A078 to A080 A082 A084 A095 to A097 A258 to A260 C68.
**Look:** `Life/Thread/{WriteReceiptRow,AnswerActions,InlineFaceIDRow,ThreadTurnQuestion}.swift`; `thread/TurnView`.
**Must hold:** a setting Life changed applies on the phone once, not at every read. "It was me" is the owner's own tap and nothing else sets it.

### T3. Reminders that ring by themselves
**Outcome:** a reminder rings at its time with the computer off, takes Done or Later, and can ring as a real alarm. New since the inventory: #4952 #5039 #5138 #5195. Rows C162 to C164.
**Look:** `K/LifeThreadState/Thread/ReminderRinger.swift`, `Life/Pendant/ReminderAlarms.swift`, `Life/Thread/ReminderRows.swift`, `docs/design/2026-12-23-reminders`; `thread/ReminderAnswers` from #5056.
**Must hold:**
- The phone reports which rings it holds, so the server doesn't push the same one: one ring, never two or none.
- Done and Later are kept on disk until Life has heard each once.
- A changed zone moves a local-time reminder. An unpaired phone rings nothing of that Life.
- Unsent Done and Later wait for the computer paired next; only the rings go with the pairing (`ReminderRinger.forget`).
**Android's part:** Android schedules no notifications: every ring, ordinary or alarm, is an `AlarmManager` alarm that posts one. **Recommended:** `SCHEDULE_EXACT_ALARM`, asked at the first reminder; send the choice to the coordinator before building on it.
Without it, set an inexact alarm (`setAndAllowWhileIdle`), say once that it may ring late, and don't report that ring as held. Taking the permission back cancels every alarm with no message: check `canScheduleExactAlarms()` and set the
kept plan again at every start, restart, app update, time or zone change, and grant. Full screen is a second permission (`canUseFullScreenIntent`): without it an alarm is a loud notification. A real alarm sounds on the alarm channel through silent mode, a normal one doesn't.
**One ring here too:** the sync service also tells rings it reads in the thread (`Told.ringsOf`). A ring this phone sounded is marked told under the same id, revision and ring number, before it sounds.
**Restart before the first unlock:** the app can't read its plan then. Rings due sound at the unlock, and the app says so. Keeping a reminder's words outside the locked storage is a privacy decision: ask.
**Proof:** suite `ReminderRingTests` (55 cases). On a phone: locked overnight; restarted once and unlocked; the permission taken back and given again; computer off.
**Also (#5247):** a reminder row may carry `skipped`, why it did not ring. Show the reason with "Not done?" (Undo), as `docs/design/2026-12-23-reminders`, story `already`, step c.

### T4. One sealed page for visuals and previews
**Outcome:** Life's visuals, briefings and private previews draw inside the thread with no way out. Rows A086 A094 A099 A177.
**Build** [sealed-pages.md](sealed-pages.md) and follow it. It is a design, there is no code yet. Where it and this order differ, it wins.
**Look:** `K/LifeNavigation/Navigation/{RichVisualWebKit,ArtifactPreviewWebKit}.swift` and their tests.
**Must hold:** nothing leaves the page: no network request, WebRTC, prefetch or preconnect. Inline `data:` pictures and fonts are allowed, as on the iPhone. No file or content address, no storage shared between two visuals, no JavaScript interface.
A link opens once, only after a real tap, only `life:` and only one the server listed. The server's digest is checked before drawing. When anything fails, and with TalkBack on, the plain words show.
**Android's part:** its WebView has no isolated script world like the iPhone's, so the page gets no bridge at all. `hasGesture()` can miss a real tap: use the native tap and the focused link, as the design does.
**Watch:** the design's dead proxy covers every web view in the app, C2's sign-in page included. The two never run together.
**Proof:** the design's emulator test. A name lookup can't be observed there: test that no element able to cause one survives, and say so.
**Goes wrong:** a height that changes while scrolling (keep measured heights by digest, width and text size); the renderer process dying, which kills the app unless handled.
**Check first** whether the iPhone has the DNS leak too, and file it.

### T5. Editing a draft by hand
**Outcome:** tap a bubble, change the words, Done saves and sends nothing, ✕ restores. The same draft on its card, its matter and its chat. Rows A154 A155 A161 to A163 A166 to A172 A263. Suite `BubbleCardsTests` (18) belongs here.
**Look:** `LifeUI/{DraftView,DraftBubble}.swift`, `K/LifeThreadState/Thread/{ThreadRequests,MatterHoldLease}.swift`.
**Must hold:** editing holds the matter, so Life doesn't redraft under the owner's hands, and every way out gives it back: Done, ✕, back, leaving the app, a new pairing, the app killed. One take and one hand-back at a time per matter.
A new version from Life while editing never replaces the words being typed.

### T6. Playing recordings, and voices to name
**Outcome:** a cited recording plays with its words; voices to name are walked one by one. Rows A083 A147 to A153 A182 C36 C59 C66.
**Cut into four PRs (32 rules on `origin/main`):**
- **T6a:** `PlaybackStore` + `PlaybackQuiet` + `SpeechDeadline` + `POST /quiet-ranges` + `SpeedPill` (A149, A153, C59). Unblocks M2.
- **T6b:** `ReadAlong` + `ClipAudio` + `RecordingPlayer` + `ConversationPlayer` + evidence hook (A083, A148, A182).
- **T6c:** Voices to name: `VoicesList` + `VoicesScreen` + `CardWalk` + `namedVoices` + Undo (A147, A150–A152).
- **T6d:** Owner voice confirmation & clips sheet: `OwnerVoiceCandidateBatcher` + `OwnerVoiceConfirmControl` + `OwnerVoiceClipsSheet` (C36, C66).
**Look:** `K/AudioPipeline/{Playback,PlaybackQuiet}.swift`, `Life/Playback/PlaybackStore.swift`, `Life/Pendant/OwnerVoiceConfirmControl.swift`; `voice/`. Voices moved when the Inbox left (#5013): find where they live now.
**Must hold:** one player for the app, M2 included. Naming a voice is stored in the owner's name: Undo within its time, and no answer without a tap. The quiet range is written before the sound starts.

### T7. People pages, instructions, agents at work
**Outcome:** people pages as the iPhone has them today (portrait, where things stand, last days), instructions for a matter or person, and the agents working now. Rows A016 A184 A187 A189 A190 A264 A265, and #5114 #5152 #4957 #5016.
**Look:** `git log ea31a17629..origin/main -- apps/ios` for people; `LifeWire` person models; #5043's pages; `settings/Instructions`.
**Must hold:** a private day stays covered. An empty section isn't drawn. Instructions go through the same editor and calls as Settings.

### T8. Loose ends of links, field and offline reading
**Outcome:** every `life:` link opens its page, the field says what it speaks to on each page, and what was read stays readable offline. Rows A007 A008 A013 A019 A044 A046 A054 A065 B48 B52 B53 B70 C54.
**Look:** `App.openRef`, `shell/LifeRef`, `ReadCache`, `thread/Composer`; `K/LifeCache/ReadCache.swift`.
**Must hold:** a link only navigates. Nothing new goes on disk without its line in `SECURITY.md`. An edit the server refused is shown until dismissed.
**Note:** Stop beside Send (A046) may be deliberate, since words can steer a running answer: read `apps/android/AGENTS.md` on a second tap before changing it.

### S2. Settings: what its pages still lack
**Outcome:** the first screen's summaries, values edited in place, why a setting can't be had, and the computer's page with its real picture and connection facts. Rows B59 B61 B76 B84 B97 B174 B231 B233 B235 to B237.
**Look:** `K/LifeNavigation/Navigation/{SettingsAlert,FinishStage,ComputerStepStage}.swift`, `Life/Settings/Areas`, `docs/design/2026-12-23-settings-depth`.
**Must hold:** a control that does nothing isn't shown. A drawing of the computer never claims a state nobody read.

### S1. Setup as the iPhone has it now
**Outcome:** setup is one day played through, asks only what the computer doesn't know, and sets up the computer's side from the phone. Rows B39 B218 B220 to B227 B234 B238 C166.
**Waits** until the iPhone's setup (#5180 #5196 #5197 #5203 and the ones after) stops changing: ask its thread, don't port a moving target.
**Look:** `Life/Onboarding/Day/`, `K/LifeOnboarding/SetupWalk.swift`, `docs/design/2026-12-23-phone-onboarding`; `onboarding/`.
**Must hold:** leaving at any step resumes there. Nothing is asked twice. A phone already set up sees none of it again. The backup key's screen never reaches a screenshot, a log or the clipboard's history.

## Outside the app

### P1. Push through Google
**Decided:** the owner said yes on 24 December. Google sees ids, and the phone's address, model, Android version and an installation id, never words.
#5127 landed, the repository variable is set and the relay runs the new sender. Left: one real push on a real phone.
**Must hold:** a token is dropped only when Google says it is gone. Two phones each keep theirs. With Google's services missing, the app says what still works.

### P2. Notifications that show everything
**Outcome:** a card's notification shows the draft, mail, code or payment whole, with its answers; an ask can be stopped or replied to; the owner's wording is used. Rows C107 C109 C113 to C116 C123 C165 C167 B96 A252. Suite `DraftLandingTests` belongs here.
**Must hold:** Send appears only when every field that goes out is shown whole: the phone cuts long text, so past the limit it says to open the card. Nothing acts while the phone is locked. A reply typed there has a written key.
**Android's part:** three buttons at most.
**Also (#5207):** a `told_now` entry can push (`thread.answered`): Android handles it.

### P3. The live notification
**Outcome:** one ongoing notification follows the newest ask from listening to answered, and agents at work. Rows C124 to C131 A037.
**Decided:** no words through Google. A push carries an id, and the phone reads the words from the computer.
**Must hold:** it ends on time by itself, says when it went stale, and one swiped away stays gone. **Android's part:** the promoted form needs a recent Android and a permission. Older phones get a plain ongoing one. Check the current page.

### P4. Life on the home screen, tile and shortcuts
**Outcome:** the Life widget in its sizes, one tap that opens Life or starts it listening, a tile that pauses and resumes a Limitless, and a shortcut that says "Pair again" once the pendant's bond is gone. Rows C133 to C136 C168 to C170 B92.
**Look:** #5072, `Widgets/`, `Shared/WidgetIntents.swift`; `pendant/PendantWidget`, `shell/Shortcuts`.
**Must hold:** the tile shows the pendant's own state, never the last wish. Only this app can trigger an act. A widget shows the owner's words only as the iPhone's does, and nothing after unpairing.
**Cut:** "starts Life listening" waits for V5. Deliver the rest without it.

## Voice and the pendant

### V1. Dictation without a choice
**Outcome:** every field of free words has a microphone. The phone hears, words appear live, and the computer settles what is in doubt. Rows A067 to A075 A245 B64 C60.
**Cut it in three:** V1a the rules and the computer's half, no screen; V1b the microphone, the recognizer and Ask Life's field; V1c every other field.
**Decided:** the microphone permission, asked at the first tap on a microphone. No setting and no consent page: #5208 removed them. The five older PRs (#5050 #5058 #5065 #5069 #5081) are parts to take from, not to land. Close each once its useful code moved.
**Look:** `K/FieldDictation/`, `Life/Dictation/`, #5208 #5210 #5181.
**Android's part:** the on-device recognizer, never the network one. Record once in the app and give the recognizer that audio, so the computer can hear the same sound: two microphones at once doesn't work.
Use `createOnDeviceSpeechRecognizer`, not prefer-offline, which may use the network. First prove on a Samsung that it hears the audio given to it (`EXTRA_AUDIO_SOURCE`, with a segmented session so silence doesn't end it).
If not, record and let the computer hear all of it. No on-device language: say it and offer the download.
**Must hold:** words typed by hand are never replaced by a late result. Send takes what is there when tapped and waits only for what the iPhone waits for.
Words Life doubts, that the computer didn't settle, land under "Some words may be wrong" and never send by themselves (`Dictation.swift`). No word confidence counts as doubt, never as sure.
A dictation cancelled midway may already have reached the computer: `SECURITY.md` must say so for Android. The dictated span is a quiet range for the pendant. Audio goes to the computer only.
**Goes wrong:** a call or another app taking the microphone; the recognizer stopping after silence; the app leaving the front.

### V2. Teaching Life the owner's voice
**Outcome:** read a phrase, hear it back, save it; say "Hey Life" three times; confirm clips. Rows C61 to C67 C69 B202 B204.
**Look:** `K/ServerAPI/{OwnerVoiceTeaching,OwnerVoiceRecovery}.swift`; branch `t3/android-voice-sample`; the one setup place of #5196.
**Must hold:** nothing is saved without "Is that just you?". A sample is deleted from the phone once saved or dropped.

### V3. Live audio from an Omi
**Outcome:** an Omi's sound reaches the phone within a second while its own copy stays safe. Rows C24 C25.
**Look:** `K/Capture/DrainCoordinator+OmiLive.swift` and its fake; `OmiDrainTests`, `OmiReconnectTests`; `pendant/{OmiLink,RingDrain,SyncService}`.
**The heart of it:**
- *Custody firmware:* only once the drain caught up **and** every delete was acknowledged, ask for custody, wait for the exact answer, then listen. The Omi's card stays the only saved copy, and live sound never moves the point the Omi may erase up to.
- *Ring firmware without the live-persist capability (3.0.20 to 3.0.22):* subscribe right after `INFO`, before or beside the drain, never after it: connected and not subscribed, this Omi drops its sound. Each piece is on the phone's disk, under a separate id, before anything hears it. Live records never cause an `ADVANCE`.
- When live sound ends for any reason, save the frames already received. On a failed write or subscription, unsubscribe and, once no drain is running, disconnect: only then does the Omi record to its card again.
- Never read which mode applies from the version alone: the Omi says it.
- Every wait belongs to one connection. An answer from the last one changes nothing.
**A mistake here loses recordings.** Land it with live audio used by nothing else, and prove it on a real Omi for a day first.

### V4. Hearing "Hey Life"
**Outcome:** the phone notices the wake within two seconds, locked or not. Rows C72 C73 C86.
**Look:** `Life/Pendant/HeyLifeDetector.swift`, `K/AudioPipeline/SileroDetector.swift`, `docs/voice/hey-life.md`, inventory C's "Logic to port exactly".
**Do first:** the parity test that doesn't exist yet. One made-up clip, the same scores on both phones within a small stated margin. Without it no threshold means anything.
**Must hold:** the model comes from the computer, its digest checked, never committed. Use the threshold the computer sends, 0.94 only without one. Never tune it. Late sound never wakes. Never the phone's own microphone.
**The library:** ONNX Runtime can report to Microsoft. Check the Android build's binary, switch it off before it loads, and say what you found.
**Measure:** battery over a day, on and off.

### V5. One spoken ask, from wake to answer
**Outcome:** say "Hey Life", see the words, stop, and the answer comes, hands free. Rows C71 C74 to C85 C160.
**Read first:** `docs/voice/hey-life.md`, whole. Its rules are this order's rules.
**Cut it in four:** V5a speech end, voice and turn record (`HeyLifeSpeechEndTests`, `HeyLifeVoiceTests`, `HeyLifeTurnRecordTests`); V5b the ask's state (`HeyLifeAsksTests`); V5c live words, request end, run and the automatic send
(`HeyLifeLiveWordsTests`, `HeyLifeRunTests`, `HeyLifeLiveClockTests`); V5d screen, sounds and outside the app (`HeyLifeOutsideTests`, `HeyLifeSurfacesTests`).
**Look:** `K/HeyLife/`, `K/Glance/{HeyLife,HeyLifeSpeechEnd,HeyLifeTurnRecord}.swift`, `K/LifeThreadState/Thread/HeyLifeAsks.swift`, `K/AudioPipeline/HeyLifeLiveWords.swift`.
**Must hold:**
- Two readings in a row that name the same last line close the request there. Nothing said later joins it, not even "don't".
- `closed` goes with the ask, so a message in it waits for the owner's Send. Never drop or guess that mark.
- Sound lost inside a request, a dictation or a quiet range over it: nothing goes by itself.
- An ask listens 120 seconds at most. ✕ cancels the wake and its follow-ups.
- Words go by themselves only when the computer says the voice is the owner's, with the exact span checked. No answer or a refusal sends nothing: the pendant's slower path stays. That wait is 12 seconds, never two tries. Speech that resumes cancels the check. Sound before
the cut never re-arms it. One wake makes one ask, however many times its audio arrives.
**Goes wrong:** the pendant sends nothing during silence, so silence needs a clock and not the next page.

### V6. "Just heard", readiness and Hey Life's page
**Outcome:** the newest words and who said them, sound's journey, what stops Hey Life now with its fix. Rows C28 C33 C35 C38 C43 C52 C58 C70 C87 C88 C158 C159 B197 B205 B206.
**Look:** `Life/HeyLife/HeyLifePage.swift`, `Life/Pendant/SoundJourneyView.swift`, #5196 #5162.
**Must hold:** a paused pendant is a choice, never a warning.

## The computer

### C1. The computer's screen
**Outcome:** see and control the computer. Rows B113 to B128 A139.
**Start from** the one commit `e3b0c216d9` of `t3/android-computer-screen`, never compiled, and read its message: it lists what is left, including the computer's sign that a phone is watching, which lands first in its own PR, and the approved `SECURITY.md` words.
**Look:** `Life/ComputerScreen/`, `K/LifeTransport/ComputerScreen*.swift`, the host's screen code.
**Cut it in two:** seeing, then touching and typing.
**Must hold:** it travels on the Mac link only. It ends when the app leaves the front. Nothing of the screen reaches the disk, recent-apps pictures or logs. No input is sent after an ending, and a held key or button is released.
- Input goes in numbered batches, one at a time; a lost answer repeats the same batch. Each names the display it was made on. When the display changes, waiting input is dropped, except a button let go.
- After a lost picture, draw nothing until a whole one comes. A new format sets the decoder up again.
**Android's part:** the decoder wants start codes where Apple's stream has lengths, and the parameter sets first. Android keyboards send composed text, not keys.

### C2. Networks that sign in on their own page
**Outcome:** a network without a code signs in inside a private page. Rows B194 A145.
**No code exists.** Don't build on branch `t3/android-site-sign-in`: its changes belong to other PRs. The design, written but never tried:
- `SignInStep.cookies` becomes a `Site`, and `Phase.Site(step, isSending)`. The answers leave once, through `answerNetworkSignIn`.
- The site is the step's host without `www.`, with Instagram, Facebook, Messenger and Meta as one. The page loads only public https hosts. Checked in `shouldOverrideUrlLoading`, main-frame `shouldInterceptRequest` and `onPageStarted`; another site ends it with a sentence.
- A profile of its own (androidx.webkit, `MULTI_PROFILE` and `DELETE_BROWSING_DATA`; without them, sign in on the computer). A marker file, and an erase before opening, on closing, and from `Store`'s start after a kill, one at a time.
- One script puts aside `localStorage` and the entry's `extractJs`, read every 500 ms once loaded. Cookies come from `getCookie(url)`, request headers natively. No bridge, no second window, no Safe Browsing or metrics, the console kept out of the log, `FLAG_SECURE` while shown.
- Emulator test: a debug-only site in its own process signs in, is killed, starts again and finds no cookie.
- Then remove `signsInOnItsSite` and propose the words for `SECURITY.md`.

**Goes wrong:** T4 sends every web view of the app to a dead proxy, and a sign-in page needs the network. Never have both open: lift T4's proxy only while this page is up, close every sealed page first, and set it again before the next one loads.
**Must hold:** its own browser profile, emptied after success, failure and cancel. Only the hosts the server's entry names. Cookies go to the computer once and are never logged. If a network refuses embedded pages, say so and send the owner to the computer.

### C3. Unlock the computer
**Waits:** the iPhone's Unlock is being rebuilt with another design (#4932). Port it once that works on the owner's Mac. Don't build the old key design. Rows A141 B106 to B111.

### C4. A web address for a phone that isn't Apple's
**Waits for the coordinator's design.** The relay checks Apple's proof only. Play Integrity is refused. Row B57.

### C5. Approve a Mac admin command
**Outcome:** a card with an `admin` need runs its command on his Mac after a tap and a biometric. Today Android shows the command and "Run once" is refused.
**Build** `POST /admin/run` (phone claim, Mac link only). **Look:** section 4 of `plan/2026-12-17-life-vault.md`; `AdminForm.swift`, `MacPassword.swift`.
**Must hold:** the Mac password sits in the Keystore behind a biometric on every use, is saved only after macOS accepted it, and is deleted on refusal and on unpairing. Only a tap starts an approval, never a view appearing or being rebuilt. The card takes no typed words (`takesOwnWords` excludes only sign-ins today). A phone with no biometric uses its passcode and keeps nothing. The password also goes when another computer is paired, biometrics are enrolled again, or he deletes it in Saved logins.

## The rest

### O1. Location
#5130 is written: rebase, strict review, land. Place names stay blank: Google's lookup is not approved. Rows C151 C152.
**Must hold:** asked in two steps; no place while the pendant is paused; turned off in the phone’s own location settings
(on Android, sync off stops it too); on Android no fix kept once off.

### O2. Health
**Waits for the owner's yes** to rename the stored `apple-health` label. Then the migration by the repo's own flow, with its backup, in its own PR, and Health Connect after it, read only. Rows C149 B29.

### O3. Checks, reports and crashes
**Outcome:** one page of checks, a report to copy with no token or address, crashes reported without content. Rows C153 C154 C155 B208 to B210 C156 B40.
**Must hold:** off means nothing leaves. The report shows exactly what will be shared before it is.
**Closed already:** exporting and restoring the phone's own library (B142 to B146). Check the reason in the tracker or row before touching them.

### O4. Omi firmware update
#5091 is written and **never lands before one real Omi was updated**, with the battery and version steps in its body. A failed update can end a pendant.

### W1. The watch
**Outcome:** status, battery and freshness on the watch and its face, pause with a tap for done or failed, card answers. Rows C144 to C148.
**Cut it in two:** reading, then acting. Move only the shared code it needs into one library module.
**Must hold:** a tap on the watch is never queued: it works now or says it failed. The watch holds no token.

### Q1. Large text, TalkBack, wide windows
Walk every page at 200% text, with TalkBack, without animations, and on a wide or folding screen. Fix what fails, one PR per area. Rows B211 to B216 A017 A018 A020 A026 A257 B89 B90 C157.

### Q2. Speed, battery and size
Measure first, on a real mid-range phone: cold start, scrolling a long chat and thread, a day of battery with a pendant, the app file's size. Write the numbers down. Fix only what a person would feel, and measure again.

### Z. The independent check
Run the `intent-verifier` skill with fresh context against main: every row, by code, and by a device record where its order says *device*. Repair and repeat, three rounds at most, then stop and show what is left.

## The owner's to answer

| Question | Recommended | Blocks |
| --- | --- | --- |
| Rename the stored `apple-health` label, about 34,000 rows, with a backup | Yes | O2 |
| May an Android order compile again on GitHub after a red run or a review fix? One run at submission is already allowed | Yes: smaller models need a compiler's answers | Every order's pace |
| A Samsung for an hour, then kept overnight, and whose Omi to pair, since pairing empties it | Yes, right after F1 | F2, and every *device* row |
