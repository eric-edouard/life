# Rich notifications [READY]

Created: 2026-12-23
Updated: 2026-12-23
Branch: `thread/rich-notifications`
PRs: none yet

**Goal (the owner, 23 Dec 2026):** "are they really rich of like the different options … a nice custom UI based on the type of notifications … properly unhobbled? … agents know that they can also like send rich notifications … if the user is not on their phone".

**Today in one line:** an agent's card is already rich. Life's own answer is flat text cut at 180 characters, and a question at its end disappears from it.

**Done when:** held open, an answer reads as in the chat, its question is answered with one tap without opening Life, no button on an open notification is dead, and the main session knows all this when it writes.

## Today, and what changes

Paths: `Content` = `apps/ios/NotificationContent`, `Service` = `apps/ios/NotificationService/NotificationService.swift`, `Wire` = `apps/ios/LifeWire/Sources/LifeWire/Models`, `Notifier` = `apps/ios/Life/Pendant/IncidentNotifier.swift`.

| Kind | Held open today | Changes |
|---|---|---|
| Chat draft | Bubbles whole; Send, Edit…, Later (`Wire/DraftReadyNotification.swift:25`, `Content/NotificationCardView.swift:106`). Send refuses changed words (`:58`) | Buttons go when the card leaves (outcome 3). Send and its checks stay |
| Mail draft | An ordinary card: `DraftView`, and Send when eligible (`Content/NotificationCardView.swift:44`, `Wire/OwnerRequestNotification.swift:243`) | Same |
| Question from an agent (a card) | Its options are **already buttons**, up to 4 with Reply… and Later (`Wire/OwnerRequestNotification.swift:292`). Several-pick, voice and Face ID stay in the app (`:231`) | Same, plus a retry when Life was not reached |
| Sign-in | Card, Later (`:158`). Its form is in the app | Same |
| Payment | Card with its code. "I paid" stays in the app, so an old notification never confirms a payment (`:226`) | Same |
| Broken setup | Card, Fix it (`:293`) | Same |
| **Answer** | System text, 180 characters, every block stripped; Reply (`Wire/ThreadNotification.swift:57`, `:94`, `:128`) | Drawn as in the chat |
| **Question in an answer** (`life:question`) | Not shown at all | Its answers are buttons |
| Heard, failed | System text; Reply, and Stop while it runs (`Notifier:95`) | Same look through the new view. **Bug fixed:** when the phone can't read the answer in time, the notification keeps the running one's Stop, which can do nothing (`Service:231`) |
| Reminder | System text; Done, Later, Reply (`Notifier:101`) | The same words and buttons, through the new view, ready for the Matters thread |
| Notice: calendar, exact alert, update, pendant, computer out of reach | System text; calendar has Remove and Open in Calendar (`Notifier:90`) | None: one line needs no view |

An answer notifies when the ask was spoken, or when no phone is listening to a typed one any more (`apps/server/src/agent-service/main-session/main-session.ts:352`). That stays.

## What iOS allows

| Question | Answer | Source |
|---|---|---|
| How many buttons | Up to 4 held open, the first 2 on a banner | HIG "Notifications"; `UNNotificationCategory.actions` |
| Can an open notification change its buttons | **Yes**, "dynamically from anywhere in your content extension code", or remove them all | `NSExtensionContext.notificationActions` (iOS 12, read and write); WWDC18 session 710, read from a third-party transcript |
| Can a tap leave it open | Yes, `.doNotDismiss`, but then the extension handles the tap and the app never gets it | `UNNotificationContentExtensionResponseOption` |
| New content while open | `didReceive` runs again for a notification with the same thread identifier | `UNNotificationContentExtension` header |
| Buttons inside the view | Allowed, but only the system's buttons reach the app without opening it | same header: `performNotificationDefaultAction` is the only call to the app |
| Network from the view | Apple says to draw from the notification and the app group, not the network | "Customizing the Appearance of Notifications" |
| Time to read before showing | About 30 s | "Modifying content in newly delivered notifications" |
| Memory | Apple gives no number, only "significantly lower" than an app's. So: no web view | App Extension Programming Guide |
| Locked phone | With previews hidden, only the title (`.hiddenPreviewsShowTitle`). Our answer buttons ask for an unlock first (`.authenticationRequired`) | `UNNotificationCategoryOptions`, `UNNotificationActionOptions` |

