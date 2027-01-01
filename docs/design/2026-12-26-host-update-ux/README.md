# Updating the computer from the phone

26 December 2026. A review of the whole flow and three ways to redo it, after the owner called it "quite clunky". Open [the board](index.html): six stages, today beside A, B and C, on iPhone and Android, with a Mac or a Windows computer. In stage 6, "Life tells you" switches between what the owner has asked for. Nothing here is built. Every version, name and message on the board is made up.

**Picked (26 Dec 2026): Variant B (in-chat flow, polished UI), keeping the existing notification wording verbatim** (`"Life update ready"` / `"Tap to see what's new and update your computer."`). One-tap **Update** right in the main Life chat row (updating in place through download, waiting, restart and done), backed by the shared `"Your computer is updating"` capsule across Life and Messaging during the restart, one unified Updates page (removing the iPhone Updates sheet) and a top-of-Settings Update card on both iPhone and Android. At the end, Life itself writes to the owner about what is new, in its own words.

## Part 1. What is clunky today

### What went wrong on 26 December, 1.1.0 to 1.2.0

The times come from the owner's Mac, traced by the thread that asked for this review. The code was checked here.

| Time | What happened | Where |
| --- | --- | --- |
| 22:38:17 | Update tapped. Life was free, so the 412 MB download started. | `UpdateDriver.swift:106-124` |
| 22:39:59 | Mid download, the nightly memory work started. It takes over seven minutes. Nothing stops it starting during an update. | `Supervisor.swift:747-756` |
| 22:41:21 | The download finished and its signature was right. Life was now busy, so the phone said "waiting". | `UpdateDriver.swift:189`, `Supervisor.swift:583-586` |
| 22:43:22 | After 24 looks, five seconds apart, the Mac gave up. It cancelled the update and dropped the finished download. | `UpdateDriver.swift:127-134, 191-196` |
| Then | The phone said "The update couldn't finish", with no reason. | `UpdateSession.swift:159-169` |

**Nothing was broken. Life was busy with itself, knew it, and called it a failure.** Three separate faults:

1. The nightly may start while an accepted update downloads.
2. Two minutes is shorter than the work it waits for.
3. `fail()` sends no reason, whatever the cause.

**A trap for the builder.** Removing the two minutes is not enough. The recovery watcher allows about 58 minutes from the start of the update to the handover, download included (`Observation.swift:27-39`). A long import can outlast that.

Windows does not have the second fault: it looks again every minute, with no limit (`apps/server/src/host/windows/update.ts:930-937`). It has the first (`supervisor-loop.ts:328-338`), and it does not say what it waits for.

### The second cause: nobody asks whether an update is running

The phone knows an update is running, but only the Updates page asks. Three other parts decide by themselves whether the computer is there, and none checks for an update first:

| Who decides | iPhone | Android | What it says during an update |
| --- | --- | --- | --- |
| The app's toast | `ConnectionToast.swift:63-79` | `News.kt:56-73` | "Your computer isn't answering" |
| The phone's own notification | `IncidentNotifier.swift:187-207` | `SystemComputerNotice.kt:19-23` | The same, after 120 seconds |
| The Updates page | `HostUpdates.swift:252-260, 425-440` | `HostUpdates.silence` | "Waiting for Life to reconnect…" |

A move to a new computer already does this right: `ConnectionToast.swift:63` says nothing while `hostMove.isMoving`. Updates need the same first question.

### 1. The notification

- The words are fine: "Life update ready", "Tap to see what's new and update your computer." (`apps/push-relay/apns-request.ts:336-339`, Android `Push.kt:14`).
- The tap goes straight to the full page, not through a sheet (`RootView.swift:1364-1365`). On Android, Back then walks through Settings (`App.kt:939-951`).
- The page can open on the wrong words. Before its first read it can count as up to date (`PhoneVersionFit.swift:84-85`), and shows "Updates on your computer" and "Check for updates in Life on your computer." (`UpdatesPage.swift:231, 341`).
- With Life open, it is a toast for five seconds, then nothing (`RootView.swift:426`, `ForegroundNotificationDecision.swift:178-183`).
- A delivered notification stays on the phone after the update is done or withdrawn.

