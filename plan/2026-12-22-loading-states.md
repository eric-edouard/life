# Loading states: one spinner, no fake content, sequenced arrivals [DONE]

Created: 2026-12-22
Updated: 2026-12-24
Branch: t3/loading-state-ux-audit
Work-Outcome: On the iPhone app outside Inbox and Settings, no screen draws fake content while it loads; each shows what it already knows, then Life's spinner, then its content in order.

## Request

The owner asked for a loading-state audit (22 Dec 2026), saw every item beside its proposed behaviour, and approved all of them. His rules: the main thread always shows the data it has; with none, Life's small spinner in the centre of the screen; Life's spinner everywhere, never the system's; opening an ask or a matter discloses progressively with sequenced entrances and exits. Inbox and Settings are being reworked elsewhere and stay out, except where a shared part forces a one-line change.

## What was proven on the simulator (made-up data)

| Screen | Today |
| --- | --- |
| Tap on "Draft for Ben is ready" | `DraftLandingPage` draws six fake chats, on the Life tab, clipped at the left. Every chat-draft notification takes this path, since it keeps only a digest |
| Thread with nothing cached | The setup interview's prompt draws while the thread is still being read, then overprints the messages for about 0.3 s |
| Ask | Fake title, lines and button; "Loading request…" appears 0.25 s later and pushes them down; hard cut (two `PageShell` branches) |
| Matter | Grey bars, then a one-frame cut, with a hole under "Waiting on you" (its rows alone fade in) |
| Person | Grey bars smear over the words during a cross-fade |
| Chat | Life's spinner is right; the messages cut in; the failure notice has no side margin |

From code only: "Working on" shows a bare heading until read; link previews, chat info, forward and message versions cut in; native spinners in `OmiUpdateCard` and the Watch app; pull to refresh is the system's.

## Rules

1. What is known (title, face, name, cached content) draws on the first frame, unanimated, and never moves.
2. No fake text, rows or buttons.
3. Nothing arrived after 0.3 s: `Spinner`, centred. A faster read shows no spinner at all.
4. The spinner leaves, then the content's sections rise in reading order, 80 ms apart. Reduce Motion: fades.
5. A load that is not running (out of reach, failed) shows its notice, never a spinner.

## Approach

**One part, `DesignSystem/PageLoading.swift`**, replaces `PageLoadingSkeleton` and `ChatListSkeleton` (both deleted): the spinner after 0.3 s, centred in the room it is given, leaving with `Motion.replaces`. `isContinuing` skips the wait when one loading page hands over to another. Its companion for what follows is `Motion.replaces` or the existing `.arrives(after:)`; no new motion is added.

**`PageShell(isLoading:)`** draws `PageLoading` over the scroll view, so it is centred on screen, not in the scrolled content. `PageShell` also takes `hasActions:` at run time.

1. **Draft notification.** `NotificationRoute.requestForOwner` gains `name`, read back from the notification's visible title by `DraftReadyNotification.name(inTitle:)`, beside `title(to:)`. Nothing new is stored. With a name, `.draftLanding` belongs to Messaging, hides the tabs and shows the chat's head with that name over `PageLoading`; without one it stays where it is with the spinner alone. It then becomes the chat page (`isContinuing`, so the spinner never blinks). Ending on a card (already handled, failed, not a chat draft) first closes the landing on Messaging: `TabbedPages.replace` only clears the target tab, so it would otherwise stay there for good. Out of reach: head and notice, no spinner.
2. **Thread.** While `cards.read.value` is nil and no line exists: `PageLoading` over the thread, no prompt. The prompt or the calm mark draws only once the read is in. Failed with nothing cached: `PageLoadNotice` with Try again. Out of reach: the app's toast already says it.
3. **Ask.** One `PageShell` for loading and loaded (`hasActions: ask != nil`), so the swap animates. Header, then context, then draft and answers. The "Loading request…" line goes. An ask already held draws at once.
4. **Matter.** The known title keeps one identity and place from the first frame, with the status pill's room held above it. Then controls, "Waiting on you" with its rows, and each following section. The hole closes because the rows arrive with their section. `ThreadView` passes the matter's title when it has it.
5. **Person.** Face and name keep their identity and place; the rest rises. Only a name known: the face's room is held empty.
6. **Chat.** Messages come in with `Motion.replaces`, already at the bottom. The failure notice gets the page's margin.
7. **Chat list, archived, search.** `PageLoading` as an overlay on the list.
8. **"Working on".** Heading, `PageLoading`, then the rows; a failure gets `PageLoadNotice`.
9. **Link previews, chat info, forward, message versions, file, artifact.** `PageLoading` where they drew a bare spinner; the content follows with `Motion.replaces`.
10. **System indicators.** `Spinner` moves to `Shared/` so the Watch can draw it. The pendant firmware check and the Watch button use it. Determinate bars on the pendant's screens take one `ProgressBar` part (a `tint` track, an `fg` fill); `CatchUpLine` with no fraction yet shows the spinner.
11. **Pull to refresh.** One `.refreshes { }` modifier: the system's gesture, its indicator cleared, Life's spinner in its place. Clearing the indicator is app-wide (`UIRefreshControl` appearance), so Inbox and Settings change one word each.