**The push stays ids only:** kind, level, opaque push id, fixed words per kind (`apps/push-relay/apns-request.ts:316`). The phone reads the words from the computer itself. No relay change.

## Approach

### 1. An answer drawn as in the chat · R02

- `Service` keeps the answer on its notification (`userInfo`), as cards already do. The app group's copy lasts 10 minutes (`Wire/ThreadNotificationCache.swift`), too short for a notification held open an hour later. Over 8 KB it is cut at a paragraph.
- `Content` draws its parts (`AnswerPart.parts`) with `MarkdownView(isAnswer: true)`, the chat's own text. It scrolls past 520 pt, as cards do.
- Blocks: `place` as in the chat (`PlaceBlock` moves to `LifeUI`, 46 lines). `phrase` as its two lines, without the voice. `visual` as its `fallback` words, which the app already shows wherever it doesn't run one. `which_person` as names. `items`, `pictures` and `settings` need the app's stores: one line says what is there, and a tap opens it.
- `SECURITY.md` says the notification now keeps the whole answer until iOS removes it, and deleting the exchange in Life removes its notification.

Rejected: reading Life from the view (it has no token today, and Apple advises against it); a web view for visuals (memory).

### 2. A question's answers as buttons · R03

- Only for one question with one pick, still open. Its 2 to 4 answers, the recommended one first; Reply too when there are 3 or fewer. Never an answer left out silently.
- Several questions, or several picks: drawn as a list to read, with Reply. A tap opens the question in the chat.
- `read_life_conversation` by push id also returns `openQuestions`, as the page read already does (`apps/server/src/host/life-thread/life-thread.ts:888`, missing at `:577`).
- **The door is the chat's own.** A new case in `LifeThread.actOnNotification` (`apps/ios/Kit/Sources/LifeThreadState/Thread/LifeThread.swift:1547`) reads the exchange again, checks the question is open and still offers those words, then asks with `QuestionReply.key`, the key a tap in the chat uses. So the server takes a second tap for the same one, and knows the words are Life's own (`isQuestionAskKey`): **no `sendNow`, no deletion**, as `acts-and-sends.md` says. No new tool, no new send.

### 3. No dead buttons · R04

| What happens | The open notification |
|---|---|
| He taps an answer | It closes, the app answers in the background, and the result takes its place without buttons. Already so for cards (`Notifier:446`); questions join |
| Answered or withdrawn elsewhere, changed by him, or lapsed | Buttons go. One line: "This isn't waiting any more. Open Life to see it." |
| The answer arrives while "Life heard you" is open | Same push id: it redraws with the answer's buttons, and Stop goes |
| Another notification of the same thread arrives | **Ignored.** Today it would replace the card under his finger, Send included |
| Life can't be reached when he taps | If the app knows nothing left the phone, the result says "Couldn't reach your computer. Nothing changed." and **keeps the buttons**. A send, or any doubt, keeps today's words and no buttons |

How it learns: the app already gets a background push with the ids of cards that left, and removes their notifications (`apps/ios/Life/Connector/LifeStore.swift:491`). That one function also writes those ids (the last 50) to the app group and pings the extension, as `AppGroup.pingThreadCached` does the other way. The view reads them on opening and on each ping. A question answered in the chat goes through the same function.

Limit: if he force-quit Life, iOS may not wake it, and the buttons stay until tapped. The tap is then refused by the checks above. That is why the checks stay in the app and the server.

### 4. The main session knows · R05

Facts added to "What {{owner}} sees" (`prompts/main-session.v31.md:9`), as **v33**, after #5138 lands v32:

