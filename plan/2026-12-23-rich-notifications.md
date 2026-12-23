# Rich notifications [READY]

Created: 2026-12-23
Updated: 2026-12-23, after an independent review
Branch: `thread/rich-notifications`
PRs: none yet. Done first, on its own: an open notification answers only the card it shows (`thread/shown-card-only`)

**Goal (the owner, 23 Dec 2026):** "are they really rich of like the different options … a nice custom UI based on the type of notifications … properly unhobbled? … agents know that they can also like send rich notifications … if the user is not on their phone".

**Today in one line:** an agent's card is drawn whole but can hide choices without saying so; Life's own answer is flat text cut at 180 characters, and a question at its end disappears.

**Done when:** held open, an answer reads as in the chat; a question is answered with one tap, even with the phone locked and Life closed, and what Life then says reaches the phone; no choice is missing in silence; every agent sees the real buttons as it writes.

## Today, and what changes

`Content` = `apps/ios/NotificationContent`, `Service` = `apps/ios/NotificationService/NotificationService.swift`, `Wire` = `apps/ios/LifeWire/Sources/LifeWire/Models`, `Notifier` = `apps/ios/Life/Pendant/IncidentNotifier.swift`, `Thread` = `apps/ios/Kit/Sources/LifeThreadState/Thread/LifeThread.swift`, `main` = `apps/server/src/agent-service/main-session/main-session.ts`.

| Kind | Held open today | Changes |
|---|---|---|
| Chat draft | Bubbles whole; Send, Edit…, Later (`Wire/DraftReadyNotification.swift:25`). Send refuses changed words (`:58`) | None |
| Mail draft | A card: `DraftView`, Send when eligible (`Content/NotificationCardView.swift:44`, `Wire/OwnerRequestNotification.swift:241`) | Its options come first, as below |
| Question from an agent (a card) | Options are buttons, but Reply… and Later take two of the four places first (`Wire/OwnerRequestNotification.swift:292`, `optionSlots`). An agent gives 2 to 4 options (`apps/server/src/memory/owner-requests/request-submission.ts:192`), so **the 3rd and 4th vanish in silence**. Several-pick, voice and Face ID need the app (`:226`), also unsaid | Options first, then Reply…, then Later if there is room. The view names what is only in Life |
| Sign-in | Card, Later. Its form is in the app | The view says so |
| Payment | Card with its code. "I paid" stays in the app, so an old notification never confirms a payment | The view says so |
| Broken setup | Card, Fix it (`:293`) | None |
| **Answer** | System text, 180 characters, every block stripped; Reply (`Wire/ThreadNotification.swift:57`, `:94`, `:128`) | Drawn as in the chat |
| **Question in an answer** (`life:question`) | Not shown at all | On the banner, and its answers are buttons |
| Failed | System text, Reply | Same text, through the new view |
| Heard | System text; Reply, Stop (`Notifier:95`) | None |
| Answer or failure the phone couldn't read in time | Keeps the running one's Stop, which can do nothing (`Service:231`) | **Fixed:** takes the ended category |
| Reminder | System text; Done, Later, Reply (`Notifier:101`) | None: the Matters thread adds its own |
| Calendar, exact alert, update, pendant, computer out of reach | System text | None: one line needs no view |

**The push stays ids only** (`apps/push-relay/apns-request.ts:314`). No relay change.

## What iOS allows

| Question | Answer | Source |
|---|---|---|
| How many buttons | 4 held open, the first 2 on a banner | HIG "Notifications"; `UNNotificationCategory.actions` |
| Buttons chosen per notification | Yes: `notificationActions` can be written by the view | `NSExtensionContext`, iOS 12 |
| Buttons inside the view | They can't tell the app anything but "open" | `UNNotificationContentExtension` header |
| Network from the view | Apple says to draw from the notification and the app group | "Customizing the Appearance of Notifications" |
| Time to read before showing | About 30 s | "Modifying content in newly delivered notifications" |
| Memory | No number, only "significantly lower" than an app's. So no web view | App Extension Programming Guide |
| Locked phone | With previews hidden, only the title. Our answer buttons ask for an unlock first | `hiddenPreviewsShowTitle`, `authenticationRequired` |

## PR 1: an answer drawn as in the chat