**Check.** The rule against `ProgressView(` only lists findings today. A blocking test in `design-system.test.ts` allows `ProgressView(` in Settings' two files and `ProgressBar` alone, and `.redacted(` nowhere. `design-decisions.test.ts` follows the new landing.

**Docs in the same change.** `docs/product.md`, `docs/glossary.md`, `docs/design/philosophy.md`, `docs/design/not-designed-yet.json`, `apps/ios/AGENTS.md`, the design brief (which today asks for a skeleton) and the parts gallery.

**Kept on purpose.** `ShimmerText` over real words and `VisualLoadingCanvas`: both show work under way, not fake content.

## Plan review (Opus 5.6, 22 Dec): one blocker, folded in

- **A landing still waiting could pull him away.** On Messaging it would outlive a later tap that opens Life, then land under him. `TabbedPages.replace` and `closeAll(in:)` now close a page still landing whichever tab holds it (`TabbedPage.isLanding`; this replaces the special close above), and the landing goes on only while it is the top layer, checked again when it becomes so.
- `isContinuing` became the moment loading began, so a fast landing still shows no spinner. Arrivals start at order 1, after the spinner left.
- The matter's asks are kept before the matter is published, so its rows land with their heading.
- The spinner shows only for a load that runs or is about to; "Working on" keeps its notice until a read succeeds; an ask out of reach says so in its notice.
- The landing hides the system's tab bar too. `Spinner.swift` stays where it is and the Watch lists the file.
- Pull to refresh: the spinner follows the pull, so nothing is invisible; the check also blocks a raw `.refreshable`.

## Checks

- Kit: a waiting landing, then a Life `replace`, then `closeAll(in: .life)`: no landing is left.

- Kit tests: the name read back from the title (including a name holding " is ready", another title, an empty one); the route carries it; a landing on Messaging that ends on a card leaves no page behind.
- E2E, through a scenario's new `slow` seconds: an ask shows no answer button before its read, then its question; a thread being read shows no interview prompt, then its messages. Existing flows for asks, matters, chats and search rerun.
- Recordings read frame by frame, same scenarios as the audit: no frame with two states over each other, no title that moves, no spinner under 0.3 s. iPhone 18 Pro and Duo (folded, open), light and dark, plus Reduce Motion on one page.
- Independent visual review of the captures and code review of the exact head.

## Risks

- `Arriving` starts hidden and shows itself in `onAppear`: its order must be fixed before the content appears. Each page sets it when `PageLoading` appears, never later.
- `hasActions` changing at run time could reset `PageShell`'s scroll on the Duo. The panes' state lives above it; checked open landscape.
- Open PRs #4670 and #4673 touch `RootView`, `ThreadView` and `E2ELife`: small edits there, rebase before landing.

No stored data, server, wire or permission changes. Recovery is a revert.

## Milestones

- [x] Plan passed · L1
- [x] Built · L2
- [x] Proven on both phones · L3
- [x] Reviewed and landed · L4 (#4690)
- [x] Visual review's points · L5 (#4791, #4768)

## Amendment 1: the visual review (23 Dec 2026, Opus 5.6, captures only)

Ask, matter, person, dark mode and Reduce Motion passed. To land in one follow-up PR, filmed first:

- [x] Written: search shows the small spinner under the chats while the messages still come.
- [x] Written: a draft notification out of reach shows the same notice as every page, with Try again.
- [x] Written: the landing's head holds the initial, so the name doesn't move when the picture comes.
- [x] Written: under "Couldn't open", the second line gives a reason (Life ran into a problem, or the connection dropped).
- [x] Pull to refresh in Messaging: the big title slid behind the pinned search field. Fixed in #4768; #5151 then made the title small and took the search away.

Left as is: iOS shows Life's last screen for a moment while it switches apps, before it hands over the tap. The date pill of a chat fades as it does on every visit.

## Outcome (24 Dec 2026)

Looked at on simulators with made-up data, on main of that day. iPhone 18 Pro: three pulls to refresh, measured in every frame (the spinner never blinks), a thread whose first read fails, a file still loading, and the pages out of reach. iPhone Duo, folded and unfolded: an ask and a matter, loading then loaded.

- Found and fixed: out of reach, the connection toast covered the top of the page's own notice on an ask, a person and a draft. The notice now starts below it.
- The two `LS1LoadingStatesTests` had never run and could not pass: their made-up Life took 10 s, the time after which the app rightly says it can't reach the computer. They now hold the answer until the wait is checked, and pass.
- The slow search's spinner (first point of the amendment) went with Messaging's search in #5151.
- Not looked at: the Duo in dark mode, large text, or half folded; a refresh that fails.
