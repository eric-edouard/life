# Plan: Tier 2 In-App Clean Checkout WebView & Stream Telemetry (PR 5)

Date: 2027-01-02 (Revised after R1 plan review)
Scope: Strict (touches `apps/server/src/host/http/`, `apps/server/src/host/site-sign-in/`, `apps/server/src/memory/asks/needs.ts`, and all three client apps).
Lenses: `unhobble` (give agents verified checkout-tier evidence; keep permissions, lockout, URL/cookie boundaries, and zero-JS isolation deterministic in code), `ponytail` ultra (reuse `checkout-url.ts`, `SiteSignInGate`, `OutsideThread.browserTurn`, and `BrowserTurnPage` containers in-place; zero new dependencies; zero legacy shims), and `life-ui-ux-design`.

## Goal

Complete the third tier of the approved unified one-checkout design (`dec_a1c86b4735eb`) and close the remaining stream-telemetry gap:
1. **Tier 1 (already live):** Verified zero-cookie `checkoutUrl` opens in `SFSafariViewController` (iPhone) / Partial Custom Tab (Android) / Safari (Mac).
2. **Tier 2 (this PR):** When a guest cart cannot move via URL alone, verify in a fresh browser whether its guest cookies alone preserve the exact items and total. If so, open a clean, zero-JS in-app `WKWebView` (iPhone) / `WebView` (Android) seeded with those guest cookies over the Mac link — supporting Apple Pay / Google Pay, saved cards, and GET/POST 3DS popups, with `"Open in Safari"` / `"Open in Chrome"` for shop passkeys and instant in-place `"Open on computer instead"` fallback to the still-held computer browser. On the Mac app, no `checkoutUrl` keeps opening full-screen `BrowserTurnPage` (per the approved card).
3. **Tier 3 (already live):** Adaptive binary CDP stream (`GET /browser-turn/stream`) as automatic fallback whenever neither URL nor cookies alone preserve the cart, or when the owner taps `"Open on computer instead"`.
4. **Stream telemetry (this PR):** Emit strictly content-free `browser-turn.step` telemetry (`stream.open`, `stream.close`, `handoff`) with counts, duration, and byte totals only — never URLs, coordinates, cookies, or pixels.

## Design & Contracts

### 1. Need, Cookie Sanitizer & CLI (`needs.ts`, `checkout-url.ts`, `browser-sessions.ts`, `browser-use.ts`, `browser-command.ts`)
- **`BrowserNeed` (`apps/server/src/memory/asks/needs.ts`):**
  - Add optional `inAppCheckout: z.literal(true).optional()`.
  - Allowed only when `mode === "page"` AND `checkoutUrl === undefined` (Tier 1 beats Tier 2; rejected on `mode: "captcha"` or alongside `checkoutUrl`).
- **Cookie sanitizer & cookie-backed verification (`apps/server/src/host/platform/checkout-url.ts`):**
  - Define `CheckoutCookie` (`name`, `value`, `domain`, `path`, `expires?`, `httpOnly?`, `secure?`, `sameSite?: "Lax" | "None" | "Strict"`).
  - `sanitizeCheckoutCookies(raw, { allowLoopback })`:
    - Rejects any cookie whose `name`, `value`, `path`, or `domain` contains C0/C1 control characters, `\r`, `\n`, or `;` (prevents `Set-Cookie` attribute injection on Android).
    - Requires `path` to start with `/`; requires `domain` (after stripping an optional single leading `.`) to be a valid public domain (rejecting `localhost`, `.local`, `.internal`, `.arpa`, and IP literals unless `allowLoopback`).
    - Preserves host-only vs domain semantics: no leading `.` means host-only; a leading `.` means domain cookie.
    - Rejects payloads exceeding **150 cookies** or **64 KiB** serialized UTF-8 JSON.
  - Use browser-level CDP **`Storage.setCookies`** (matching `site-browser.ts:353-359` — no `Network.enable` or session attach needed), passing `...(c.domain.startsWith(".") ? { domain: c.domain } : {})` and `url: "https://" + c.domain.replace(/^\./, "") + c.path` so host-only cookies and `__Host-` prefix cookies stay intact!
  - Share one internal fresh-browser runner (`verifyCheckoutInFreshBrowser`) for both `verifyZeroCookieCheckoutUrl` (0 cookies) and `verifyCookieCheckoutUrl` (sanitized cookies, zero `localStorage`/`sessionStorage`, zero JS), both guarded by the fail-closed `Fetch.enable` document redirect guard, settle loop, collapsed summary expansion, and snapshot analysis.
