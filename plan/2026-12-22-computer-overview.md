# Life's window on the computer: what is connected, is it working, what is it doing [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/mac-overview

## Goal

After setup, Life disappears into a menu bar icon and nobody can tell what it does. One window answers three questions: what is connected and what else could be, does everything work, and what is Life doing. It opens from the Dock, and setup ends in it.

**Done when:** on the owner's Mac the Dock icon opens the map with live facts; every source can be connected, repaired or imported from it; Activity goes from plain words down to the log line; a stopped source shows red with its fix; Windows shows the same information and the same actions in its page; and a login, an update or a restart never opens a window by itself.

## The design is the spec

| What | Where |
|---|---|
| Every state, light and dark | [`reference/`](../docs/design/2026-12-22-computer-overview/reference), `<theme>-<state>.webp`, drawn from the fixtures below |
| The drawing itself | `apps/mac/Sources/LifeApp/Overview/`, approved as it is |
| The answer both apps draw | `apps/server/src/wire/overview.ts` |
| Made-up answers | `fixtures/overview/*.json` |
| Words | [`wording.md`](../docs/design/2026-12-22-settings/wording.md), shared with Settings |

## Decisions (the owner, 22 Dec 2026)

1. A native Mac app and a Windows page. The host decides every word, state and button once; the two apps only draw. Parity means the same information and actions, not the same pixels.
2. A Dock icon from setup on. The menu bar icon stays. Closing the window leaves Life running. At login Life starts without a window.
3. Sources on the left, this computer in the middle, what Life does on the right: Memory, Agents, Phone, AI usage, Backup. Unconnected sources are faded, with "Add". Telegram says "Off" on the owner's Mac because they turned it off.
4. A broken source: red line, the fix at the top. No sound, no notification.
5. A dot moves only when something really arrived.
6. What messages say is not on the map. Activity shows it, down to the raw log.
7. Activity names the real thing ("Worked on: Compare trains"), on this computer only.
8. Importing ChatGPT or Claude: drop the export, see what is new and what reading it uses, then confirm.
9. AI usage as horizontal bars, no waves. Liquid Glass only on controls that float.

## Rules every part keeps

- **No read, no fact.** Each fact below names its read. A missing one is left out or "Unknown", never 0 and never invented.
- Words come through the readers that leave out what the owner deleted or hid. Nothing new is stored.
- The routes are local: loopback, behind the local key, refused to a phone, a paired app, an agent and a website, like `/status/activity`.
- The app stays light: it reads only while the window can be seen, and lets go of the window's views when it closes.
- Nothing here sends, deletes or changes memory. Importing adds.

## Where each fact comes from

| On screen | Read, and what keeps it honest |
|---|---|
| Source on, working, broken, how much is saved, since when | `integrationsNow` |
| Items today, last received | `readActivitySummary`, cached 30 s (0.4 to 0.8 s live). The hour only: "This hour", "Around 14:00". `unreadable` is "Unknown" |
| Speech, conversations, screen time, devices | today's conversations (not turns: 2,108 turns in one day) and the screen archive |
| Memory: up to date | the last night's run and the watcher polling. A failed night or a stopped watcher is broken |
| People; full review; next | the people index; `lifeStatus().nightly` |
| Recent changes | the matter index by `changed_at`, through the read that leaves out hidden sources and deletions |
| Agents: worked today, recent work, failed | today's ended turns in the agent store, joined turn → assignment → matter. Ask Life's own turns do not count |
| Waiting for your answer | the pending owner requests |
| Phone last heard from | `lifeStatus().capture.phones[0].observedAt`; its error is "Unknown" |
| Remote access | "On" only when the phone's own way in is proven (the connector's origin and its certificate), else "Not set up" or "Unknown" |
| Connected apps | `readPairedApps`, apps only, each name once |
| AI accounts, what is left, when it resets | `aiOverview.accounts` and OpenRouter's credit from #4702. No bar without an honest full |
| Paid this month | real charges alone, the same number as the phone's Settings. "At least" while some are unsettled. Speech is seconds times a price list: "Speech, estimated", never added. Agents on a plan have no charge and no row |
| Backup: last, size, "checked" | `readBackup`; checked only when `verifiedSnapshot` is this snapshot, with no error since |

A store that cannot be read is "Unknown", never empty: `readAgentWork` answers empty lists when its store fails.

## What each state becomes