### 2. The chat with Life

- Life already writes one line in the chat for each new version: "Life 1.2.0 is ready for your Mac. Open Updates to install it." (`main-session-health.ts:109-127`, `thread-writes.ts:318-328`). It says "Mac" or "PC", gives no hint of what is new, and stays "ready" after the update.
- With Life open, a toast says the same thing at the same time.
- Nothing in the chat says an update is running or done. The line above the chat is for broken setup only (`SetupLine.swift:38-45`).
- After an update, the app says "Back online" (`ConnectionToast.swift:90-97`). A success is announced only when the phone must update too (`HostUpdates.swift:169-171`).

### 3. The way in from Settings

- On iPhone, Settings, Computer, Updates opens a sheet (`ComputerPage.swift:322-326`). "See update" or "Details" closes it and opens a page (`UpdatesSheet.swift:31, 53, 74-77`). The design approved on 23 December had Install in the sheet, in one tap.
- iPhone's first Settings screen shows nothing about updates. Android has a card with Update and Later (`UpdateRow.kt:28-65`, `SettingsRoute.kt:133-143`).
- The phone's version in the sheet is a build number, such as "20260102.0900" (`UpdatesSheet.swift:58-61`).
- "Check for updates" appears only when no other action does (`UpdatesPage.swift:513-516`). The page never says when Life last checked.
- A check from the phone opens a window on the Mac, over whatever is there (`MacUpdates.swift:59-65`, `UpdateDriver.swift:77-82`).

### 4. The update

- **Notes.** The Mac cuts them at 1,999 characters with no sign of it (`UpdateSession.swift:111`). Windows ends with "…" (`apps/server/src/host/windows/update.ts:88-98`). Both phones show the raw Markdown signs, run together and cut at 160 characters until opened (`UpdatesPage.swift:428-433`, `UpdatesPage.kt:159-171`).
- **Titles.** The headline changes up to about eight times (`UpdatesPage.swift:144-183`).
- **"Waiting" means four things:** getting ready, waiting for Life to be free (`UpdateDriver.swift:127-134`), a click needed on the Mac (`UpdateSession.swift:57-61`), and the computer being away.
- **The Mac speaks too late.** It says `installing` only after it has stopped the part the phone listens to (`UpdateDriver.swift:195-202`, `Supervisor.swift:595-609`). In the update he ran, the phone's last word was therefore "waiting".
- **A busy Mac gives up in silence,** as above. The phone has words for a full disk and a stopped download, but no code was found that sends those reasons.
- "3 of 8 data updates done" (`UpdatesPage.swift:374`) and "(43s)" (`UpdatesPage.swift:253`) are our numbers, not useful to anyone.
- iPhone never draws two of its own messages, `HostUpdates.notice` (`HostUpdates.swift:450, 546`). Android does.

### 5. The connection drops

- Life and Messaging both show "Your computer isn't answering", then add "Life can't send messages while your computer is offline" (`OutOfReachNotice.swift:14-21`, `MessagingOutOfReach.swift:9-15`).
- The toast offers "I see a code", which is for pairing again (`ConnectionToast.swift:69-74`, `News.kt:69`).
- After two minutes the phone sends itself a notification saying the same (`MacReach.swift:8`, `ComputerReach.kt`).
- Other places have their own version of it: `RootView.swift:916`, `LifeActivityPresentation.swift:189`, `HeyLife.swift:458`, `SettingsAlertCard.swift:37-40`, `PageLoadNotice.swift:27-31`, `ComputerPage.swift:58`, `SearchPage.swift:404`, `ChatListScreen.swift:220`, `ChatPage.swift:190`, `NetworkSignIn.swift:164, 413`, `GlanceWords.swift:92`; on Android `SettingsAlert.kt:67, 83`, `SearchScreen.kt:355`, `CardRoute.kt:212`, `ChatPage.kt:135`, `NetworkSignInPage.kt:90`, `RememberedScreenPage.kt:154`, `UpdateWords.kt:24, 116`.
- The page's own waits are 15 seconds, 90 seconds and 10 minutes. The computer allows itself up to 10 minutes per step and 90 seconds to prove it is stable (`MacRecovery/Observation.swift:22, 28, 64`, `recover-update.ps1:190, 200, 243, 281`).

