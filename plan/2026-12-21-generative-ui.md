# Generative Rich UI (Shared Engine + Live Chat First) [IMPLEMENTING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/t3-rich-chat-ui-investigation
Thread: 6330e6aa-930d-4456-83ad-d99e8fb973ca
PRs: (pending)

## Objective

Give Life's agents one shared, strictly isolated HTML/CSS/SVG/JS rendering engine so the model can design bespoke, low-cognitive-load visuals on the fly—starting with **PR 1: Shared Groundwork + Live Chat (`Ask Life`)**—then extending the exact same engine to Requests to You, Inbox, and Matter pages, with retirement of superseded blocks handled as a separate follow-up PR after live verification.

## Observable success

1. In Live Chat on iPhone, Ask Life streams its short Markdown takeaway immediately and renders a crisp, on-brand `visual` block inline inside `ThreadView`'s `LazyVStack` with zero white flash, zero scroll jump, instant light/dark switching, and native `life:<ref>` deep-linking through `AnswerView.handleLink` (including inline `LinkUnfold` for evidence).
2. Security & privacy boundary holds under adversarial inputs in real `WKWebView` tests: zero external network requests, fresh `.nonPersistent()` store per visual, isolated height bridge (`WKContentWorld.defaultClient`), user-initiated main-frame link activation on validated read-only `refs` only, bounded heights, runaway/crash fallback to `visual.fallback`, and updated `SECURITY.md`.
3. Non-chat consumers (`SituationView`, `ComponentLinkView`) never execute `visual` blocks (`allowsVisual == false` renders `visual.fallback`), and unclosed/malformed/oversized fences never execute.

## Locked decisions (owner, 2026-12-21)

1. **Sandboxed local JS in `visual` blocks**: Enabled from day 1 (`script-src 'unsafe-inline'` inside strict CSP + per-visual `.nonPersistent()` `WKWebsiteDataStore` + `WKNavigationDelegate` blocking all non-`life:` navigations).
2. **In-app Component Gallery (`apps/ios/Life/DesignSystem/Catalog/`)**: Add one indexed `visual` sample so `catalog-gallery.test.ts` stays green; plan full in-app gallery cleanup for a later pass.
3. **Plan review & delivery**: Single independent plan review by Astra, then full send on PR 1 (shared groundwork + Live Chat `visual` block).
4. **Block retirement split (folded from Astra plan review)**:
   - **Keep `phrase` native permanently** — `PhraseBlock.swift` provides native `AVSpeechSynthesizer` speech playback and full-screen driver display (`PhraseShown`).
   - **Defer retiring `table`, `document`, `timeline` to a separate follow-up PR (PR 2)** after live iPhone proof of `visual`, read-only inventory of stored thread history, and explicit owner sign-off on replacing `table`/`document` source-grounding & arithmetic checks (`valueProblemOf`). PR 1 breaks zero stored answers and preserves existing grounding.

## Technical groundwork (PR 1: Shared Engine + Live Chat)

### 1. Wire & Server Contract (`CATALOG = 5`)
- **`apps/server/src/wire/answer-blocks.ts`**:
  - Add `BLOCKS.visual` (`since: 5`):
    - `html`: `z.string().trim().min(1)` with UTF-8 byte length `<= 64_000` (inner HTML fragment; aligned on UTF-8 bytes with Swift).
    - `fallback`: `z.string().trim().min(1)` with UTF-8 byte length `<= 1_000` (required plain-text/Markdown fallback; aligned on UTF-8 bytes with Swift).
    - `title`: `z.string().trim().min(1).max(120).optional()`.
    - `refs`: `z.array(LifeRef).max(20).optional()` (every `life:<ref>` the visual may link to).
  - Bump `CATALOG` from `4` → `5` (update `apps/ios/Kit/Tests/LifeConnectorTests/LifesEnumsTests.swift` and `apps/ios/LifeWire/Sources/LifeWire/Thread/AnswerBlocks.swift`).
  - No regex HTML sanitization as a security mechanism: `BLOCKS.visual` enforces bounded shape/size; `checkedBlockOf` validates every ref in `refs` (dropping invalid refs like `timeline` does, so the visual stays valid while only verified read-only refs remain tappable); runtime isolation is enforced strictly in WebKit.
  - Cover both streaming (`hearAnswer`) and non-streaming (`checkedTextOf`, including follow-ups and delegated results) in tests.
- **Prompting (`apps/server/src/agent-service/registered-agent-tools/agent-tool-mcp.ts` + main session brief)**:
  - Compact ~15-line **Life Visual Brief**: fragment-only HTML (no `<html>`/`<head>`/`<body>`), use injected CSS variables from `assets/brand/tokens.css` and the small set of layout helpers, phone-first (`340–390pt`), `>= 44pt` touch targets, zero borders/hairlines/drop shadows, `tabular-nums`, calm semantic accents (`--flag`, `--ai`, `--ok`), no em-dashes, list every tappable `life:<ref>` in `refs` and link it with `<a href="life:...">`, always provide a concise `fallback`, and "use only when a visual beats prose."
  - **One-shot in Live Chat** (prose streams first, no preview round-trip).

