# Settings inside Life's window, on the panel of the thing they change [IMPLEMENTING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/overview-controls

## Goal

Life's window on the computer shows what is connected and whether it works, but changing anything means the phone. The owner approved (23 Dec 2026) which settings belong here, with no Settings screen: each control sits on the panel of the thing it changes.

**The rule:** the phone controls how Life treats the owner. The computer controls what Life reads and runs on. A setting wanted in both places is one stored setting shown twice.

**Done when:** from the window, on Mac and on Windows (what that computer can do), the owner can hide or stop a source, choose the AI for memory and for agents, set the monthly limit, set sleep, updates and opening at login, switch on seeing the computer from the phone, remembering calls and the screen, pause the backup and disconnect an app; and the phone shows the same value after each.

This replaces the "settings on the Mac" non-goal of [`2026-12-22-computer-overview.md`](2026-12-22-computer-overview.md).

## What each panel gets

| Panel | Control | Stored as | Look |
|---|---|---|---|
| This Mac (new: the centre of the map opens) | Computer sleep: Never, When no agent works, System default | `host.neverSleep` + `agentService.keepAwake` | menu |
| | Install updates: check by itself | `updateChecks` | switch |
| | Open at login | `openAtLogin` | switch |
| | See it from your phone | `host.screenOnPhone` | switch |
| | Remember calls | `voice.listensToCalls` | switch |
| | Remember the screen | `screen.remembersWords` | switch |
| A source, once connected or switched off | In memory, Hidden, Off | `sources` + `memory.hiddenSources` | pills |
| AI usage | Memory AI: those ready now | `engine` | menu |
| | Agent AI: one entry per ready account, on its own default model | `agentService.defaultSelection` | menu |
| | Monthly limit: none, $10, $25, $50, $100, $200, and the present amount | `budget.monthlyUsd` | menu |
| Backup, once set up | Back up every night | `backup` through its own switch | switch |
| Phone | Each connected app that is neither a phone nor an agent: Disconnect | `revokePairedApp` | button |

Later, not here: developer folders. Phone only: how much Life interrupts, instructions, notification words, chat filters, read receipts, the pendant, looks. Unlock from iPhone is paused.

## Approach

1. **The host decides, both apps draw.** `OverviewNode` gains `controls`, a list of `{id, label, detail, look, now, choices, fix}`. A choice is `{id, label, does, confirm}`; `confirm` is `{title, words, button}` or null; `fix` is a button shown under the control when its choice can't take effect yet (a missing permission), or null. `Overview` gains `computer`, one more node. No app holds a setting's key, value, words or rule.
2. **A choice is an action like any button.** `OverviewAction` gains `{kind: "choose", control, choice}`; `permission` also takes `microphone`, `screen_recording` and `accessibility` (Life.app already asks for each: `life computer-screen ask`). The present press path (one at a time per panel, words while it runs, why it failed, a fresh read) serves both apps.
3. **One helper verb writes.** `life settings choose <control> <choice> [--confirmed]` turns ids into setting changes with one table, `host/settings/overview-choices.ts`, and saves through `changeSetting` as a tap. Choice ids name the wanted state, never a flip, so a stale window can't invert anything. The value already set writes nothing and logs nothing. The verb joins `OWNER_WRITES` and the send guard: no registered agent can run it.
4. **Lists change by adding or removing, inside the settings lock.** A `SettingChange` value may be a function of the value stored now; the gate resolves it before anything else (so Photos keeps its start day), checks the result, and applies it again to what the file holds under `settings.lock`, exactly as `changeBridgeSource` does. No new lock. Both lists of a source go in one call, one file write. "Off" leaves the hidden mark as it is, as the phone does. A phone that sends its whole list at the same instant can still win, as today. The window's `turn_on` stays as it is: it never touches the hidden mark.
5. **Each switch saves only its own key.** Never through setup's computer-screen page, whose "Turn it on" also shares the screen. The choice is saved first, the order the phone has. For calls Life's own listener then asks macOS; for the screen and the phone's view the app asks (`computer-screen ask`). A refused microphone or accessibility is the owner's choice and is not asked for again: `fix` stays only for a missing Screen Recording.
6. **Sleep.** With agents off or never set up, the choices are Never and System default, and only `host.neverSleep` is written. The choice shown is what holds: Never saved without macOS' one-time password shows "Not finished" and its `fix` opens setup's power page. Choosing Never without that password opens the page too.
7. **Backup.** The switch pauses it and keeps its disk and key. Two gaps close with it: the voice server restarts when `backup` changes (a restart that failed is said, and turning it off and on again makes it good), so its own daily copy stops and comes back too; and the overview tells paused ("Paused", the switch) from never set up ("Choose a disk").
8. **AI.** Agent AI shows only while agents are on, and only accounts in the catalog; no catalog, no choice, and the verb refuses. Picking the account in use changes nothing, so a model or effort picked on the phone stays. When Ask Life has its own choice, the control says so. Memory AI offers only what is ready and always asks first, naming who will read the messages. "Change AI" stays for adding an account.
9. **Disconnect** is one control per pairing, by its client id, with when it was last used when two share a name. One whose tokens ran out is not shown. It asks first and uses `revokePairedApp`. Phones and agents are neither shown nor accepted.
10. **What a computer can't do is left out, and refused:** the Mac password step, permissions. Remember the screen is on both since Windows reads its words too (C5).
11. **What is shown after a press is true.** Each control's present value, and whether backup is paused, is read from settings and the pairing store on every answer, never from the overview's kept facts.
12. **Facts for "This Mac":** Life's version, and why it may sleep now when that differs from the choice.

