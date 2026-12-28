# Let's make you a power user

Open proposal, 26 Dec 2026. One early Mac setup page for every macOS permission. Everything in `index.html` is made up and simulated.

Press the buttons in Life's window: the System Settings pane, the Allow dialogs and Finder open as drawings you can answer. **Play it through** runs the page start to end. Arrow keys change moment. Link to one with `index.html?v=C&theme=light&os=27&gate=skip&rm=0#denied`.

`index.html` stands alone: tokens and product marks are copied in, no relative paths. Only DM Sans comes from the web, with a system fallback. "Put a row in any state" forces any state on any row that can have it.

Moments: `fresh`, `waiting`, `missing`, `later`, `back`, `denied`, `restricted`, `locked`, `sheet`, `mail`, `some`, `all`, `move`, `settings`, `checking`, `map`.

## The three structures

| | A. One list | B. One at a time | C. Four and a quick row |
| --- | --- | --- | --- |
| Shape | Nine slim rows, two groups | One open row with a large picture, the next opens by itself | Four tiles, then one row for the five quick ones |
| Fits the window at rest | Yes, just | No, it scrolls | Yes, with room |
| What explains it | Words | Picture and words | Small picture and words when opened |
| Presses for the five quick ones | 1, then 5 Allows | 10 | 1, then 5 Allows |
| Weak spot | Dense; nine buttons at once | Slow; the end is far away | The five are one level down until opened |

**Recommended: C.** The four that need a trip to System Settings are the real work, so they get the space. The five that take one press stop looking like five more chores. It is still the accordion that was asked for: every permission has its own row and state.

## Decisions for the owner

1. **Structure:** A, B or C. Recommended: C.
2. **Can Full Disk Access wait?** Recommended: yes. "Skip for now" stays quiet and the page says what is lost: Messages, Apple Notes and Apple Mail. Today it is required before `init`, so that Quit & Reopen never interrupts running services. If skipped, turning it on later costs one restart. The toggle at the top shows both.
3. **Do Computer screen and Unlock stay as pages?** Recommended: yes, as one-press choices, skipped when their permission is off. Allowing Screen Recording is not agreeing to have screen words remembered, so that yes stays separate. The alternative is a switch inside each row: two pages fewer, but permission and consent blur.

One consequence for a picked design: Move Life shows two cards on Welcome when it finds a backup. Looking in iCloud Drive there causes the surprise dialog. Here Life looks once Full Disk Access is on, and shows the same two cards right after this page. "I already have a Life" on Welcome still looks at once, and may bring that one dialog.

## Rows

| Row | What it lets happen | Status read | Asked by | Turns green |
| --- | --- | --- | --- | --- |
| Full Disk Access | Messages, Apple Notes, Apple Mail, local databases, cloud backup folders | `readFullDiskAccess()` | Opens `Privacy_AllFiles` | After Life reopens |
| Screen & System Audio Recording | Seeing this Mac: words on screen, this Mac shown on the phone | `CGPreflightScreenCaptureAccess()` | `CGRequestScreenCaptureAccess()`, then `Privacy_ScreenCapture` | After Life reopens |
| Device Control and Data Access (Accessibility before macOS 27) | Clicking and typing: Life's agents, the phone, the password at the lock screen, react and reply in Messages | `AXIsProcessTrusted()` | `AXIsProcessTrustedWithOptions`, then `Privacy_Accessibility` | At once |
| Login Items | Life opens at login. Nothing else | `SMAppService.mainApp` status | `openSystemSettingsLoginItems()` | At once |
| Contacts, Calendars, Reminders, Photos, Messages | One dialog each | `life-eventkit access status` | `life-eventkit access ask --of=<check>` | On Allow |

- **Seeing is not clicking.** The two are separate rows with separate words. Turning on one never implies the other.
- **Two switches stay out of this page.** The root unlock helper registers, and asks for its own background switch, only after a yes on Unlock. Always on's password is asked once, after the AI is chosen.
- **Screen Time is neither.** Time per app is a source of its own. Remembering the screen and seeing this Mac from your phone are choices on the next page.
- **Opt-outs are choices.** Photos, a source or a provider turned off in Life shows "Off, as you chose". It is never asked for, counted, or drawn in `flag`. Notifications are not on this page and never count as missing here.
- **Counts are live.** "Allow 5 in a row" counts what is neither on nor opted out.

### The pane's name depends on macOS

Read on macOS 27.2.1 from `SecurityPrivacyExtension.appex`, `Localizable.loctable`, English:

