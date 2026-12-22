# Life Thread & Composer — Scroll & Motion Acceptance Criteria

Reference grid for any change touching `ThreadView`, `LifeThread` scroll/pinning, `AskComposer`, `ChatComposer`, or `RootView`'s bottom bar. Call out items by number (`#1`–`#15`) when reporting regressions or verifying builds.

| # | Scenario | Expected Behavior |
|---|---|---|
| **#1** | **Arrival** (cold launch, tab return, notification, Live Activity) | Thread opens directly at the latest messages at the bottom — never a blank black screen. |
| **#2** | **Focus composer while at bottom** | Opening the keyboard (including when prompt suggestions expand the composer to 2 rows) pushes the chat smoothly upward so the latest messages stay visible right above the composer — zero black screen, zero blink. |
| **#3** | **Focus composer while scrolled up** | When scrolled up (`↓` visible), focusing the composer does **not** jump or push the chat position. |
| **#4** | **Scroll-to-bottom button (`↓`)** | Appears cleanly when scrolled >1 screen height above the real bottom, floats above the composer (or `AgentWorkPill`) without altering `safeAreaBar` height, and smoothly scrolls to the real bottom on tap. |
| **#5** | **Unified send arrival (typed + pendant)** | Any newly sent owner bubble (typed **or** from the pendant) launches smoothly upward from the composer with spring motion and lands at the **top** of the visible viewport. |
| **#6** | **Pinned streaming & rich visuals (no auto-follow)** | While pinned at the top, `Thinking...`, streamed text, and late-rendering rich visuals grow downward **below the fold** without auto-scrolling or following. The owner bubble stays locked at the top of the screen no matter what streams or renders beneath it — never jumping to the bottom or spoiling content before the user scrolls down. |
| **#7** | **Unpinning** | Pin releases **only** when the user decides to scroll down/away, taps `↓`, or sends a new message (which pins the new bubble at the top). |
| **#8** | **Earlier history prepend** | Scrolling near the top loads older messages seamlessly without jumping the visible content. |
| **#9** | **Smoothness & simplicity** | Fluid 60/120fps scrolling, zero lag/blink, one single-owner `ThreadScrollState` state machine (`.bottom` / `.reading` / `.pinned(UUID)`). |
| **#10** | **Composer mic & send geometry** | When Send (`↑`) is hidden, Mic (`🎤`) sits in the bottom-right slot. When text appears, Send slides in from the right and pushes Mic smoothly left; clearing text reverses it identically. In a chat, Send's slot is never empty: the sparkle holds it while the field is empty and Send cross-fades into the same slot, so Mic never moves. |
| **#11** | **Unfocused placeholder alignment** | When unfocused and empty (including with a prompt suggestion), the placeholder/suggestion text sits vertically centered on the single-row composer midline. |
| **#12** | **Inside-composer banner transitions** | Notices (`ComposerErrorCard` / `PendantNoticeLine`) and `FieldBar` expand/collapse smoothly inside the unified Liquid Glass composer shell — buttons (`+`, `🎤`, `↑`) never fly in from outside or jump frames. |
| **#13** | **Chat composer with a draft open** | One row at rest, nothing stacked above it; the placeholder is always `Message`. The sparkle starts a draft; with a draft open it opens `FieldBar` (`Revising draft · only tells Life`) with the draft's quick edits as chips. Words already typed stay the owner's own message and are back once the change is sent or closed. Out of reach the sparkle is dim and off. A merged chat shows its network inside the field, and words begun never change network on their own. Internal `Not asked:` schema jargon never leaks to the UI. |
| **#14** | **Unified Liquid Glass chrome** | All floating controls (composer, toasts, `↓`, pendant/settings discs, Duo tab bar) share the global `Glass.bar` tint — no mismatched opacity islands. |
| **#15** | **Copy & Reply under answers** | Every settled answer (late replies too) ends with a quiet `.meta` `Copy` · `Reply` row, part of the answer block: hidden while Life still writes, it adds its own height and changes no gap (`speakerGap`, `turnGap`, snug consecutive owner bubbles). Copy puts the words without Markdown marks on the pasteboard and ticks in place. Reply opens the composer's own `FieldBar` (`Replying to Life`), keeps words already typed, and names that answer to Life on send. |

## Invariants
- **Single scroll owner:** `ThreadScrollState` (`LifeThreadState`) wired into `ThreadView` is the sole owner of scroll intent and `.defaultScrollAnchor(..., for: .sizeChanges)`.
- **No keyboard scroll hack:** `safeAreaBar` + `.defaultScrollAnchor(.bottom, for: .sizeChanges)` in `.bottom` mode alone handle keyboard and composer height changes — never add a `keyboardWillShowNotification` `scrollTo`.
- **Geometry reports facts, never breaks a pin:** A short pinned answer can geometrically touch the bottom while still intentionally `.pinned(id)`.
- **Floating `↓` never resizes `safeAreaBar` and stays inside hit-testable bounds:** Render `scrollToBottomButton` inside `lifeStack`'s `ZStack(alignment: .bottom)` (never as a `VStack` child of `bottomBar` and never negatively offset outside `safeAreaBar`'s hit-test frame).
- **Reuse built-in composer chrome:** All composer banners and draft/reply bars go through `AskField` (`FieldBar`, `ComposerErrorCard`, `PendantNoticeLine`) — never detached floating boxes or bespoke composer animations.