### 2. Client Parsing & Consumer Eligibility (`LifeWire` + `AnswerView`)
- **`apps/ios/LifeWire/Sources/LifeWire/Thread/AnswerBlocks.swift`**:
  - Add `LifeBlock.Visual` (`html`, `fallback`, `title`, `refs: [String]`) and bump `LifeBlock.catalog = 5`.
  - **Unclosed fence safety**: `AnswerPart.scan` tracks whether a fence was explicitly closed (`isClosed`). `.visual` is **only** parsed from a closed fence; unclosed fences never produce `.visual`.
  - Enforce local size/shape validation (`html.utf8.count <= 64_000`, non-empty `fallback <= 1_000`, `refs.count <= 20`); malformed or oversized `.visual` blocks are dropped (never executed).
- **`apps/ios/Life/Thread/AnswerView.swift` & `BlockView.swift`**:
  - Add explicit `allowsVisual: Bool = false` on `AnswerView` (passed `true` only from `ThreadView` and the `Catalog` visual preview; defaults `false` in `SituationView` and `ComponentLinkView`).
  - When `allowsVisual == false`, render `visual.fallback` as plain Markdown.
  - When `allowsVisual == true`, render `RichVisualView` and route validated `life:` taps through the exact `AnswerView.handleLink($0, in: i)` path (preserving full-screen Matter/Person/Ask opening AND inline `LinkUnfold` for evidence).

### 3. Shared iOS Renderer (`RichVisualView`) — Strict Isolation Contract
- **Location**: `apps/ios/LifeUI/RichVisualView.swift` (or `apps/ios/Life/Blocks/RichVisualView.swift`, reusing bundled `tokens.css` values + `DMSans.ttf`).
- **No WebView pooling in PR 1** (`ponytail` ultra: keep it simple, measure cold-start lag first, and guarantee a fresh isolated store per visual).
- **Per-visual isolation & WebRTC blocking**:
  - Each `WKWebView` gets its own **fresh `WKWebsiteDataStore.nonPersistent()`** (never shared across visuals, preventing cross-visual in-memory state leaks).
  - Hard CSP `<meta>` injected by the host shell:
    `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;`
  - **WebRTC lock-down** (since CSP `default-src 'none'` does not restrict WebRTC): at `.atDocumentStart` in `.page` (before any visual script runs), inject a non-configurable/frozen lockdown script redefining `RTCPeerConnection`, `webkitRTCPeerConnection`, `RTCDataChannel`, `RTCSessionDescription`, `RTCIceCandidate`, and `navigator.mediaDevices` to `undefined` (`writable: false, configurable: false`), plus disable `allowsInlineMediaPlayback` and compile a `WKContentRuleList` blocking all `http`/`https`/`ws`/`wss` loads as defense in depth.
  - **Host Brand Shell**:
    - Exact tokens from `assets/brand/tokens.css` (without the remote Google Fonts `@import`; uses `-apple-system` for body/UI and bundled local `DMSans.ttf` via `data:` font-face for display `>= 24px`).
    - Small set of layout/brand helpers (`.card`, `.stack`, `.row`, `.grid-2`, `.num`, `.muted`, `.pill`, `.quote`, `.flag`, `.ai`, `.ok`; zero borders/shadows by default).
  - **Isolated bridges (`WKContentWorld.defaultClient`)**:
    - **Height bridge (`lifeHeight`)**: Host injects its `ResizeObserver` `WKUserScript` in `WKContentWorld.defaultClient` and registers `WKScriptMessageHandler` (`lifeHeight`) in `WKContentWorld.defaultClient` — generated page JS runs in `.page` and cannot see or invoke `window.webkit.messageHandlers.lifeHeight`. Swift validates finite numeric height, clamps to `[44, 2400]` pt, caches `(contentHash, widthBucket, dynamicTypeSize) -> CGFloat` in memory for `LazyVStack` scroll stability, and cross-fades `opacity 0 → 1` on first paint.
    - **Trusted link bridge (`lifeLink`)**: Host registers a capture-phase `click` listener in `WKContentWorld.defaultClient` that checks `event.isTrusted === true`, finds the nearest `<a href="life:...">` ancestor, calls `event.preventDefault()`, and posts `{ ref }` to `WKContentWorld.defaultClient`'s `lifeLink` handler. Swift verifies `ref` is in the visual's server-validated `refs` allowlist AND is a read-only ref before handing off to `AnswerView.handleLink`. Synthetic `anchor.click()` / `dispatchEvent(new MouseEvent('click'))` has `event.isTrusted === false` and is ignored.
  - **Navigation & popup gating (`WKNavigationDelegate` + `WKUIDelegate`)**:
    - `webView(_:createWebViewWith:for:windowFeatures:)` always returns `nil` (blocks `window.open` / popups).
    - `decidePolicyFor navigationAction`: allow **only** the initial `about:blank` main-frame load; cancel **every** other navigation unconditionally (`life:*`, `http`, `https`, `file`, `data`, `blob`, `javascript`, `tel`, `mailto`, `<meta refresh>`, script-driven `location.href`, subframes).
  - **Runaway/crash resilience**:
    - `webViewWebContentProcessDidTerminate` or initial load/measurement timeout (2 s) tears down WebKit and renders `visual.fallback`.
    - `isOpaque = false`, `backgroundColor = .clear`, `scrollView.isScrollEnabled = false`, `bounces = false`; live light/dark & Dynamic Type sync via `evaluateJavaScript` in `.defaultClient`.
