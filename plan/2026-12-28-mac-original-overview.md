# The original computer overview at the top of Settings on the Mac [DRAFTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/mac-original-overview`

## Goal

The owner: "i used to have this in settings ! i want the EXACT same one instead of this ugly one you gave me, the same
code, transitions animations etc". Settings in Life's Mac app opens with the page the computer's own window drew:
headline and detail, its cream button, Activity and Settings, the full-width map, panels, notices and motion.
It works the same whether the paired computer is this Mac or another one.

## Cause

`Settings/Mac/SettingsTopFlow.swift` loads only `overview-map.js`, squeezed into the settings column with its own HTML,
height and style overrides, made inert, and fed by `GET /live-flow`, which leaves out the headline, details, panels and
actions. The engine is shared; the page is not.

## Decisions

1. **One page.** The Mac app loads the unchanged `overview-page.html`, `overview.js` and every file it imports from the
   bundle. The hand-written HTML, the style overrides and the inert root are deleted. A change the page needs to live in
   the app is made in the shared files and must leave the host's own window and Windows as they are.
2. **The page's own requests, answered by the paired computer.** The web view's scheme handler passes a fixed list of
   method and path pairs through Life's existing connector client, which adds the token in Swift. The token never
   reaches the page. No other origin loads, and the page's content policy stays.
3. **One new door on the connector, for the Mac app's token only** (not the phone, an agent, or a helper). It runs the
   handlers the local window already uses, never a copy of them:
   - reads: `/status/overview`, its `activity` and `words`, `/status/settings`, `/overview/key-unsaved`,
     `/overview/screen`;
   - writes: `/status/settings`, `/overview/screen/forget`, `/overview/export`, `/overview/import`,
     `/overview/satellite/collect` and `disconnect`, and `/overview/press` for `turn_on`, `choose` and
     `continue_import` alone.
   Each is something the Mac app can already do through its tools, or the reviewer names it and it is left out.
   Settings kept for the phone stay refused through the same check the tools use.
4. **Left out of that door:** `/overview/satellite/pair-link` (it makes a new long-lived pairing that would outlast
   cutting off this app) and every action that acts on the computer's own screen: permissions, sign-ins, setup's pages,
   recordings from a folder and starting a stopped part. The page already hands those to its native window through
   `lifeHost`; in the app that bridge opens Life's own matching page (`OutsideThreadDoor`). Where Life has none, it says
   in one line to do it on that computer. No button does nothing.
5. **Placement.** Full width of the Settings pane, up to the page's own 1240 limit, above Life's blocks. The blocks below
   keep the 760 column. The page's height sets the web view's, so Settings scrolls as one page; an open panel, Activity
   or Settings must stay reachable and scroll naturally. `SettingsHome` drops what the page already says on the Mac
   (its title and the first alert card), without touching the iPhone.
6. `GET /live-flow` and its Swift model are deleted if nothing else reads them after this. A computer not yet updated
   answers 404: the page shows its own "isn't answering" notice. The app and the computer ship together.

## Privacy and authority

`SECURITY.md` says the full overview stays local. It now reaches the owner's paired Mac app over the same connection as
his chats and settings. It can hold account addresses and conversation words that this app can already read. Unpairing
ends it at once. `SECURITY.md`, `acts-and-sends.md`, `docs/status-reads.md` and the glossary change in the same PR.

## Checks that would expose a wrong result

- Server: for every path and method, a table of Mac app allowed; phone, agent, helper, conflicting claims, revoked and
  no token refused; every excluded press kind and `pair-link` refused; a phone-only setting refused.
- App: scheme handler refuses any path off the list; the token is not in the page; a slow or failed read shows the
  page's notice and never blocks Settings.
- Pictures from the real Mac build with a made-up Life at 1280, 1100 and 800 points wide, light and dark, next to the
  same data in the host's own page: map, broken node, helper Mac, open panel, Activity, Settings. A clip of the map
  opening, dots arriving, a panel and Activity.
- iPhone and Android: no changed file in their targets, before/after tool shows no difference.

## Milestones

- [ ] Door on the connector · D01
- [ ] The original page in Settings · D02
- [ ] Side by side pictures and design review · D03

One PR: the app half is useless without the door. Next: independent plan review.