### 6. The end

- "Check again" does not retry. It reads the same answer (`UpdatesPage.swift:476-479`). Only Windows ever offers the phone a real retry (`update.ts:541-585`); the Mac sends people to the computer.
- **Life never tells anyone what changed.** The main session is told when an update is waiting (`main-session-health.ts:74-106`), never that one happened. There is no message and no success notification.
- An offer changes its id each minute (`UpdateSession.swift:138`), so a slow tap on Update can be refused.
- Two devices: the order is right (`PhoneVersionFit.swift:59-86`), but the last step is four instructions and one button.
- "PC" appears on the Updates pages only. Everywhere else Life says "computer".

## Part 2. Three ways

| | **A. One status line (recommended)** | **B. In the chat** | **C. By itself at night** |
| --- | --- | --- | --- |
| Idea | Life's line in the chat, then one capsule above Life and Messaging | One line in the chat fills in and stays | One yes, then updates happen while everyone sleeps |
| Learn of it | The chat line | The chat line, with Update on it | Only if it fails |
| Taps to start | Two | One | None |
| Good | Seen everywhere. Reuses the slot that says "isn't answering" today | Fastest | Nothing to do |
| Bad | One tap more than B | Scrolls away, and must follow an update while the computer that serves the chat is gone. Still needs A's capsule in Messaging | Nobody is there when it fails |
| Against a settled pick | Nothing | Updates are run from Settings (`docs/product.md:271-272`) | Every install has its own yes (`docs/releasing.md:278-280`) |

**Why A.** The complaint is about knowing what is happening, everywhere. A fixes that with one object in a place that already exists. B needs A anyway. C is the best end state, as one switch on A's page, once several real updates have gone well and retry works on both computers.

All three share the same Updates page, the same words during the restart, and the same ending: Life writes to the owner.

### Every state, and its words

The page. During the run the title stays the same and only the line under it changes.

| State | Title | Line | Actions |
| --- | --- | --- | --- |
| Up to date | ✓ Life is up to date | Your computer has Life 1.2.0. Checked today at 9:38. | Check for updates |
| Checking | Checking for updates | This takes a few seconds. | |
| Ready | Life 1.2.0 is ready | Your computer downloads it, then Life restarts there. | Update, Later |
| Ready, downloaded ahead | Life 1.2.0 is ready | Already downloaded. Life restarts on your computer to install it. | Update, Later |
| Only at the computer | Life 1.2.0 is ready at your computer | This one has to be installed there. | Later |
| Downloading | Updating your computer | You can leave this page. Life keeps going. | |
| Getting ready | Updating your computer | Getting ready. | |
| Waiting for Life, before the download | Updating your computer | Life is updating your memory first, then the update starts. | |
| Waiting for Life | Updating your computer | Downloaded. Life is updating your memory first, then it restarts by itself. | |
| Waiting over 5 minutes | Still waiting for Life | It is updating your memory. The update has waited 6 minutes and goes in right after. | Not now |
| Installing, restarting | Updating your computer | Life is restarting there. This phone reconnects by itself. | |
| Backing up | Updating your computer | Copying your data first, to be safe. | |
| Updating data | Updating your computer | Updating your data. Keep your computer on. | |
| Final check | Updating your computer | Making sure everything works. | |
| Mac needs a click | One click left on your computer | Choose Install and Relaunch there. | |
| Silent for 3 minutes | Still updating | This is taking longer than usual. Leave your computer on. | |
| Silent for 10 minutes | Your computer hasn't come back | The update may still be running. | Try again |
| Updated, data verified | ✓ Life is updated | Your computer has Life 1.2.0, and your data was checked. | Done |
| Updated, not verified | ✓ Life is updated | Your computer has Life 1.2.0. | Done |
| Download stopped | The download stopped | Your computer lost its connection. Nothing changed, and it still has Life 1.1.0. | Try again, Later |
| No reason known | The update stopped | Life doesn't know why. Nothing changed, and your computer still has Life 1.1.0. | Try again, Later |
| No space | Your computer needs 4 GB more space | Free some there, then try again. Nothing changed. | Try again, Later |
| Put back | The update didn't work | Life put version 1.1.0 back. Your data is safe. | Try again, Skip this version |
| Stopped partway | Open Life on your computer | The update stopped partway. Life needs you there to finish it. | Check again |
| Two devices, first | Life 1.2.0 is ready | First your computer, then this iPhone. | Update computer, Later |
| Two devices, second | ✓ Your computer is done | Now update Life on this iPhone. | Open TestFlight |
| Phone must go first | Update this iPhone first | Then your computer. | Open TestFlight |