Rejected: reusing the phone's screens (they need the paired connection and macOS 27; Life.app supports macOS 14); a general settings list in the window (the owner chose panels); passing keys and values from the app (a second place that knows the rules); a new HTTP write route (the helper already is the local write path); asking for a permission before saving (Screen Recording only counts after Life opens again, so the choice would be lost).

Nothing new is stored, nothing new leaves the computer, no new permission.

## Every input that reaches the new verb

| Input | Result | Test |
|---|---|---|
| A choice the window shows | saved through the gate, one owner change per key | each row of the table above |
| The value already set | nothing written, success | yes |
| Unknown control or choice, a retired source, what this computer can't do | refused, nothing written | yes |
| Asks first, without `--confirmed` | refused, nothing written | yes |
| Under a registered agent, or in an agent's shell | refused | `cli` and `send-guard` tests |
| A source switched off while a network finishes linking | both kept | against `changeBridgeSource` |
| Photos switched on | its start day is set, as today | yes |
| The second key of a pair is refused | neither is saved | yes |
| Remember calls alone, and the screen alone, with the phone's view on and off | only that key moves | yes |
| Sleep with agents off, on, never set up | saved; `agentService` untouched when off | yes |
| Agent AI with no catalog, an account gone, the account in use | refused, refused, unchanged | yes |
| Disconnect a phone, an agent, an unknown or already gone app | refused | yes |

## Checks

- `fixtures/overview/*.json` gain controls: both apps' tests fail if either misses a look, a confirm or a page choice.
- Mac: pictures of every new panel, light and dark, from hosted CI; read by an independent reviewer.
- With warm caches, an answer read right after a press shows the new value (server test on the real reader).
- The voice server's environment loses its backup target on pause and has it back on resume.
- Pressing: fake helper on both apps checks the exact command, and that nothing runs before the confirm.
- Live: after the update reaches the owner's Mac, read the panels. The owner's own settings are not toggled by an agent.

## Milestones

- [x] Independent plan review: eight corrections, then three, all taken · C0
- [x] Contract, host words, the verb and its refusals · C1
- [ ] Mac panels, the centre opens, pictures · C2
- [x] Windows page, same controls (seen in Chrome, not yet on Windows itself) · C3
- [ ] Review, land, pictures to the owner · C4

## Where it stands (23 Dec 2026, before landing)

- Done: all code, both reviews' fixes, main merged at `459bb0301e`. The 50 Mac pictures of `31b4ce0ff2` led to two fixes: a light switch knob in light mode, and the version row says Version. The final head's runs, review and pictures are named in PR #4995.
- After landing: read the panels on the owner's Mac without toggling anything, show the owner the pictures, delete the branch `t3/overview-controls-pictures`.
- Not tested on Windows itself: the page was only seen in Chrome.
