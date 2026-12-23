# Settings inside Life's window, on the panel of the thing they change [DRAFTING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/overview-controls

## Goal

Life's window on the computer shows what is connected and whether it works, but changing anything means the phone. The owner approved (23 Dec 2026) which settings belong here, with no Settings screen: each control sits on the panel of the thing it changes.

**The rule:** the phone controls how Life treats the owner. The computer controls what Life reads and runs on. A setting wanted in both places is one stored setting shown twice.

**Done when:** from the window, on Mac and on Windows, the owner can hide or stop a source, choose the AI for memory and for agents, set the monthly limit, set sleep, updates and opening at login, switch on seeing the computer from the phone, remembering calls and the screen, pause the backup and disconnect an app; and the phone shows the same value after each.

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
| Phone | Each connected app that is not a phone: Disconnect | `revokePairedApp` | button |

Later, not here: developer folders. Phone only: how much Life interrupts, instructions, notification words, chat filters, read receipts, the pendant, looks. Unlock from iPhone is paused.

## Approach

1. **The host decides, both apps draw.** `OverviewNode` gains `controls`, a list of `{id, label, detail, look, now, choices}`. A choice is `{id, label, does, confirm}`; `confirm` is `{title, words, button}` or null. `Overview` gains `computer`, one more node. No app holds a setting's key, value, words or rule.
2. **A choice is an action like any button.** `OverviewAction` gains `{kind: "choose", control, choice}`. A choice that first needs a sign-in or a permission carries the existing `page` action instead, so the app opens that setup page and nothing is saved until it is done there. The present press path (one at a time per panel, words while it runs, why it failed, a fresh read) serves both apps unchanged.
3. **One helper verb writes.** `life settings choose <control> <choice> [--confirmed]` turns ids into setting changes with one table, `host/settings/overview-choices.ts`, and saves through `changeSetting`, the one writer. Choice ids name the wanted state, never a flip, so a stale window can't invert anything. The table refuses an unknown control, an unknown choice, and a choice that asks "are you sure?" without `--confirmed`. The verb joins `OWNER_WRITES` and the send guard: no registered agent can run it.
4. **The two source lists are changed under one lock across processes** (`oneAtATimeAcross`), read fresh inside it, both keys in one `changeSetting` call, so In memory never shows something between the two saves. "Off" leaves the hidden mark as it is, as the phone does. The window's existing `turn_on` goes through the same lock and Windows' own list building is deleted.
5. **Sleep.** Never needs macOS' one-time password: without it the choice opens setup's power page. Windows has no such step.
6. **AI.** Only accounts that are signed in are offered; "Change AI" stays for adding one. Changing the memory AI always asks first, naming who will read the messages.
7. **Facts for "This Mac":** Life's version, whether it is awake by Life's hand and why not when it isn't. Main button: Permissions, when one is missing.
8. **A control that can't be read is left out**, and its panel says so in one line. The overview never waits on it (`factWithin`).

Rejected: reusing the phone's screens (they need the paired connection and macOS 27; Life.app supports macOS 14); a general settings list in the window (the owner chose panels); passing keys and values from the app (a second place that knows the rules); a new HTTP write route (the helper already is the local write path).

Nothing new is stored, nothing new leaves the computer, no new permission.

## Every input that reaches the new verb

| Input | Result | Test |
|---|---|---|
| A choice the window shows | saved through the gate, one owner change per key | each row of the table above |
| The value already set | no change, success | yes |
| Unknown control or choice, a retired source, a source this computer can't have | refused, nothing written | yes |
| Asks first, without `--confirmed` | refused, nothing written | yes |
| Under a registered agent, or in an agent's shell | refused | `cli` and `send-guard` tests |
| Two choices at once on different sources | both kept | two processes |
| The second key of a pair is refused | neither is saved | yes |
| An account signed out since the window was read | refused with its reason | yes |

## Checks

- `fixtures/overview/*.json` gain controls: both apps' tests fail if either misses a look, a confirm or a page choice.
- Mac: pictures of every new panel, light and dark, from hosted CI; read by an independent reviewer.
- Pressing: fake helper on both apps checks the exact command, and that nothing runs before the confirm.
- Live: after the update reaches the owner's Mac, read the panels. The owner's own settings are not toggled by an agent.

## Milestones

- [ ] Independent plan review passes · C0
- [ ] Contract, host words, the verb and its refusals · C1
- [ ] Mac panels, the centre opens, pictures · C2
- [ ] Windows page, same controls · C3
- [ ] Review, land, pictures to the owner · C4
