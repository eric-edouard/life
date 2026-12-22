# Life Thread & Composer — Scroll & Motion Acceptance Criteria

Reference grid for any change touching `ThreadView`, `LifeThread` scroll/pinning, `AskComposer`, or `RootView`'s bottom bar. Call out items by number (`#1`–`#9`) when reporting regressions or verifying builds.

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
| **#9** | **Smoothness & simplicity** | Fluid 60/120fps scrolling, zero lag/blink, one single-owner `ThreadScrollMode` state machine (`.bottom` / `.reading` / `.pinned(UUID)`). |

## Invariants
- **Single scroll owner:** `ThreadScrollMode` in `ThreadView` is the sole owner of scroll intent and `.defaultScrollAnchor(..., for: .sizeChanges)`.
- **No keyboard scroll hack:** `safeAreaBar` + `.defaultScrollAnchor(.bottom, for: .sizeChanges)` in `.bottom` mode alone handle keyboard and composer height changes — never add a `keyboardWillShowNotification` `scrollTo`.
- **Geometry reports facts, never breaks a pin:** A short pinned answer can geometrically touch the bottom while still intentionally `.pinned(id)`.
- **Floating `↓` never resizes `safeAreaBar`:** Render `scrollToBottomButton` as an overlay above `bottomBar`, not as a height-changing `VStack` child.