- **Unified CLI & safe non-destructive `--from` verification (`browser-use.ts`, `browser-sessions.ts`, `browser-command.ts`):**
  - Add `BrowserUse` variant `{ kind: "verifyCheckout"; id: string; expectedItems?: string[]; expectedTotal?: string }`.
  - In `runBrowserUse`, handle `kind === "verifyCheckout"` **outside** `withinLimit(..., () => closeSession(use.id), USE_LIMIT_MS)` so a slow verification never destroys the live shopping browser:
    1. Briefly validate the open session is neither `isBusy`, `isHis`, nor `ownerHold`, mark `session.isBusy = true`, read its current public `https:` URL (`validateCheckoutUrl`) + browser-level `Storage.getCookies` within a short 10 s timeout (on timeout/error, throw `notDone` without calling `closeSession`), then immediately clear `session.isBusy = false` and bump `lastUsedAt`.
    2. Never return or print cookies to stdout. Run Tier 1 (`verifyZeroCookieCheckoutUrl`) first; if `ok: true`, return `{ ok: true, tier: "browser", checkoutUrl: currentUrl, ... }`. Otherwise run Tier 2 (`verifyCookieCheckoutUrl` with sanitized cookies); if `ok: true`, return `{ ok: true, tier: "inApp", ... }`. Otherwise return `{ ok: false, tier: "computer", reason, ... }`.
  - `life browser verify-checkout-url [url] [--from <web_id>] [--expect-item <text>] [--expect-total <amount>]`: requires exactly one of `<url>` or `--from <web_id>`.
  - `life browser hand <id> [--checkout-url <url> | --in-app]`: rejects passing both flags; `--in-app` validates current page URL with `validateCheckoutUrl` (public `https:` only) and prints `{ browser: id, inAppCheckout: true, kind: "browser", mode: "page", site: host }`. One-way lockout (`session.isHis = true`) stays identical.

### 2. Server Handoff Route & Stream Telemetry (`browser-turn-routes.ts`, `owner-browser-turns.ts`, `browser-sessions.ts`, `browser-turn-stream.ts`)
- **`POST /browser-turn/handoff` (`browser-turn-routes.ts`):**
  - Auth: `requireOwnerRoute("phone", { macLink: true })` (phone over Mac link ONLY — agents, Mac app, paired apps, web/relay all `403`).
  - Body: `jsonBodyLimit(1024)` `{ ref, cardVersion }` (strict Zod).
  - Live `mayGoOn`: `!aborted && (expiresAt === undefined || clock().getTime() < expiresAt * 1000) && isPaired(clientId)`.
- **`handoffBrowserTurn` (`owner-browser-turns.ts`) & `exportOwnerBrowserHandoff` (`browser-sessions.ts`):**
  - `handoffBrowserTurn` verifies open card at `cardVersion`, `need.mode === "page"`, `need.inAppCheckout === true`, `need.checkoutUrl === undefined`, explicitly rejects `handedPurchaseOf` (`purchase` cards) and `signin`/CAPTCHA cards, checks `siteMatches(hold.site, need.site, false)`, calls `watchPublicHold(need.browser)`, and serializes via `withCardTurnQueue(ref, ...)`.
  - `exportOwnerBrowserHandoff(id, mayGoOn)` runs inside `browser-sessions.ts` using its private `withHoldCdpLock(hold, ...)`: checks `mayGoOn()` before AND after `Storage.getCookies`, verifies `session.isHis && session.ownerHold?.mode === "page"`, reads current page URL (`validateCheckoutUrl` — public `https:` only), and sanitizes cookies via `sanitizeCheckoutCookies` (max 150 cookies / 64 KiB).
  - **Keeps the computer browser held** (agent still locked out forever) so `"Open on computer instead"` works immediately without losing the basket; answering the card still calls `closeOwnerBrowser` and wipes it.
  - Response: `HEADERS` (`Cache-Control: no-store`), `{ url, host, cookies }`. Logs content-free `browser-turn.step` (`action: "handoff"`, `mode: "page"`, `outcome: "waiting"`, `serverMs`, `shotBytes: 0`) + `recordPageTurnOnce`. Never logs URL or cookies.
- **Stream telemetry (`browser-turn-stream.ts`):**
  - Only inside live `startBrowserTurnStream` (never inside `createEndedBrowserTurnStream`): emit content-free `browser-turn.step` on stream open (`action: "stream.open"`, `mode: "page"`, `outcome: "waiting"`, `serverMs: 0`, `shotBytes: 0`) and on stream close (`action: "stream.close"`, `mode: "page"`, `outcome`, `serverMs`, `shotBytes` total JPEG bytes sent, `frames` frame count).