- **`SECURITY.md`**: Document `RichVisualView`'s local isolated WebKit rendering, zero-network invariant, per-visual ephemeral store, and read-only `life:` ref handoff.

### 4. Follow-up Phases (out of PR 1 scope, reusing `RichVisualView`)
- **PR 2 (Block retirement)**: Read-only inventory of stored `table`/`document`/`timeline` usage, owner sign-off on replacing `table`/`document` arithmetic grounding, then nuke `table`, `document`, `timeline` across `answer-blocks.ts`, `AnswerBlocks.swift`, `BlockView.swift`, `AnswerView.swift`, `ComponentLinkView.swift`, `LifeBlock.Timeline+Item.swift`, `CatalogView+Timeline.swift`, `scripts/gates/swift-enums.test.ts`, `apps/design/`, and E2E `TL1`/`TL2`/`H1`/`MS14`, followed by a fresh incremental iPhone check.
- **Phase 2 (Requests to You)**: Optional `visual` on `Ask` (`request-submission.ts`) rendered in `CardFullScreenView.swift` above native `DraftCard`, `SignInForm`, Face ID, and `AskActionsSection`.
- **Phase 3 (Inbox Tab)** & **Phase 4 (Matter Pages)**: Async-generated cached HTML in `InboxTab.swift` (with deterministic flat "All open" escape hatch) and `MatterFullScreenView.swift` (above native `MatterControlBar` and closure controls).

## Milestones

- [x] Pass Astra plan review on reshaped plan · M01
- [x] Build shared `RichVisualView` + host brand shell + `WKContentWorld.defaultClient` height bridge + `SECURITY.md` update · M02
- [x] Write adversarial WebKit isolation tests (network silence, CSP, script nav, height bridge isolation, crash fallback) · M03
- [x] Wire `visual` block (`CATALOG = 5`) on server (`answer-blocks.ts`, `main-session-lines.ts`, `agent-tool-mcp.ts`) + `LifeWire` (`AnswerBlocks.swift` closed-fence & size validation) + `AnswerView`/`BlockView` (`allowsVisual`) + 1 `Catalog` sample · M04
- [ ] Run fast local checks + flash to iPhone via shared `install-build` and verify live chat (light/dark, `LazyVStack` scroll, `life:` links, interactive JS) · M05
- [ ] Independent PR review & land PR 1 on `main` · M06

## Verification checks (PR 1)

- **Adversarial WebKit isolation suite (Strict)**: real `WKWebView` tests with BOTH a **local TCP/HTTP loopback listener** AND a **local UDP loopback listener** (verifying **0 TCP/HTTP requests and 0 UDP ICE/STUN packets received** — including dynamically constructed URLs) covering:
  - `fetch()`, `XMLHttpRequest`, `WebSocket`, `RTCPeerConnection` (ICE/STUN against local UDP listener)
  - `<img src="http://...">`, `<svg><image href="http://..."/></svg>`, CSS `url(...)` & `@import`
  - Dynamic `<script src="http://...">`, `<link rel="prefetch">`, `<iframe src="http://...">`, `<form action="http://...">`, `<meta http-equiv="refresh">`
  - `window.open(...)`, `data:`, `blob:`, `javascript:` navigations
  - Script-driven `location.href = "life:matter_..."` AND synthetic `anchor.click()` / `dispatchEvent(new MouseEvent('click'))` (both must NOT invoke native link handler); genuine trusted tap on a validated read-only `refs` link DOES invoke `AnswerView.handleLink`
  - Page-JS attempting `window.webkit.messageHandlers.lifeHeight.postMessage(...)` and `lifeLink.postMessage(...)` (both must be `undefined`/blocked because handlers live in `.defaultClient`)
  - Oversized height clamping & crash/timeout fallback to `visual.fallback`
- **Server & LifeWire tests**: `answer-blocks.test.ts`, `main-session-blocks.test.ts` (streaming `hearAnswer` + `checkedTextOf` + follow-ups/delegated results), `LifeThreadTests.swift` (unclosed fence, malformed, oversized, unsupported catalog `< 5`, replayed stored text, `allowsVisual == false` fallback), `LifesEnumsTests.swift`, `catalog-gallery.test.ts`.
- **Live iPhone check**: incremental flash via `install-build` (coordinating with sibling UI thread), verifying light & pure-black dark mode, Dynamic Type, `LazyVStack` scroll stability, interactive local JS, and `life:` deep links.