| State | On the map | Button |
|---|---|---|
| `working` | well, today's amount | the source's own, if any |
| `working`, one of several accounts signed out | broken, "1 of 2 accounts". `google`'s row is folded into Gmail | Sign in again, for that account |
| `connecting` | connecting | none |
| `waiting_on_user`, something already saved | broken: it worked and stopped | the unmet requirement: sign in, permission |
| `waiting_on_user`, nothing saved yet | off, "Finish setup" | the same |
| keys missing | off, "Finish setup" | setup's messaging page |
| `broken` | broken, "Stopped" | Try again when the supervisor can retry it, else what the reason needs |
| `unknown`, "Could not check Google permissions" | unknown, grey | none |
| `off` | off: "Add", or "Off" when Life still holds something of it | connect, or turn on |
| no library on this computer | off, "No library" | none |
| turned on from the phone alone (Health) | off, "On your phone" | none |
| older chats paused for his OK | well, "Needs your OK": the card is on his phone | none |
| an import running, or stopped partway | connecting with its count, or "Paused" | Continue |

**The headline.** Broken nodes in this order: Life's own watcher, AI, sources in map order, speech to text, memory, agents, remote access, backup. None: "All good". One: "Gmail stopped". More: "3 things need you", and the first one's name. An unknown is never "All good" silently: the detail says what could not be checked. An unpaired phone is not broken.

## How it is built

### P1 · The host's answer (server, strict)
`GET /status/overview` returns `Overview`. `GET /status/overview/activity?layer=&cursor=` returns `ActivityPage`: the worded lines, with repeats folded and lines nobody would understand left out; `layer=full` returns every line. `GET /status/overview/words?id=` returns a unit's words cleaned for reading (names, no ids), through `readActivityContent`.
- One module per concern: nodes, headline, activity words, error causes. A new `LogKind` without a word does not compile, or is listed as not shown.
- An unknown error says "Open it for the details", never a guess.
- Slow facts (spending, people, counts) are cached. The whole answer takes under 300 ms warm on the owner's data, and a slow or failed read leaves its fact out, never the page.
- Words are English, times in the owner's zone.

### P2 · The Mac window (Swift, plus `scripts/packaging`, `tools/`, `LifeRecovery`, strict)
- `OverviewState` decodes the wire. `OverviewWindow` holds one window, polls every 5 s while visible, and shows its own two states when the host can't answer: "Starting Life…" and "Life isn't answering" with "Try again" (the supervisor's failures).
- **A person's launch opens the window; a machine's never does.** Machine launches are marked: an argument in both lines of `tools/swap-life.sh` and in `LifeRecovery`, a one-use stored flag before Sparkle installs, and the login item's own launch event. `disableRelaunchOnLogin()` stops macOS reopening it by itself. Every other launch is a person: Finder, Dock, Spotlight. `--life-relaunched` and returning from System Settings reopen where he was, the map included.
- **Setup is unfinished** when Life was never started or setup's last page was never reached, no longer when no phone is paired. Someone who chose "Pair later" gets the map, and no window at login.
- **Quitting.** Never sleep is lifted only when he quits: the menu, Cmd-Q or the Dock. A quit by a script, an update, a logout, MoveToApplications or a restart keeps it, or a closed Mac would fall asleep in the middle of an update. Cmd-Q in the window asks first, since many people press it to close a window; closing leaves Life running.
- Setup ends in the map: `ConnectedStep` becomes the approved last page, this Mac alone and "Show Life", which opens the map in the same window. It says "Almost ready" when no phone is paired.
- Each `OverviewAction` calls what exists today: `NetworkSignInWindow`, Google's consent for that account, the permission pane, the supervisor's retry, the setup pages. A first Google account goes to setup's Sources page, which asks for the address. The Sources and Messaging pages stay.
- The menu gets "Open Life" and loses Imports, once Pendant and WhatsApp offer both. Exporting recordings stays in the menu.
- The dropped file is the one imported: the drawing's drop handler opens the chooser today.
- Known polish: real GitHub mark, "Photo: Photo of", the window's height with a tall panel, the web address and its copy button on Phone.

### P3 · Importing ChatGPT and Claude
- `ImportPreview` is the answer of `life import <file or folder> --dry`, which also takes the .zip: unpacked into Life's own state folder, refusing paths outside it, links and absurd sizes. An export of the other assistant is refused by name.
- The real import **waits for the memory lock** instead of failing when the watcher or the night holds it. New messages wait while it runs, and the window says so.
- An unfinished import is recorded and its unpacked export kept until it ends. A restart, an update or an empty quota leaves "Paused" with "Continue", which judges only what is left. `canDrain` counts a running import, so an update waits for it. A second import is refused in words. Both folders are removed at the end.
- The cost comes from the engine's own price, or says it is in the plan, or "Unknown".
- Made-up exports only. **The owner's own data is never imported by us.**