### 3. iOS & Mac UI (`LifeWire`, `LifeTransport`, `Life/`)
- **`LifeWire`:** Add `inAppCheckout: Bool?` to `RequestForOwner.Need.browser` + `RequestForOwner.hasInAppCheckout: Bool` (`checkoutUrl == nil && inAppCheckout == true`).
- **`LifeTransport`:**
  - Add `BrowserTurn.Cookie` & `BrowserTurn.Handoff` models.
  - Add `handoffBrowserTurn(ref: String, cardVersion: String) async throws -> BrowserTurn.Handoff` to **`LifeVaultAPI`** (in `LifeVaultAPI.swift`), implemented in `MCPClient+ComputerScreen.swift` guarding `pairing.macLink != nil` (matching `fillBrowserTurnCard`) and posting to `POST /browser-turn/handoff`.
- **In-place Tier 2 ↔ Tier 3 container inside `.browserTurn` (zero modal-stack collisions!):**
  - Add `startsInApp: Bool = false` to `BrowserTurnPresentation`.
  - In `OpenCheckout.swift`:
    - Tier 1 (`url != nil`): unchanged (`SafariPage` on iPhone, `UIApplication.shared.open` on Mac, quiet `"Open on computer instead"` on card).
    - Tier 2 (`url == nil && requestForOwner.hasInAppCheckout && PhoneServices.opensCheckoutOverCard`): opens `.browserTurn(BrowserTurnPresentation(card: requestForOwner, site: site, startsInApp: true))` on iPhone (Mac keeps `startsInApp: false`), and shows quiet `"Open on computer instead"` under the button (opening with `startsInApp: false`).
    - Tier 3 (otherwise): opens `.browserTurn(BrowserTurnPresentation(card: requestForOwner, site: site, startsInApp: false))`.
  - In `OutsideThread.swift` `.browserTurn(let presentation)`: render a thin `CheckoutTurnHost` wrapper holding `@State private var useComputer: Bool` initialized to `!presentation.startsInApp`. When `!useComputer`, render `CheckoutWebViewPage(..., openOnComputer: { useComputer = true })`; flipping `useComputer = true` tears down `CheckoutWebViewPage` (and its non-persistent `WKWebView`) cleanly inside the exact same `.fullScreenCover` and displays `BrowserTurnPage` with zero modal-dismiss races!
- **`CheckoutWebViewPage.swift` (new, `life-ui-ux-design` + iPhone Duo rail chrome):**
  - Brand-new `WKWebViewConfiguration()` with `WKWebsiteDataStore.nonPersistent()`, **zero `WKUserScript`**, **zero `WKScriptMessageHandler`**, **zero `evaluateJavaScript`**.
  - Cookie seeding before `webView.load`: map each `BrowserTurn.Cookie` to `HTTPCookie` (preserving host-only vs domain: `.originURL` with `https://<host>` when no leading `.`, `.domain` when leading `.`; `.secure: "TRUE"` string when `secure`; `.sameSitePolicy` `.sameSiteLax`/`.sameSiteStrict`; omit `.expires` when `expires == nil || expires <= 0`), and `await` every `httpCookieStore.setCookie(cookie)` before calling `webView.load(URLRequest(url:))`.
  - `WKNavigationDelegate`: allow ONLY public `https:` main-frame navigations (rejecting `javascript:`, `file:`, `data:`, loopback, private IPs, credentials), update live `currentURL` / `currentHost` / `canGoBack`.
  - **3DS GET & POST popups (`WKUIDelegate.createWebViewWith`):**
    - If `navigationAction.request.httpMethod?.uppercased() == "GET"` and URL is public `https:`: load in-place (`webView.load(navigationAction.request); return nil`).
    - Otherwise (blank window `window.open("", "acs")` or POST form): create and return a **child `WKWebView`** initialized with the exact same `configuration` (same non-persistent store, zero scripts, same public-`https:` `WKNavigationDelegate`), presented over the parent WebView with a clear `"Close popup"` control, destroyed on `webViewDidClose(_:)` or dismiss.
  - Chrome matching `BrowserTurnPage` & Duo rail (`design-decisions.test.ts` clean):
    - `hasTrailingSideBar`: `RailBackItem` when `canGoBack`, `CloseItem` to close without answering.
    - Standard iPhone top bar: `InlineBackButton` (reserved room when `!canGoBack`), lock + live `currentHost`, quiet `"Open in Safari"` button (`UIApplication.shared.open(currentURL)` — real Safari for shop passkeys, no nested modal!), Close (never answers card).
    - Bottom bar: quiet `"Open on computer instead"` (flips `useComputer = true`!) + `"I paid"` pill (`presentation.done`, same `answerRequest` + `ComputerScreenOutcome` flow as `BrowserTurnPage`).
    - Privacy: `isCovered` curtain when `scenePhase != .active`; non-persistent store discarded on disappear. On handoff failure, automatically falls back via `openOnComputer()`.