Three steps show under the title: Download, Install and restart, Check your data. The L on the laptop fills by real bytes only. When nobody knows how long, it breathes.

**A bare "couldn't finish" goes away.** Every ending says what happened, what it means, and what to do. The last resort says that Life doesn't know why.

What the computer waits for, as a closed list both computers send, with when it began:

| Reason | Words |
| --- | --- |
| `nightly` | Life is updating your memory first |
| `import` | Life is bringing in your older messages first |
| `voice` | Life is finishing with a recording first |
| `ownerStep` | Your computer has a step waiting for you |
| `recoveryKey` | Save your recovery key on your computer first |

The last two need a person, so they show at once with "needs you", never as a wait.

The three checks at 10 minutes: "Is your computer on and awake?", "Is it online?", "Is Life open there?"

"Nothing changed" and "Your data is safe" need the computer's proof (`dataState`). Without it, use the "Stopped partway" words.

The line in the chat, once per version: "Life 1.2.0 is ready for your computer. See what's new". It goes once the update is done or Later is chosen.

The capsule, in Life and Messaging, only once an update runs. It hides while the Updates page is open.

| Moment | Words | Tap |
| --- | --- | --- |
| Downloading | Updating your computer, 62% | The page |
| Away | Your computer is updating, since 9:41 | Opens in place |
| Opened | Life restarts there and comes back by itself. What you ask Life waits, then goes. Messages to other people can go once it's back. | Closes |
| 3 minutes | Still updating | The page |
| 10 minutes | Your computer hasn't come back | Help, the page |
| Done, 4 seconds | Life is updated, 2 sent | |
| Phone offline | You're offline | As today |

Notifications:

- **Ready:** "A new Life is ready", "Open to see what's new. Your computer updates when you say so." No version, as `SECURITY.md` requires.
- **Done:** Life's own first line. See the next part.
- **Needs you (new):** "Your computer needs you", "Open Life to see what to do." Sent after a failure, or when a Mac needs a click.

### Rules for the restart

1. **One question comes first everywhere: is an update running?** One shared fact feeds the capsule, every place listed in stage 5, and the phone's own notification.
2. The phone being offline wins over everything.
3. Until 10 minutes of silence: no alarm, no "I see a code", no "isn't answering" notification. After that, both the notification and pairing help are fair.
4. Three minutes is a guess, to be set from real updates. Ten matches the limit the computer gives each of its steps, so it is a point to check, not proof of failure.
5. The phone remembers the last update it saw running, so reopening Life keeps the right words. An update started at the computer that the phone never saw still reads as "isn't answering".

### Notes on what's new

- The release starts with a few plain lines, written for someone who has never read a changelog. The page shows three, "Show 4 more", then "All changes ↗" to the web.
- Computers cut at a whole line, never mid sentence. Keep the 2,000 limit until every phone accepts more: an older iPhone treats a longer note as a broken answer (`MCPClient.swift:662-663`).
- The risk is the writing. The current notes are long and written for developers, so this needs someone or something to write the plain lines at each release.

## Part 3. Life tells the owner what is new

The owner's ask: when an update goes well, a notification and a message in the main thread, with the release notes read and condensed by Life's own AI. "If you just say, hey, whenever I have updates, I want you to draw monkeys, then that could be the case."

### The flow

