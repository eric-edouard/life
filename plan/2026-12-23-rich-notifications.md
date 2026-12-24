# Rich notifications [IMPLEMENTING]

Created: 2026-12-23
Updated: 2026-12-23, PR 1 built on main after #5189, #5195 and prompt v33
Branch: `thread/rich-notifications`
PRs: none yet. Done first, on its own: an open notification answers only the card it shows (#5189)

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

- **Kept on the notification.** `Service` puts the answer in `userInfo`, as cards already do. The app group's copy (`ThreadNotificationCache`) is read for 10 minutes only, too short; it stays on disk until a later push replaces it, so both removal paths drop it. Over 8,000 bytes it is cut at a paragraph and says "The rest is in Life."; a question block is always kept whole. A visual is kept as its `fallback` words, before measuring: its page alone can be 64 KB.
- **The holder's id is kept too.** When an ask was answered inside another's reply, the words come from that other entry (`Wire/ThreadNotification.swift:104`), but the notification keeps only its own ask's id. It keeps both from this PR on: deletion needs the holder's now, the question's buttons later.
- **Drawn** by `Content`, for `life.thread.ended` only: `AnswerPart.parts` with `MarkdownView(isAnswer: true)`, the chat's own text, scrolling past 0.42 of the screen's height, as cards do (taller, and iOS opens it cut at its top). Its height is measured again when the Markdown is read, a moment after the first frame. Without a kept answer: title and text as today.
- **Blocks:** `place` as in the chat (`PlaceBlock` moves to `LifeUI`). `phrase` as its two lines, without the voice. `visual` as its `fallback` words. `which_person` as names. `question` as a list to read, until PR 2b. A place's whole tile opens Apple Maps: an extension can't ask which maps apps are there. `items`, `pictures` and `settings` need the app's stores: one line says what is there, and a tap opens it.
- **The dead Stop:** an answered or failed push takes `life.thread.ended` even when the read failed.
- **Deleting an exchange removes its notification.**
  - *Which ids.* `threadPushIdOf(id)` for the entry and for every ask that shares its answer; for a reminder's ring, `reminderPushIdOf` alone. One place works them out, in the write that blanks an entry (`pushIdsShowing`, `apps/server/src/agent-service/store/thread-writes.ts`), from the reminder's own row: `readRows` hides a deleted one. A deleted reminder owes its own id, ringing or not.
  - *When.* The blanking often runs inside a caller's transaction, so nothing is sent from there. It **owes** the removals in the same transaction (`oweRemovals`, a `cursor` row), and the tick sends them after the commit through `notifyRemovals` and retries those that failed, for a day. #5195's one-shot `tellRingingPhones` stays for answers and changes; a deletion no longer uses it.
  - *On the phone.* The handler also takes thread notifications whose raw push id is named, their results too (`NotificationRoute.isTaken`); a card's result stays. Life sends the same push when a reminder is answered or changed (#5195), so its ring goes from his other phones by this path as well. `replace` drops the kept answer.
  - *`NotificationRoute.pushId` stays nil for thread notifications:* every read of the open cards removes any notification whose `pushId` is not an open card, so an id there would wipe every answer.
  - *If the push never lands* (iOS may hold it, or not wake a force-quit app), the next thread read, which carries what was deleted, removes by the entry's id or the holder's. `SECURITY.md` says the notification keeps the answer, how it goes, and this delay.
- **Also in PR 1:** a draft-ready notification names its network, as its subtitle ("WhatsApp"): nothing new in its stored details, its title unchanged.

Rejected: reading Life from the view (it has no token, and Apple advises against it); a web view for visuals (memory).

## PR 2a and 2b: no hidden choice, then a question's buttons

**2a is the server's half, 2b the phone's.** The ask's fields are strict (`apps/server/src/wire/main-session-wire.ts:666`), so an older server refuses the new one. 2a is released to the Mac first; 2b lands only once the Mac runs it.

### Hidden card options · 2b

`actions` gives places to options first (the recommended one first, as now), then Reply…, then Later. When an option can't be a button, one line under the card names it: "In Life: Pay by card, I paid". Four options leave no place for Reply… and Later, so the line names those in words too: "In Life: your own words, or later". A several-pick card says "Pick several in Life". The Watch and a collapsed notification keep their category's buttons.

### A question in an answer · 2b

- **Banner:** the question's own words, instead of the answer's first 180 characters.
- **Buttons:** one question, one pick: its 2 to 4 answers, the recommended one first, then Reply… if there is room (four answers: the view says "In Life: your own words"). The push's read carries no open questions, so a question closed meanwhile still has buttons; the tap is then refused and says so. Several questions or several picks: a list to read, "Answer in Life", Reply… and Open Life. Reply opens Life, as today (`docs/product.md`). An ended answer always has those two, set again by the expanded view: iOS opens the keyboard over it when the text reply is only the category's.
- **Which entry asks.** The one that holds the answer (its id is kept since PR 1): the key and the server's check use it.
- **Queue first, no read before.** A Reply whose read fails is already queued, but the read takes up to 10 s of background time that the send needs. So a tapped answer reads nothing: the phone checks the pairing stamp, takes the question and the holder's id from the notification, checks those words are one of its answers, and queues the ask at once with `QuestionReply.key(entry: holder, reply: 0)`. A tap only ever uses that first reply: a later reply sent marked would be refused because the first ended.
- **Already waiting under that key:** the same words are marked, sent now and waited on; other words queue nothing and the notification says it was already answered in Life.
- **The saved ask** keeps the notification's identifier and what replaces it (`ThreadEntry.tapped`), so every attempt (reconnect, the next foreground, after a relaunch) handles `received` and `question_closed`. The tap returns only once the save is on disk; the thread's cache has the system's default protection, writable on a locked phone after its first unlock.
- **Its title** is the chat's own for the same tap (`Thread:480`): the holder's ask, and the last 200 characters before its question. `Service` works it out and keeps it, so "Train" never arrives without what it answers.
- **What replaces the notification,** silent, without buttons:

  | What happened | It says |
  |---|---|
  | Life has the words | "Life has your answer" and the words tapped |
  | Not in time, or out of reach | "Not sent yet. Open Life to send it." The ask stays queued under its key |
  | Life refused it as `question_closed` | "That question is closed. Open Life to see it." The queued ask is dropped, or the chat would show the question as answered by words Life never took. No other error drops it |

- **The background time** lasts until the stream's first `received` line, which the server says once the entry is stored (`main:927`), or until the attempt ends or 20 s pass. A tap joining an ask that already ended gets only its stored answer: that counts as delivery. Today it ends as soon as the words are queued (`Thread:1564`, `Notifier:338`), and iOS can suspend the app before they leave.

### An ask that came from a notification · 2a

One new optional field beside `tap`, sent with these taps only, plus its line in `KNOWN_V0_14_0_ARG_GAPS` (`apps/server/src/host/http/mcp-compat-gate.test.ts:416`). Nobody is looking at the chat, so **such an ask owes its own push for every ending**, whoever listens.

- **Stored with the entry,** in the write that opens it, the way `markRequestClosed` marks one (`apps/server/src/agent-service/store/thread-writes.ts:34`), so it outlives a restart.
- **Owed in one place:** `recordThreadEntryOutcome` already owes the push of a spoken ask (`:218`); a marked one joins it. `oweThreadPush` keeps one push per entry, so `owePushIfAway` adding its own changes nothing.

| Ending, unpushed today | What 2a does |
|---|---|
| Refused before the turn (`main:428`): the entry is left open, so nothing is owed | A marked ask ends there, as a spoken one does |
| Answered inside another ask's reply (`main:341`): only the other is told | Owed by the same rule, under its own id; the phone reads the shared answer by it |
| The host restarts after `received`, before a turn is claimed: the entry has no turn, so the restart's sweep (`apps/server/src/agent-service/agent-turns/settle-agent-turn.ts:281`) never sees it | On the first tick after a start, a marked entry with no turn and no ending ends as cut by the restart, unless a retry from the phone is already running it |

- **A closed question is refused here,** for marked asks only: after the replay of a stored key and before the entry is opened (`main:861` to `:911`), when `openQuestionsOf` no longer holds the entry in its key. "Not right?" in the chat still answers a settled question. A key already used with other words is refused already (`apps/server/src/agent-service/main-session/stored-ask-answers.ts:50`), so a tap on an old notification never replaces an answer given in the chat.
- **A steer still undecided when its turn settles** leaves the turn with its entry open (2a shipped without this; fixed with 2b): refused, the next turn answers it; taken, it ends as that turn did. It owes one push either way.
- **What a tap may do does not change:** the key says the words are Life's own (`isQuestionAskKey`): no `sendNow`, no deletion.

Rejected: not counting its stream as a listener. It covers a turn that ends normally, and none of the three rows above.

## PR 3: every agent is told

Once 2b's build is on his phone. Facts only: the model judges when to use them.

- **As an agent writes a card.** The `shown` preview it gets back says today "Answers: …" (`apps/server/src/memory/owner-requests/owner-request-preview.ts:134`), never the notification's buttons. One line more, from the same rule as the phone's: "Held-open notification: [Tuesday] [Thursday] [Reply…] [Later]. Only in Life: [Pay by card]", or "Only in Life: his own words, later". One table of made-up cards and their expected buttons is read by the Swift test and by `scripts/gates/owner-request-preview-parity.test.ts`, so the two never drift.
- **The main session,** in "What {{owner}} sees" (`prompts/main-session.v33.md`), the next free version:

> When {{owner}} has left the chat, or asked by voice, your reply also arrives as a notification. The banner is plain text: the question you end on, else about the first 180 characters. Held open it shows the reply with its Markdown, a place, a phrase, and a visual as its `fallback` words; pictures, lists and settings are one line that opens the app. One `life:question` with one pick has its answers as buttons there, without opening Life; several questions, or several picks, are answered in Life. A request card shows its exact draft and up to four buttons, its options first; several picks, Face ID, signing in and confirming a payment happen in Life. The card's `shown` says which buttons it got.

## Try on his iPhone before the design depends on it

| Question | If no |
|---|---|
| Locked, Life killed, tap an answer: do the words reach Life in the background time? | The ask is queued, so nothing is lost; the buttons open Life instead |
| Does a long answer with a table draw without iOS ending the view? | A lower cut than 8 KB, and tables as text |

An open notification never changes: since #5189 the view keeps the one he opened.

## Checks

`simctl push` with the kept fields already in a made-up payload (4 KB at most) shows the view without the service, which can't reach the fake Life inside the app. Light, dark, largest text.

| What | Seen on the simulator | Tests that would prove it wrong |
|---|---|---|
| Answer | A list, a table, a place and a visual, beside the same in the chat | A fence or raw Markdown left; no kept answer; one over 8 KB |
| Dead Stop | A failed read of an answered push offers Reply only | The fallback's category per kind |
| Deletion | | A named id takes the thread notification, its result too, and leaves cards' results; a read of the open cards leaves threads alone; a shared answer goes with its holder, by push and by the next read; a reminder's id is its own; a rolled-back blanking sends nothing; a failed push is sent again |
| Card options | Cards with 2, 3 and 4 options, one with a payment, one several-pick | Every option, and own words and Later, is a button or named, for every made-up card |
| Question | 2, 3 and 4 answers; several questions | Two taps make one ask; no read before it; a dead network keeps the words queued; the title is the chat's; another pairing asks nothing; a refusal leaves nothing queued; an answer over 8 KB keeps its question |
| Marked ask (2a) | | One push for each: a normal end with its stream open, refused before the turn, answered in another's reply, a restart after `received`. Closed question refused, "Not right?" still taken, the same key and words replayed. An unmarked ask with a listener owes nothing |
| Locked tap (2b) | | Returns only after `received`; an unreachable Life says "Not sent yet" |
| Agents told | | The parity table; main-session cases: an away ask that needs a choice ends on one question, one that doesn't asks nothing |

The service itself, deletion and the locked tap are proven on his iPhone: the app skips removals in a fake-Life run (`apps/ios/Life/Connector/LifeStore.swift:496`).

## Settled

- The banner shows the question. Reply to an answer opens Life. A visual shows its `fallback` words.
- Cut: buttons that follow a card's state while it is open, and keeping the buttons to retry. A tap on a closed card is refused, and the result opens Life.
- Cut: a reminder case. The Matters thread adds its own category and view.
- **Android is out of scope.** Its follow-up is the same three things on #5049 (a card answered from its notification) and #5127 (pushes with the app closed): the answer drawn whole, a question's buttons, options first. Until then the facts told to agents are the iPhone's.

## Milestones

- [x] Pictures of the answer, the question and "In Life: …": the owner said go, 23 Dec 2026 · R00
- [ ] The two tries on his iPhone · R01 (open: nothing here was run on a real iPhone, so the locked tap and a long table are unproven)
- [x] PR 1: the answer as in the chat, the dead Stop, deletion · R02 (lands in one PR with 2b)
- [x] PR 2a: the marked ask on the server, released to the Mac · R03
- [x] PR 2b: options first, a question's buttons and the locked tap · R04 (the locked tap waits on R01)
- [ ] PR 3: the preview and the main session · R05 (open: after 2b's build is on his phone)

Each PR updates `docs/product.md`, `docs/glossary.md` and `SECURITY.md` where it changes what is true. PR 3 bumps a prompt version, which needs the owner's yes and a paid run of its cases.

**Order:** PR 1 lands alone; 2a before 2b.

**Recovery:** the owed removals and the ask's mark are new rows in the agent service's `cursor` table, with nothing to convert. A notification from before the build keeps no answer and shows its title and text.