### 4. Android UI (`apps/android/`)
- **Wire & Transport (`Need.kt`, `CardRules.kt`, `BrowserTurnAPI.kt`):**
  - Add `inAppCheckout: Boolean? = null` to `Need.Browser`, `RequestForOwner.hasInAppCheckout`, `BrowserTurnCookie` & `BrowserTurnHandoff`, and `LifeAPI.handoffBrowserTurn(ref, cardVersion)` in **`BrowserTurnAPI.kt`** using **`exchange(...)`** (Mac-link-only, matching `fillBrowserTurnCard`, never `phoneOnly(...)`).
- **`AndroidManifest.xml`:**
  - Add `<queries>` intent actions `org.chromium.intent.action.PAY`, `org.chromium.intent.action.IS_READY_TO_PAY`, and `org.chromium.intent.action.UPDATE_PAYMENT_DETAILS` (required for Android WebView Google Pay / Payment Request).
- **In-place Tier 2 ↔ Tier 3 inside `BrowserTurnPage` (zero 5-file callback churn!):**
  - Add `val startInApp: Boolean = false` to `BrowserTurnLaunch` + `val inAppCheckout: Boolean get() = card.hasInAppCheckout`.
  - In `OpenCheckout.kt`:
    - Tier 1 (`url != null`): unchanged Partial Custom Tab + `"Open on computer instead"`.
    - Tier 2 (`url == null && launch.inAppCheckout`): `"Open checkout"` calls `onOpenOnComputer(launch.copy(startInApp = true))`; quiet `"Open on computer instead"` calls `onOpenOnComputer(launch.copy(startInApp = false))`.
    - Tier 3 (otherwise): `"Open checkout"` calls `onOpenOnComputer(launch.copy(startInApp = false))`.
  - In `BrowserTurnPage.Content(app)` (`ComputerScreenPage.kt`): hold `var useComputer by remember(launch.card.ref, launch.startInApp) { mutableStateOf(!launch.startInApp) }`. When `!useComputer`, render `CheckoutWebViewScreen(..., onOpenOnComputer = { useComputer = true })`; flipping `useComputer = true` disposes `CheckoutWebViewScreen` (releasing `SiteSignInGate` + erasing profile + resuming `SealedProxy`) and renders `BrowserTurnScreen` in-place!
- **`CheckoutWebViewScreen.kt` (new, `life-ui-ux-design`):**
  - Acquires `app.store.siteSignInGate` (`SealedProxy` dead-proxy suspension + isolated `ProfileStore` profile + crash-recovery marker + `NonCancellable` erase & proxy resume on exit). If `!siteSignInGate.isSupported` or handoff fails, calls `onOpenOnComputer()` immediately.
  - Cookie seeding before `loadUrl(handoff.url)`: configure `profile.cookieManager.setAcceptCookie(true)` and `setAcceptThirdPartyCookies(webView, true)` (needed for payment/3DS iframes); format each cookie as a valid `Set-Cookie` header omitting `Domain=` for host-only cookies (no leading `.`) and emitting `; Domain=<domain>` only when `domain.startsWith(".")`, plus `Path`, `Expires` (RFC 1123 date when `expires > 0`), `Secure`, `HttpOnly`, `SameSite`, seeding into `https://<domain-without-leading-dot>/` with `suspendCancellableCoroutine` awaiting every `setCookie` callback + `flush()` before `loadUrl`.
  - **Zero JS injection**, **zero `addJavascriptInterface`**, **zero `evaluateJavascript`**, safe browsing/file/content access disabled, console silenced.
  - Enables Payment Request / Google Pay via `WebSettingsCompat.setPaymentRequestEnabled(settings, true)` guarded by `WebViewFeature.isFeatureSupported(WebViewFeature.PAYMENT_REQUEST)`.
  - `WebViewClient`: enforces `SiteSignInPolicy.isPublicHttps(url)` on **BOTH** `shouldOverrideUrlLoading` (main frame) AND `shouldInterceptRequest` (main frame + subresources, returning empty `403` `WebResourceResponse` on violation, matching `NetworkSignInSiteView.kt:207-218`), tracks live `currentUrl` / `currentHost` / `canGoBack`.
  - **3DS GET & POST popups (`WebChromeClient.onCreateWindow`):** `setSupportMultipleWindows(true)` + `javaScriptCanOpenWindowsAutomatically = true`; spawns a child `WebView` on the exact same isolated `ProfileStore` profile, zero JS, same public-`https:` `WebViewClient` & `setPaymentRequestEnabled(true)`, delivered via `WebViewTransport`, shown full-frame with a `"Close popup"` button and destroyed on `onCloseWindow` or dismiss.
  - Chrome matching `BrowserTurnScreen`: Back (`canGoBack`), lock + live verified host, `"Open in Chrome"` (`openInCustomTab(context, currentUrl)`), Close (never answers card), bottom `"Open on computer instead"` + `"I paid"` pill (`rememberComputerScreenCard` + `ComputerScreenFinishView`), plus `SecureWindow` + `OutOfRecents`.