| Key | Pane header |
| --- | --- |
| `ALL_FILES` | Full Disk Access |
| `SCREENANDAUDIOCAPTURE`, `SCREEN_CAPTURE_HEADER` | Screen & System Audio Recording |
| `ACCESSIBILITY` | **Device Control and Data Access** |
| `AUTOMATION` | Automation |
| `CONTACTS`, `CALENDARS`, `REMINDERS`, `PHOTOS` | Contacts, Calendars, Reminders, Photos |

- **macOS 27 and later:** Device Control and Data Access. **macOS 26 and earlier:** Accessibility.
- Same grant, link and calls on both: `Privacy_Accessibility`, `AXIsProcessTrusted`, `AXIsProcessTrustedWithOptions`.
- Branch the shown name once, on `ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 27`, and use it in the row, the steps and every link to the row, on the Mac and on the phone. The macOS 27 / 26 switch at the top of the drawing shows both.
- The drawn panes and Quit & Reopen use macOS 27's own English sentences. The warning on this pane is broad ("control any app on your Mac, and more"), so the open row says what Life uses it for.
- The rest of this README says Accessibility for the grant.

## Whose permission it is

macOS gives a child process the permissions of its **responsible app**. Life (`app.life.mac`) is that app for its agent service, the embedded T3, Claude, the screen helper, and the bundled desktop control (`agent-desktop`). One grant to Life covers a helper that macOS attributes to Life.

- **It covers only that.** Not another terminal, not a separately installed T3, not a tool with a signed host of its own, and not any other permission.
- **Check it where it runs:** in Life's own process, or through Life's agent runtime. Never over SSH, from Terminal or from a standalone T3: those answer for another app. Never ask anyone to give SSH a permission.
- **`agent-desktop` on `PATH` proves nothing.** Neither does it launching. Run its status from Life's own agent runtime, and read that.
- **Never send a message to test one.** Messages is read with `AEDeterminePermissionToAutomateTarget`, which sends nothing. Life's live Messages test stays a separate thing, only on the owner's tap.

## State machine

| State | On the right | Leaves when |
| --- | --- | --- |
| `checking` | Spinner | The first read answers |
| `off` (never asked) | Open Settings, or Allow | Pressed |
| `opening` | Spinner, Opening | The pane or dialog is up |
| `waiting` | Spinner, Waiting for you. A System Settings row unfolds with its steps, Open again and "Life isn't listed?" | A read says on, or the person says no |
| `restart` | Needs a reopen, and one banner: Reopen Life | Life has opened again |
| `refused` | Still off after the reopen (or back from System Settings, for the ones that need none): Fix it (28 Dec) | Life cleared its old entry and asked again, or he went back to System Settings |
| `reverified` | Sage check, "On. Life looked again after reopening" | After a moment, as `on` |
| `on` | Sage check. The row folds | A later read says off |
| `denied` | Open Settings, straight to the exact pane, with what doesn't work in `flag` | A read says on |
| `restricted` | Can't be changed here. No button, no spinner, no `flag` | A later read differs |
| `locked` | Mac is locked | The Mac is unlocked. The pane then opens by itself |
| `opted_out` | Off, as you chose. "Use it after all" inside the row | They change their mind |
| `fail` | Check again. Never shown as off | A read answers |

- **Polling:** every 0.5 to 1 s while a row is `opening` or `waiting`, one read at a time. Also once on appear and on every `NSApplication.didBecomeActiveNotification`. Nothing polls while no row waits.
- **Coming back:** before opening a pane, `keep(.permissions)` writes `Setup.keptStep` and `returningFromSettings` is set, plus the row's id. After Quit & Reopen, `LifeApp` opens this step, reads everything again from Life's own process, and only then lands the check. The switch alone is never proof.
- **First-run exception (28 Dec).** Advance once after Life verifies Full Disk Access from the current first-run request. Login Items can be repaired later. Existing grants, Back, Settings and move still wait for Continue or Done. Skip remains available without a grant.
- **In a row:** asks each `off` quick permission in turn and waits for each answer. A no does not stop the rest. A denied one is never asked again.
- **One macOS question at a time.** Nothing is asked over Welcome or during a restore: the page opens only after the restore commits. If another app's or macOS's own window is already asking (`sheet`), Life waits, leaves it alone, and starts once it is gone.
- **Locked Mac:** reached when setup was opened from the phone. Every press waits for a person to unlock. Life never fakes progress and never touches macOS's permission database.
- **One cream button:** Full Disk Access while it is off, Accessibility when it is denied after a move, Reopen Life when that is what is left, else Continue. B puts it in the open row.
- **Required Full Disk Access on a managed Mac** still lets them go on: "Continue without it". Nobody can be asked for what they can't change.
- **"You're a power user" is earned.** The title and "Every permission is on" show only when every row is `on` or `opted_out`. `restricted`, `fail` and `checking` all prevent it. Opened from Settings, the page names the gap: "Photos couldn't be checked."
- **Reduce Motion:** no travel or scaling, states swap in place.

