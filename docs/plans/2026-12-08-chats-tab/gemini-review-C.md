# Gemini plan review: PR C (9 Dec 2026), PLAN BLOCKED (5): apply all

Blocking
1. MCPClient.files() percent-encodes `?`: add `queryItems` (URLComponents) and a 410 case in PR C; every `/chat-files/<token>?form=` fetch depends on it.
2. `open: {url, label}` lacks a fallback: add optional `fallback` (app root URL) in PR B and Kit; gate the button on `canOpenURL(fallback ?? url)`; open `fallback` when `.universalLinksOnly` fails.
3. scripts/design-decisions.test.ts asserts `NavigationStack(path: Bindable(door).overlayPath)` and a `#### Checked picks` row + check per pick: update it to `lifePath`, add Checked picks rows for P1/P2/P3/P6/P7 and their acceptance checks.
4. FilePage temp files keyed by presentation.id vs Shown.id: set `.environment(\.pageID, page.id)` in OverlayPage and pass pageID from FilePage into `fileOnPhone(_:pageID:)`.
5. Renaming `topOverlay` to `topField` breaks AskField.swift:29 and RootView: update every caller (AskField included) rather than claiming it untouched; no alias (no shims).

Should
- List scripts/design-system.test.ts (SYSTEM_CAPS) and Catalog Samples (catalog-gallery.test.ts) for MessageBubble and every new view.
- Hoist `.environment(\.pageZoom…)` and `hasTrailingSideBar` onto the TabView so zoom-from-row works in Messaging.
- `TabbedPages.closeAll()` resets the selected tab to Life.
- Add `SettingsKey.messaging` and its page title for Settings → Messaging.