### 5. Docs & Skill Updates (Same PR)
- `assets/default-skills/web-automation/SKILL.md`: document `life browser verify-checkout-url --from web_…` and `life browser hand web_… --in-app`.
- `docs/glossary/agents.md`, `docs/security/risks-and-reporting.md`, `docs/product/phone-thread-and-setup.md`, `.claude/rules/acts-and-sends.md`: document `POST /browser-turn/handoff` (`phone` over Mac link only, isolated guest cookies only, zero JS, agent lockout preserved).

## Verification Plan
- **Server unit & route tests (`bun test` via `tools/heavy.sh`):**
  - `needs.test.ts`: `inAppCheckout` allowed on `mode: "page"` alone, rejected on `mode: "captcha"` and alongside `checkoutUrl`.
  - `checkout-url.test.ts`: `sanitizeCheckoutCookies` (host-only vs domain preserved, `;`/`\r`/`\n`/control-char/non-public/IP/over-150/over-64KiB rejected), `verifyCookieCheckoutUrl` (`Storage.setCookies` omits `domain` for host-only, rebuilds cookie-only basket, fail-closed redirect guard blocks mid-chain private hop).
  - `browser-sessions.test.ts`: `verifyCheckout` reads open session briefly without killing it on verification timeout, Tier 1 → Tier 2 → computer resolution, `hand --in-app` & mutual exclusion, `exportOwnerBrowserHandoff` (refuses non-handed/CAPTCHA/private URL, keeps browser held and locked out, re-checks `mayGoOn` before & after read).
  - `owner-browser-turns.test.ts`: `POST /browser-turn/handoff` allows `phone` over Mac link, rejects Mac app / paired apps / agents / web (`403`), rejects stale `cardVersion`, rejects `signin` / `captcha` / `checkoutUrl` / `purchase` cards, emits content-free `browser-turn.step` (`handoff`).
  - `browser-turn-stream.test.ts`: verifies content-free `stream.open` and `stream.close` telemetry fields and confirms `createEndedBrowserTurnStream` emits neither.
  - Repo gates: `changed-lint.ts`, `thread-covers.test.ts`, `what-leaves.test.ts`, `design-decisions.test.ts`, `retiring.test.ts`.
- **Swift & Android tests + Hosted CI (Linux first, protecting Mac mini):**
  - Swift unit tests for `BrowserTurn.Handoff` / `Cookie` decoding + `HTTPCookie` host-only/domain/secure/sameSite mapping + `CheckoutWebView` URL policy.
  - Kotlin JVM tests for `CheckoutCookieHeader` formatting (host-only vs domain, `;`/`\r`/`\n` rejection, expires/secure/httpOnly/sameSite) + `Need.Browser.inAppCheckout` decoding.
  - Hosted `portable.yml` (`group=static`) and `android.yml` on exact PR head.
- **Honest real-device gap:** Live Apple Pay sheet (`WKWebView`), Android Google Pay (`WebView` + Google Wallet Console registration), and live bank 3DS checks still require testing on real phones once a build containing this PR is installed.

## Apple checkout host validation, 2027-01-02

The handoff, navigation and popup checks share `BrowserTurn.CheckoutPolicy.publicHTTPSURL`.
Foundation turns a valid Punycode label into percent escapes in `percentEncodedHost`.
Require a nonempty decoded `host`, then apply the existing public DNS rules to `encodedHost`.
In a Foundation probe, `encodedHost` preserved explicit escapes for a letter, a dot and a
Unicode label. The existing ban on `%` in a host therefore covers all three cases.
Keep the original URL, cookie policy and all existing refusal cases.

The shared validator now performs both checks. Regression tests cover string handoffs and
URL navigation with an international suffix, an international site name and escaped paths
and queries. They also cover malformed Punycode, explicit host escapes and local suffixes
on international names. These checks open no sites.