## Is it really a permission?

Five layers, checked separately, in this order. A green one says nothing about the next.

| Layer | Question | If not | Where it is fixed |
| --- | --- | --- | --- |
| 1. macOS permission | Did macOS allow Life? | The row on this page | Here |
| 2. Helper access | Does Life's own helper really get in, asked from Life's runtime? | "Life couldn't check this one", or the helper named | Life repairs it, then says so |
| 3. Tools and skills | Are Life's bundled tools there and working? | "Life can't control apps on this computer" | Life ships its own, with no developer setup. PR #6051 |
| 4. Browser connection | Is Chrome attached to Life? | "Connect Chrome" | The browser's own page |
| 5. Account sign-in | Is the provider or chat app signed in? | "Sign in" | Its own page |

**Never a false all-clear.** Overview, the menu bar and the phone may say all is well, or "everything else works", only when every enabled capability was checked on every layer it needs. Missing, failed, stale and unchecked each show by name. One flagged item must never imply the rest passed. An opt-out is left out of the count.

Today `overview-headline.ts` counts broken and unknown items correctly, but only the ones it is given. A permission an enabled feature needs has to reach it as one of those, or "Everything else works" is said over the gap. PR #6051 changes the same file for tools, so build on it.

These look like a missing permission and aren't. None of them may open System Settings:

| What happens | What it really is | What Life says or does |
| --- | --- | --- |
| No mail, Full Disk Access on | Apple Mail was never opened here, so its store doesn't exist | "Open Mail once". The row stays green (`mail`) |
| No to-dos, Reminders on | The to-do helper (`life-eventkit`) is missing or broken | Repairs it, or names it |
| A money or desktop task fails | The helper (`money`, `agent-desktop`) is missing or broken | Names the tool |
| A chat app is empty | Not signed in, or nothing there yet | Says which |
| "Signed out" right after signing in | A stale answer on screen | Reads again at once |
| Connected, nothing new arrives | Sync or archiving has stalled behind a green light | Shows when the last one was saved |
| No time per app | The Screen Time source, not a recording permission | Its own row in Sources |

## The flow

| Entry | Behaviour |
| --- | --- |
| New Mac | Welcome, **this page**, Computer screen, Unlock, You, AI, Pair |
| Moved Mac | `restoreMove()` opens this page after the restore commits, even when Full Disk Access is already on. The backup never carries permissions, but a Mac that allowed Life before keeps its grants: they show as on, checked live. A denied one is already open. Opt-outs come back from the backup. Then only what the backup could not bring |
| Later | `openMacSetupStep`, Mac Settings, Overview, menu bar: titled "Permissions", the missing row open, Done closes the window |
| Windows | No page. `MAC_ONLY`: `["permissions", "macOS permission panes don't exist on Windows."]` replaces `full_disk_access` |

## What gets deleted or simpler

| Where | Change |
| --- | --- |
| `mac-step-catalog.ts` | `permissions` replaces `full_disk_access` in `FIRST_RUN_PAGES`, and joins `SETUP_PAGES`. The `permission:*` steps open this page on their row |
| `FullDiskAccessStep.swift` | Deleted |
| `SetupRules.swift` | `shown()` no longer forces Full Disk Access, unless decision 2 keeps it required |
| `ComputerStep.swift` | No `discoverMoveSources()` in `.task` |
| `ComputerScreenStep.swift` | No permission walls. A missing one, from Settings, links to its row |
| `UnlockStep.swift` | The Accessibility row goes. One press turns it on, then the helper's own background switch if macOS wants it |
| `YouStep.swift` | The Login Items box goes |
| `SourcesStep.swift` | `DiskAccessHelp` goes. A source that needs it links to its row |
| `MessagingStep.swift` | Tests what is already allowed, asks nothing |
| `Setup+Move.swift` | `restoreMove()` opens `.permissions` |

## To check while building

