# Let's make you a power user

Open proposal, 26 Dec 2026. One early Mac setup page for every macOS permission. Everything in `index.html` is made up and simulated.

Press the buttons in Life's window: the System Settings pane, the Allow dialogs and Finder open as drawings you can answer. **Play it through** runs the page start to end. Arrow keys change moment. Link to one with `index.html?v=C&theme=light&gate=skip&rm=0#refused`.

Moments: `fresh`, `waiting`, `missing`, `later`, `back`, `refused`, `some`, `all`, `move`, `settings`, `checking`, `map`.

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
2. **Can Full Disk Access wait?** Recommended: yes. "Skip for now" stays quiet and the page says what is lost: Messages, Notes and Mail. Today it is required before `init`, so that Quit & Reopen never interrupts running services. If skipped, turning it on later costs one restart. The toggle at the top shows both.
3. **Do Computer screen and Unlock stay as pages?** Recommended: yes, as one-press choices, skipped when their permission is off. Allowing Screen Recording is not agreeing to have calls remembered, so that yes stays separate. The alternative is a switch inside each row: two pages fewer, but permission and consent blur.

One consequence for a picked design: Move Life shows two cards on Welcome when it finds a backup. Looking in iCloud Drive there causes the surprise dialog. Here Life looks once Full Disk Access is on, and shows the same two cards right after this page. "I already have a Life" on Welcome still looks at once, and may bring that one dialog.

## Rows

| Row | Status read | Asked by | Turns green |
| --- | --- | --- | --- |
| Full Disk Access | `readFullDiskAccess()` | Opens `Privacy_AllFiles` | After Life reopens |
| Screen Recording | `CGPreflightScreenCaptureAccess()` | `CGRequestScreenCaptureAccess()`, then `Privacy_ScreenCapture` | After Life reopens |
| Accessibility | `AXIsProcessTrusted()` | `AXIsProcessTrustedWithOptions` | At once |
| Login Items | `SMAppService` status, the app and the unlock helper | `openSystemSettingsLoginItems()` | At once |
| Contacts, Calendars, Photos, Microphone, Messages | `life-eventkit access status` | `life-eventkit access ask --of=<check>` | On Allow |

Login Items starts green when macOS already allows both. Always on's password, asked once after the AI is chosen, stays where it is.

## State machine

| State | On the right | Leaves when |
| --- | --- | --- |
| `checking` | Spinner | The first read answers |
| `off` | Open Settings, or Allow | Pressed |
| `opening` | Spinner, Opening | The pane or dialog is up |
| `waiting` | Spinner, Waiting for you. A System Settings row unfolds with its steps, Open again and "Life isn't listed?" | A read says on, or the person says no |
| `restart` | Needs a reopen, and one banner: Reopen Life | Life has opened again |
| `on` | Sage check. The row folds | A later read says off |
| `refused` (quick rows only) | Open Settings, with the reason in `flag` | A read says on |
| `fail` | Check again. Never shown as off | A read answers |

- **Polling:** every 0.5 to 1 s while a row is `opening` or `waiting`, one read at a time. Also once on appear and on every `NSApplication.didBecomeActiveNotification`. Nothing polls while no row waits.
- **Coming back:** before opening a pane, `keep(.permissions)` writes `Setup.keptStep` and `returningFromSettings` is set, plus the row's id. After Quit & Reopen, `LifeApp` opens this step, reads everything, and lands the check.
- **The page must not leave by itself.** Today `isKnown(.fullDiskAccess)` turns true with the grant and `refresh()` advances. `permissions` is known only once Continue or Skip was pressed, kept in defaults. Otherwise the first Quit & Reopen would jump past the other eight rows.
- **In a row:** asks each `off` quick permission in turn and waits for each answer. A no does not stop the rest. A refused one is never asked again.
- **One cream button:** Full Disk Access while it is off, Reopen Life when that is what is left, else Continue. B puts it in the open row.
- **Reduce Motion:** no travel or scaling, states swap in place.

## The flow

| Entry | Behaviour |
| --- | --- |
| New Mac | Welcome, **this page**, Computer screen, Unlock, You, AI, Pair |
| Moved Mac | `restoreMove()` opens this page, even when Full Disk Access is already on. Then only what the backup could not bring |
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
| `UnlockStep.swift` | The two waiting rows go. One press turns it on |
| `YouStep.swift` | The Login Items box goes |
| `SourcesStep.swift` | `DiskAccessHelp` goes. A source that needs it links to its row |
| `MessagingStep.swift` | Tests what is already allowed, asks nothing |
| `Setup+Move.swift` | `restoreMove()` opens `.permissions` |

## To check while building

- **Can Life see the switch before it reopens?** Not proven for Full Disk Access or Screen Recording. If a fresh helper can't see it, `restart` can't be read. Show the banner then as a question ("Already switched it on?") once the person comes back from the pane without a green row.
- **The unlock helper runs as root.** Registering it here comes before the person says yes to Unlock. It must do nothing until `host.unlockFromPhone` is on. If that can't be guaranteed, register it on Unlock and keep only "open at login" here.
- **The dialogs' own sentences** (`scripts/packaging/app.ts`) are too narrow for asking up front. Calendars says Life "writes what happened as past events", and Messages speaks of sending and archiving. The drawing uses new sentences for Calendars, Photos and Messages; the build must change the real ones.
- **All nine reads must work before `init`,** as the Full Disk Access read already does.
- **Changing a refused permission in System Settings may also ask for Quit & Reopen.** The same return covers it.