> When {{owner}} has left the chat, or asked by voice, your reply also arrives as a notification. Its banner shows plain text, about the first 180 characters, or the question you end on. Held open it shows the whole reply: Markdown, a place, a phrase, and a visual as its `fallback` words. Pictures, lists and settings show there as one line that opens the app. One `life:question` with one pick becomes buttons there, answered without opening Life; several questions, or several picks, open the chat. A request card's options and exact draft can be answered from its notification too.

No rule on when to use it: the model judges. The sentence on the banner follows choice 1 below.

### 5. The seam for reminders · R01

One switch in `LifeWire`, from what the notification kept: `ExpandedNotification` = `card`, `draftReady`, `answer`, `reminder`, `plain`. Each case gives its view and its buttons; `NotificationViewController` only hosts them. `life.reminder` is registered from the start and draws its title and line as today.

The Matters thread then replaces the `reminder` view, and turns Later into its moments with `.doNotDismiss` and new buttons, as its approved design says ("the expanded view changes its actions without closing", `docs/design/2026-12-23-reminders`). It touches no other kind.

## How each is seen on the simulator

The fake Life of the phone tests runs inside the app, so the notification service can't read it. The view draws only from the notification, so `simctl push` with the kept fields already in a made-up payload (4 KB at most) shows it without the service. Light, dark, largest text. The app skips removing notifications in a fake-Life run, because the simulator's
notification center "may never answer" (`LifeStore.swift:496`): if that still holds, the removal rows are proven on the iPhone.

| Outcome | What must be seen | What would prove it wrong |
|---|---|---|
| 1 | An answer with a list, a table, a place and a visual, beside the same one in the chat | A fence, raw Markdown, or an empty view |
| 2 | 2, 3 and 4 answers; tapping one makes one ask, with the question's key, in the fake Life's `calls.jsonl` | Two asks after two taps, or an ordinary key |
| 3 | Open a card, push its removal: buttons go while it is open. Push another card: nothing moves. Stop the fake Life, tap: buttons kept | Any button left that does nothing |
| 4 | Main-session cases: an away ask that needs a choice ends on one question; one that doesn't, asks nothing | A question added where none helps |
| 5 | A reminder looks and answers as before | Any change |

Unit tests: the buttons per kind and state, the kept answer read back, a question closed between the push and the tap, `push-categories.test.ts` extended to the thread kinds. The service itself (reading Life, then writing the kept answer) is proven on the owner's iPhone with one real answer.

## Milestones

- [ ] Pictures of the answer, the question and the "no longer waiting" state, for the owner's yes · R00
- [ ] The switch, the thread kinds registered, the dead Stop fixed · R01
- [ ] An answer drawn as in the chat · R02
- [ ] A question's answers as buttons · R03
- [ ] Buttons follow the state · R04
- [ ] The main session is told, v33, with its measured cases · R05
- [ ] `docs/product.md`, `SECURITY.md`, `docs/glossary.md` say what is true, each in the PR that makes it so · R06

Two PRs: R01 to R04 in one app build, then R05 once that build is on his phone, so the prompt never promises what the phone can't do.

**Order:** after #5138, which changes `ThreadNotification.swift`, `IncidentNotifier.swift` and the prompt. The Matters thread's reminder look comes after R01.

**Recovery:** nothing stored changes shape. A notification from before the build keeps no answer and shows its title and text.

**Needs the owner's yes:** the pictures (R00) and the prompt version (R05, a paid run of the main-session cases).

**Try first, cheapest risk:** whether a second `didReceive` and a ping reach an open view on iOS 27, and which notification a tap names when another has just arrived. If the ping doesn't arrive, R04 reads the ids on opening only.

## Choices for the owner

1. **The banner when Life asks something.** Default: the question itself, since that is what needs him. Otherwise: the answer's first words, as today, and the question only when held open.
2. **Reply to an answer.** Default: it opens Life, as today and as the reminders plan keeps it. Otherwise: it sends from the lock screen after an unlock and Life stays closed, as Reply… on a card does.
3. **A visual in the notification.** Default: its words, with a tap to see it drawn. Otherwise: a still picture of it, which someone must draw before the notification arrives: a project of its own.