- **Can Life see the switch before it reopens?** Not proven for Full Disk Access or Screen Recording. If a fresh helper can't see it, `restart` can't be read. Show the banner then as a question ("Already switched it on?") once the person comes back from the pane without a green row.
- **Can a System Settings row be told "denied" from "never asked"?** The public reads for Full Disk Access, Screen Recording and Accessibility only say yes or no. macOS's own permission database records the difference, and Life can read it once Full Disk Access is on, but its format is undocumented. If that read isn't dependable, show `off`. Never guess `denied`.
- **Can `restricted` be read?** Contacts, Calendars, Reminders and Photos report it; `Access.swift` folds it into `refused` today and must stop. The System Settings rows have no public read for it. If a profile can't be detected, show `off`, and never reopen the pane by itself.
- **Reminders runs inside `life-eventkit`.** `app.ts` includes `NSRemindersFullAccessUsageDescription` and `com.apple.security.personal-information.reminders`, so macOS grants Reminders access directly to Life.app.
- **Can another app's sheet be seen?** Not proven. Window owners may be readable before Screen Recording is on, titles are not. If it can't be seen, keep the sequencing rule and drop the banner.
- **The dialogs' own sentences** (`scripts/packaging/app.ts`) are too narrow for asking up front. Calendars says Life "writes what happened as past events", and Messages speaks of sending and archiving. The drawing uses new sentences for Calendars, Photos, Messages and Reminders; the build must change or add the real ones.
- **All nine reads must work before `init`,** as the Full Disk Access read already does.
- **Changing a denied permission in System Settings may also ask for Quit & Reopen.** The same return covers it.

## Related screens, migration handoff & scope boundaries

A walk through a real move found more than permissions. This page takes only the permission part. The rest is written down here so it isn't lost, and isn't squeezed in.

### Who owns what

| Owner | Owns |
| --- | --- |
| **This build** | The early page and its state machine: `checking`, `off`, `opening`, `waiting`, `restart`, `on`, `reverified`, `denied`, `restricted`, `locked`, `opted_out`, `fail` |
| | Checking from Life's own process and runtime, never SSH or a standalone T3. The bundled `agent-desktop` checked in that same context |
| | Asking only after a restore commits, one question at a time, never over another window |
| | The macOS 27 pane name. An honest summary: no all-clear with a gap |
| | Deleting `FullDiskAccessStep`. Simplifying `ComputerScreenStep`, `UnlockStep`, `YouStep`, `SourcesStep`, `MessagingStep`. Taking backup discovery out of Welcome's `.task` |
| **PR #6051** | Private tool launchers, packaging of `agent-desktop` and the browser tool, built-in skills, and their local health check |
| **Separate move, continuity and sign-in PRs** | Everything below |

### Move Life and a restore you can trust

- Welcome splits new and existing Life, with Back everywhere. While the old Mac is still active, say what to do there and refresh by itself.
- Progress on both Macs comes from real upload, download, unpacking and checking. Never from a timer.
- A failed restore goes back safely to what was there.
- Services on the old Mac stop before it is parked and stay stopped. A parked Mac never runs a bridge or a job.

### The phone keeps up

- iPhone and Android remember that a move is under way, across a restart, offline and with no AI.
- A plain "Connect new Mac" in the app, and the notification opens it. No hunting in Settings, no unpairing.

### Identity, relay, apps and keys

- The public address moves by a verified handoff, so links keep working.
- Connected apps keep their access, scopes and expiry through a restart and a move.
- AI keys and their spending record carry over. If checking in the browser stalls, offer pasting the key.
- Say which is which: Vault and saved logins hold passwords, a source's sign-in is that source's.

### Chat apps and browser sign-in

- Networks that sign in on a web page (Instagram, Messenger, LinkedIn) open in Life's own Chrome window on the Mac by default. An embedded web view can't use passkeys. Keep another way in for when a site blocks it.
- After the WhatsApp scan: "Connecting to WhatsApp…" at once. For Chrome: opening, waiting, checking, connected, first messages.
- Success clears the old answer immediately. "Signed out" never outlives a sign-in.

### Before anyone says "All good"

- Watch and voice cursors carry over, so nothing is skipped or done twice.
- The message archive's copy position survives a new homeserver generation. An archive that looks connected but has stopped is caught.
- Photos already read in the old library aren't all read again in the new one.
- The night's memory work and the delivery of its report are two statuses.
- A backup made after the move is checked. One from before is never shown as current.
- Project folders outside Life, agent instructions, Git access and the agents' runtime are each checked, on all five layers above.