### P4 · The Windows page
- The setup server gets `/overview`, drawn from the same reads, passed on from the gateway. The tray's "Open Life" opens it. Same nodes, details, activity, actions; its own tokens and fonts, light and dark. An action Windows cannot do is absent from the answer, decided by the host, as is "this PC" for "this Mac".
- **The page can run commands as the owner, and Activity shows what strangers wrote.** So every word from the host goes in as text, never as HTML, a strict content security policy forbids inline script and other origins, and a hostile message, title and log line are tests.
- A browser gives no path: the export is streamed to a route of the setup server into Life's state folder, with no 8 MiB cap, then follows P3.
- `acts-and-sends.md` limits this page to setup's files, reads and commands: that line, `SECURITY.md` and `docs/status-reads.md` change in the same PR.

### P5 · Life's memory use
Measured on 22 Dec: the real footprint is about 4.8 GB with speech idle and 6.6 GB working; RSS showed less because it leaves out swapped memory. No leak over days. Likely cause in `watch`: all parsed `.jsonl` files share a 64 MB budget that three reads alone overflow, so every pass parses everything again.
Built now, beside P1 since it touches other files: the footprint in the resource sample, the cache, the summary stamp, and extra search workers ending when idle with one kept warm. Every result and speed stays.
Left to the owner, because each costs speed: restarting speaker recognition when idle (about 500 MB, first use slower), and unloading the speech model after 1 minute instead of 5 (1.24 GB sooner, about 2.3 s to reload).

## Parity, checked by tests
- `overview.test.ts`: the fixtures parse, and together hold every action and every health. A new one without a made-up answer fails.
- The Mac and the Windows page each draw every fixture. The test looks **inside the node's own part**, so "Working" elsewhere proves nothing: its name, line, status, facts, recent, accounts, privacy and button are there, and its health.
- Pressing each action against a fake host has the effect that kind promises, on both. "Handled" is not enough.
- `import-previews.json` is drawn the same way.

## Proof
- P1: every row of the state table; two broken nodes; an unreadable store; each caller refused or allowed; a deleted message, a hidden source and a matter known only from one show no name and no words, in both Recent lists and in Activity; a failing and a hanging read; no phone number, address or raw ref in any worded line; timing on the owner's Mac.
- P2: hosted Swift build and tests; launch by login, update, swap, Finder, Dock and link; close, reopen, quit; each reference beside the built window in both themes; Reduce Motion; VoiceOver order; memory with the window open and closed.
- P3: new, repeated, unreadable, half and hostile zip; an import that meets a held lock waits; one stopped by a kill continues and judges only the rest; two at once.
- P4: the page driven in a browser with every fixture; the hosted Windows suite. No real PC is available: said in the report.
- P5: before and after, same work, same results.
- Live: on the owner's Mac after the automatic update, every fact read against its source.

## Order
The contract lands first. Then P1, P2 and P3 side by side; P4 after P1 and #4712; P5 beside them. The Settings thread owns the phone's Settings and #4702.

## Not in this plan
Replacing setup's Sources and Messaging pages; the phone app rebuilt on the Mac; settings on the Mac (superseded on 23 Dec 2026 by [`2026-12-23-overview-controls.md`](2026-12-23-overview-controls.md)); memory browsing; a live stream; sounds; telemetry; reading the owner's exports; revoking old pairings.

## Review
Independent plan review, Opus 5.6 in a fresh session, on `cb8b3a93f8`: reshape, ten blockers. All ten are taken with the smallest fix: quitting and Never sleep, marked launches, "Pair later", the state table and headline order, facts whose read was wrong, hidden sources, missing actions, the import's lock and restart, the Windows page's policy, and parity tests that look inside a node.

## Milestones
- [x] Contract, fixtures and pictures · P0 (#4713)
- [x] The host's answer · P1 (#4733, #4765, #4781)
- [x] The Mac window · P2 (#4738, #4858, #4863; the whole app and its 120 window tests pass on GitHub’s Mac, run 51239112646)
- [x] Importing ChatGPT and Claude · P3 (#4724)
- [x] The Windows page · P4 (#4748; not tried on a real PC)
- [x] Life's memory use · P5 (#4728; the live effect is read in P6)
- [ ] Live proof on the owner's Mac · P6 (seen live on 23 Dec: map, seven panels, Activity, dark; wording fixed in #4872 and #4874; open: Life keeps about 180 MB after its window closes. Measured 23 Dec on a hosted Mac: about 2 MB more for each open and close of the real window; text drawn alone in five ways (plain, large, fixed-width digits, rolling numbers, offset) stays flat, so the cause is in the map or its window and is not found. Probe: branch `t3/overview-memory`, never merged)
