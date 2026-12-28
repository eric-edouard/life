# The original computer overview at the top of Settings on the Mac [READY]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/mac-original-overview`

## Goal

The owner: "i used to have this in settings ! i want the EXACT same one instead of this ugly one you gave me, the same
code, transitions animations etc". Settings in Life's Mac app opens with the page the computer's own window drew:
headline and detail, its cream button, Activity, the full-width map, panels, notices and motion. The Mac app keeps ONE
Settings built from the phone's own pages, so the page's own Settings button and view stay off under `?in=app`.
It works the same whether the paired computer is this Mac or another one.

## Cause

`Settings/Mac/SettingsTopFlow.swift` loads only `overview-map.js`, squeezed into the settings column with its own HTML,
height and style overrides, made inert, and fed by `GET /live-flow`, which leaves out the headline, details, panels and
actions. The engine is shared; the page is not.

## Decisions

1. **One page.** The Mac app loads the original `overview-page.html`, `overview.js` and every file it imports under
   `?in=app` from the bundle (`overview-settings.js` is loaded dynamically only without `?in=app` and is not bundled).
   The hand-written HTML, the style overrides and the inert root are deleted.
   One flag in the page's address (`?in=app`, read before `replaceState`) covers the few differences below, in the
   shared files. Without it the host's own window and Windows stay exactly as they are.
2. **The page's own requests, answered by the paired computer.** The scheme handler passes a fixed list of method and
   path pairs through Life's connector client, which adds the token in Swift; the page never holds it. It answers with
   real status codes and bodies (400 words, 404, 401), keeps the token refresh, allows 20 s for reads and 65 s for
   presses, and sends the page's content policy. No other origin loads.
3. **One new door, for the Mac app's token alone** (`appKindOfAuth(...) === "macApp"`): `overviewRoutes` itself behind a
   path and press-kind filter, never a copy. Reads: `/status/overview`, `activity`, `words`, `/overview/screen`.
   Writes: `/overview/screen/forget`, `/overview/satellite/collect` and `disconnect`, and `/overview/press` for
   `turn_on` and `choose`. `/status/settings` (GET and POST) stays out of the door: the Mac app has ONE Settings built
   from the phone's own pages (`read_settings` and `change_setting`). The app's tools already do these, but for pausing
   the helper Mac.
4. **Not through the door:** `key-unsaved` (404: it would reopen Backup every five seconds, and only the phone can
   settle it), exports, imports, `continue_import`, `pair-link`, and what acts on that computer's own screen. Under the
   flag the page hands these, `page`, `older_chats` and every sign-in to `lifeHost`, which opens Life's page:

   | Action | Opens |
   | --- | --- |
   | network `sign_in`, `older_chats`, setup `messaging` | `reconnectNetwork`, `messagingNetworks` |
   | setup `ai`, `backup` | `aiUsage`, `computerBackup` |
   | setup `power`, `computer_screen` | `finishAtComputer` |
   | setup `sources`, `langs`, `pair`, Google, `permission` | `setupStep` |
   | `retry`, recordings, exports, imports, "Copy key" | one line: do it on that computer, by its name |

   Coming back from a sign-in clears the node's "Opening…". No button does nothing.
5. **Placement by the page's own `surface` message.** The overview is one self-contained SwiftUI view filling the width
   it is given, placed in a full-width slot outside the reading width so it can sit at the top of `SettingsHome` now and
   move into its own pane later.
   - The map: natural height, up to 1240 wide, Settings scrolls and Life's blocks follow at the 760 column.
   - Activity: the web view fills the visible pane and scrolls itself; Life's blocks hide.
   - A dialog over the map is always in sight. No room is added for the traffic lights.
   - Below the page's own 860 breakpoint it is scaled down (`pageZoom`), so the animated map never collapses.
   - It stops reading while Settings is covered, away or in the background (`life:seen`).
   - `SettingsHome` is not rearranged beyond replacing `SettingsTopFlow` (a designer decides what stands around it).
6. **Words name the paired computer**, never "this Mac", when the page runs in the app, through `onThisComputer`.
7. `GET /live-flow` and its Swift model are deleted if nothing else reads them after this. A computer not yet updated
   answers 404 and the page shows its own notice. The app and the computer ship together.

## Privacy and authority

`SECURITY.md` says the full overview stays local. It now reaches the owner's paired Mac app over the same connection as
his chats and settings: account addresses, conversation words, today's window titles, and Activity's log lines, which
can hold error text and file paths. No key or password is in them. Unpairing ends it at once. `SECURITY.md`,
`acts-and-sends.md`, `docs/status-reads.md`, the glossary and `host-activity.ts`'s comment change in the same PR.

## Checks that would expose a wrong result

- Server: for every path and method, Mac app allowed; phone, agent, helper, conflicting claims, revoked and no token
  refused; every press kind and path left out refused.
- App: any path off the list refused; the token never in the page; a refused setting shows Life's own words; a slow or
  failed read shows the page's notice and never holds Settings.
- Every action kind in `fixtures/overview/everything.json` ends in a page or a sentence. An unsaved backup key opens
  nothing. Opening Activity makes a bounded number of reads. The page shrinks back after Activity closes.
- Pictures from the real Mac build with a made-up Life at window widths 1280, 1100 and 900, light and dark, beside the
  host's own page on the same data: map, broken node, helper Mac, panel, dialog, Activity. A clip of the map
  opening, dots arriving, a panel and Activity.
- The host's own window and Windows' page draw as before. iPhone and Android: no difference.

## Milestones

- [ ] Door on the connector · D01
- [ ] The original page in Settings · D02
- [ ] Side by side pictures and design review · D03

One PR: the app half is useless without the door. Independent plan review: its corrections are in this version.