- **Kept on the notification.** `Service` puts the answer in `userInfo`, as cards already do. The app group's copy lasts 10 minutes (`Wire/ThreadNotificationCache.swift`), too short. Over 8 KB it is cut at a paragraph.
- **Drawn** by `Content`, for `life.thread.ended` only: `AnswerPart.parts` with `MarkdownView(isAnswer: true)`, the chat's own text, scrolling past 520 pt as cards do. Without a kept answer: title and text as today.
- **Blocks:** `place` as in the chat (`PlaceBlock` moves to `LifeUI`). `phrase` as its two lines, without the voice. `visual` as its `fallback` words. `which_person` as names. `question` as a list to read, until PR 2. `items`, `pictures` and `settings` need the app's stores: one line says what is there, and a tap opens it.
- **The dead Stop:** an answered or failed push takes `life.thread.ended` even when the read failed.
- **Deleting an exchange removes its notification.** The deletion that clears a thread entry (`apps/server/src/agent-service/store/thread-writes.ts:307`) also sends its push id through the background push that already takes cards away (`notifyRemovals`, `apps/server/src/phone-push/voice-server-push.ts:202`), and the ids of the entries that share its answer. The phone's handler (`apps/ios/Life/Root/LifeApp.swift:544`) removes thread notifications with those ids.
  `NotificationRoute.pushId` **stays nil for thread notifications**: every read of the open cards removes any notification whose `pushId` is not an open card (`apps/ios/Life/Connector/LifeStore.swift:480`), so giving threads one there would wipe every answer. The handler compares the notification's raw push id instead.
  iOS may hold a background push or not wake a force-quit app, so the next thread read, which already carries what was deleted (`Thread:1007`), removes them too. `SECURITY.md` says the notification keeps the answer, how it goes, and this delay.

Rejected: reading Life from the view (it has no token, and Apple advises against it); a web view for visuals (memory).

## PR 2: no hidden choice, then a question's buttons

### Hidden card options

`actions` gives places to options first (the recommended one first, as now), then Reply…, then Later. When an option can't be a button, one line under the card names it: "In Life: Pay by card, I paid". A several-pick card says "Pick several in Life". The Watch and a collapsed notification keep their category's buttons.

### A question in an answer

- **Banner:** the question's own words, instead of the answer's first 180 characters.
- **Buttons:** one question, one pick, still open: its 2 to 4 answers, the recommended one first, then Reply if there is room. Several questions or several picks: a list to read, "Answer in Life", and Reply. Reply opens Life, as today (`docs/product.md:100`).
- **Which entry asks.** When an ask was answered inside another's reply, the words come from that other entry (`Wire/ThreadNotification.swift:104`) while the notification keeps its own ask's id. The question belongs to **the entry that holds the answer**: `Service` keeps that id too, and `openQuestions`, the check and the key use it.
- **Still open?** `read_life_conversation` by push id also returns `openQuestions`, as the page read does (`apps/server/src/host/life-thread/life-thread.ts:888`, missing at `:577`).
- **The door is the chat's own.** A new case in `actOnNotification` (`Thread:1547`) reads the exchange again, checks the question is open and still offers those words, then asks with `QuestionReply.key(entry: holder, reply: 0)`. An open question has no reply yet, so 0 is right, and two taps or two devices make one ask. The server knows a tap by that key (`isQuestionAskKey`): no `sendNow`, no deletion. No new send.
- **No longer open, or changed:** "That question is closed. Open Life to see it."

### A tap on a locked phone, with Life closed

Two bugs wait here today:

1. `actOnNotification` returns once `ask()` has queued the words (`Thread:1564`; the delivery is a separate task, `:1362`), and the notifier ends its background time (`Notifier:338`). iOS can suspend the app before the words leave.
2. If the app stays awake, its open stream counts as a listener, so `owePushIfAway` (`main:352`) sends nothing: Life answers and nobody is told.

The fix:

- **The phone waits for Life to have the words:** `actOnNotification` returns after the stream's first `received` line, which the server says once the entry is stored (`main:927`), or when the delivery ends. The background time covers that.
- **The ask says it came from a notification,** one new optional field beside `tap`. The call that carries it never counts as a listener (`main:903`, and `:825` for a retry), so its outcome is always pushed. Life opened meanwhile joins as an ordinary listener, as now.
- **What replaces the notification:** accepted, "Life has your answer" and the words tapped, silent, no buttons. Not accepted in time, "Not sent yet. Open Life to send it.": the ask stays queued under its key, and Life sends it when it opens, as any ask written offline.

Chosen over closing the stream after `received`: a quick answer could settle before the close reaches the server, and a suspended phone may never close it. The field has neither race. Reply gets none of this: it opens Life, which listens.

## PR 3: every agent is told