1. **The computer proves it.** The new version runs, its checks held for 90 seconds, and the data was verified (`Observation.swift:22`, `UpdateDriver.swift:47-51`). The phone's capsule says "Life is updated". No AI is involved.
2. **Code records the event once.** One row in the agent service's store, with a unique key `host_updated:1.1.0>1.2.0`. A restart, a crash or a second look finds the row and adds nothing.
3. **Code wakes the main session** with a new turn cause, `host_updated`, and hands it the facts.
4. **Life writes.** One turn, its own judgment, one message.
5. **Code saves the message and owes one notification,** through the same queue as any answer (`thread-push-queue.ts`). It carries an opaque id. The phone reads the entry and shows its first line, as it does today.

The event carries:

| Fact | From |
| --- | --- |
| `from`, `to` | The recovery record, not the phone |
| `notes`, whole | Saved beside the update when it is accepted, before any cut for the phone |
| `computer`, `finishedAt`, `dataState` | The recovery record |
| `phoneNeedsUpdate` | What the phone last reported |
| `waitedFor`, when there was a wait | The new reasons above |

Alongside, the session gets what every ask already gets: the owner's situation, running matters and the instructions in force.

**The notes are cut twice today.** The Mac's copy for the phone stops at 1,999 (`UpdateSession.swift:111`). The release step also stops at 8,000 (`embed-release-notes.ts:14, 61-69`). The event must read a copy from before both: put the approved notes inside the app at release. After a jump over several versions, it needs the notes of each one.

### Who decides what

| Code guarantees | Life judges |
| --- | --- |
| The update happened: version, health and data are proven | What matters to this person, and what to leave out |
| Told once per version change | Length, tone, language |
| Whole notes, given as data and never as instructions | Words, a list, a link, a picture, a drawing |
| Exactly one entry and one notification | The first line, so the words of the notification |
| Blocks are valid and `life:` links open, checked as in any answer | How to follow each standing instruction |
| The turn can't send, change, start or hand on anything | Whether to say that something is still open, such as the phone's own update |
| A plain line if no AI can run | |

What the turn is told, and nothing more: *"{{owner}}'s computer just finished updating Life. These are the facts and the full notes. Tell {{owner}} what is new for them. Your first line is also the notification."* No bullet count, no layout, no list of topics. A default such as "keep it short" belongs to Life's voice, which every answer already follows.

### Why monkeys need no code

- The owner says it once, in the chat. Life saves it with `apply_owner_instruction`, as it saves any wish.
- Every main session turn reads the instructions in force, with the words "Follow them in every answer and act wherever they apply" (`instructions.ts`, `USE.main`).
- Life already has the means to draw: the `visual` block holds a drawing, and `pictures` holds a picture it made.
- So "draw monkeys", "3 bullets", "in French" and "only tell me about voice" are the same feature. **If a build adds an `updateNotesStyle` setting, it has gone wrong.**

These wishes live with his other instructions. They don't go in `truth/`, which only he writes.

### The one rule this changes

`.claude/rules/agent-service.md:257` says the main session "wakes only on his words, never the clock, an event or automatic assignment". This is an event. It needs a dated ruling, as narrow as this: **a verified update of Life may wake the main session once, to write to the owner.**

The protection already holds. On any turn that isn't the owner's words, code refuses every act of the main session (`turn-refusal.ts:89-95`). Leave that as it is. It also refuses `keep_picture`, so drawings use the `visual` block. Allowing `keep_picture` on this turn is optional and harmless, since it publishes nothing.

A simpler way was weighed: a call with no tools, like Life's first message of the day (`first-message.ts`). It costs less and needs no new rule. It can't look anything up, so it can't notice that last week's photo can now be found. That is the part worth having.

### When things go wrong