Once PR 2's build is on his phone. Facts only: the model judges when to use them.

- **As an agent writes a card.** The `shown` preview it gets back says today "Answers: …" (`apps/server/src/memory/owner-requests/owner-request-preview.ts:134`), never the notification's buttons. One line more, from the same rule as the phone's: "Held-open notification: [Tuesday] [Thursday] [Reply…] [Later]. Only in Life: [Pay by card]". One table of made-up cards and their expected buttons is read by the Swift test and by `scripts/gates/owner-request-preview-parity.test.ts`, so the two never drift.
- **The main session,** in "What {{owner}} sees" (`prompts/main-session.v31.md:9`), the next free version (#5138 takes v32):

> When {{owner}} has left the chat, or asked by voice, your reply also arrives as a notification. The banner is plain text: the question you end on, else about the first 180 characters. Held open it shows the reply with its Markdown, a place, a phrase, and a visual as its `fallback` words; pictures, lists and settings are one line that opens the app. One `life:question` with one pick has its answers as buttons there, without opening Life; several questions, or several picks, are answered in Life. A request card shows its exact draft and up to four buttons, its options first; several picks, Face ID, signing in and confirming a payment happen in Life. The card's `shown` says which buttons it got.

## Try on his iPhone before the design depends on it

| Question | If no |
|---|---|
| Does a notification with the same identifier redraw one that is open, and may its category change? "Life heard you", held open, becomes the answer that way | It changes at the next opening. Nothing else depends on it |
| Locked, Life killed, tap an answer: do the words reach Life in the background time? | The buttons open Life instead |
| Does a long answer with a table draw without iOS ending the view? | A lower cut than 8 KB, and tables as text |

## Checks

`simctl push` with the kept fields already in a made-up payload (4 KB at most) shows the view without the service, which can't reach the fake Life inside the app. Light, dark, largest text.

| What | Seen on the simulator | Tests that would prove it wrong |
|---|---|---|
| Answer | A list, a table, a place and a visual, beside the same in the chat | A fence or raw Markdown left; no kept answer; one over 8 KB |
| Dead Stop | A failed read of an answered push offers Reply only | The fallback's category per kind |
| Deletion | | A removed id takes the thread notification; a read of the open cards leaves it alone; the shared answer's ids are sent |
| Card options | Cards with 2, 3 and 4 options, one with a payment, one several-pick | Every option is a button or named, for every made-up card |
| Question | 2, 3 and 4 answers; several questions | Two taps make one ask; a closed question asks nothing; a shared reply uses the holder's id for the check and the key |
| Locked tap | | Phone: returns only after `received`, and an unreachable Life says "Not sent yet". Server: an ask from a notification is pushed with its stream open, and after a retry; an ordinary ask with a listener is not |
| Agents told | | The parity table; main-session cases: an away ask that needs a choice ends on one question, one that doesn't asks nothing |

The service itself, deletion and the locked tap are proven on his iPhone: the app skips removals in a fake-Life run (`apps/ios/Life/Connector/LifeStore.swift:496`).

## Settled

- The banner shows the question. Reply to an answer opens Life. A visual shows its `fallback` words.
- Cut: buttons that follow a card's state while it is open, and keeping the buttons to retry. A tap on a closed card is refused, and the result opens Life.
- Cut: a reminder case. The Matters thread adds its own category and view.
- **Android is out of scope.** Its follow-up is the same three things on #5049 (a card answered from its notification) and #5127 (pushes with the app closed): the answer drawn whole, a question's buttons, options first. Until then the facts told to agents are the iPhone's.

## Milestones

- [ ] Pictures of the answer, the question and "In Life: …", for the owner's yes · R00
- [ ] The three tries on his iPhone · R01
- [ ] PR 1: the answer as in the chat, the dead Stop, deletion · R02
- [ ] PR 2: options first, then a question's buttons and the locked tap · R03
- [ ] PR 3: the preview and the main session · R04

Each PR updates `docs/product.md`, `docs/glossary.md` and `SECURITY.md` where it changes what is true. PR 3 bumps a prompt version, which needs the owner's yes and a paid run of its cases.

**Order:** after `thread/shown-card-only` and #5138, which changes `ThreadNotification.swift`, `IncidentNotifier.swift` and the prompt. The ask's fields are strict (`apps/server/src/wire/main-session-wire.ts:666`): an older server refuses the new one, so the server's half of PR 2 must be running before the phone's build arrives.

**Recovery:** nothing stored changes shape. A notification from before the build keeps no answer and shows its title and text.