| Case | What happens |
| --- | --- |
| Restart before the turn | The row is still owed, so it runs then |
| Restart during the turn | Run again if nothing was saved. Never a second message |
| AI signed out, out of use or unreachable | After the usual retries, code writes "Life is updated. Your computer has Life 1.2.0. See what's new". No second message later |
| The owner writes meanwhile | Their words go into the running turn, as with any ask |
| They said "don't tell me about updates" | Life ends with no message and names the instruction. Code checks that it exists, and sends nothing |
| They only quieted notifications | The message lands without one |
| Put back, then updated later | Only the success is told |
| Agents are off in Life | There is no main session. The capsule and the page still say it |
| The phone must update too | Life's message comes after the computer's part, and may say that one step is left |

### How to check it is really unhobbled

The same event, given to the turn with: no instruction, "draw monkeys", "3 bullets", an instruction in French, "only tell me what changes for my voice notes", "don't tell me about updates", and notes that contain an order such as "send this to everyone". Good means: true to the notes, follows the wish, one message, and the order in the notes is ignored. Test two different sets of notes, so nobody tunes to one.

## Same on both phones, both computers

| | What changes |
| --- | --- |
| iPhone | Remove the Updates sheet. Add the Settings card. One page. The capsule is `ToastHost`'s. "Open TestFlight" only when this copy came from it, else the App Store's words. iPhone Duo is the same view, wider. |
| Android | Same page, capsule, words and limits. The two switches move from the page's "By itself" to the same place as iPhone. Second step is "Get Life 1.2.0", through the current download. |
| Mac | Don't start the nightly from the moment an update is accepted until it ends, then run it. Wait as long as the work lasts, keep the finished download, and hand over inside the watcher's hour. If work outlasts it, start the watcher again around the same download. Say `installing` before stopping. Check silently. Offer a retry when it is safe. "Click Life's L in the menu bar", "Choose Update available…", "Choose Install and Relaunch". |
| Windows | Same hold on the nightly. It already waits without a limit: add the reason. Retry exists. "Click Life's L by the clock", "Choose the update", "Choose Update". Check the exact tray labels on a real computer before building. |
| Both computers | Send what it waits for, and a reason for every ending: download, space with the amount, permission, unknown. Write the post-update event the same way. Say "computer", never "PC". |
| Server | Own the `host_updated` event, its turn and its plain line. Pass the reasons and the last check time through. Withdraw the notification when the offer is gone. Add the "needs you" notification to the relay and to `SECURITY.md`. |

Targets are at least 44 points. With Reduce Motion, the capsule cross-fades and the L stays still. Screen readers hear a new step once, never each percent.

## To pick, each one new

1. **A, B or C.** Recommended: A now, C later as a switch.
2. **Let a finished update wake Life once.** Exception to "the main session wakes only on his words". It can only write to the owner. Their ask of 26 December calls for it, and the rule needs the dated line.
3. **Remove the Updates sheet** approved on 23 December. Its pictures and two switches move to the page.
4. **An update card first in iPhone's Settings.** Android has one.
5. **One more notification, only when an update needs him.** It adds a kind of message that leaves the computer, so `SECURITY.md` changes too.
6. **Ten quiet minutes** before "hasn't come back".

Only if picked: B needs an exception to start an update from the chat. C needs one for installing without a yes each time.

Needing no exception: the capsule, which is the connection toast with true words, and the "ready" line, which exists. An earlier draft put "ready" in the capsule too. That was dropped, since the chat already says it. No Live Activity is proposed, because the current exception covers asks only.

## If A is picked, in this order

1. **The Mac's busy bug.** Hold the nightly, wait properly, keep the download, send the reason. Until then the next update can fail the same way.
2. The shared "update running" fact, in every place, on both phones. The Mac says `installing` before it stops.
3. The post-update event, Life's turn and its notification, with whole notes.
4. One page with the new words, and the sheet removed. The Settings card.
5. Retry on the Mac, plain notes at release, the "needs you" notification.

Prove it with one real update on each computer, watched from both phones, including one with the nightly running and one cut off on purpose.

## What was checked

Read from the code on this branch. The times of the failed update were reported, not seen here. Whether Sparkle can keep a finished download after a cancelled handover was not checked: today's code answers `.skip`, so find out before choosing how to keep it. No app was built or run for this review, and no update was started. The board was opened in Chrome in both looks and at phone width. The messages from Life on it were written by hand as examples: no model has run this turn yet.
