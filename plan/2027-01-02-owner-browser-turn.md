# Unified Owner Browser Turn (CAPTCHA, Checkout, and Locked-Computer Pages) [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/unify-owner-computer-handoffs
Work-Outcome: One shared browser-turn system handles every moment the owner acts on a page in Life's browser (sign-in CAPTCHA, public CAPTCHA, checkout, and bank checks) across server, iPhone, Mac app, and Android, with duplicated lifecycles removed and checkout/bank checks working while the computer is locked.

## Goal

1. **One shared system, zero duplicated lifecycles:** unify sign-in CAPTCHA (`sign-in-by-his-word.ts`), public page CAPTCHA (`page-captcha.ts` + `browser-sessions.ts`), and handed-over shopping/checkout pages (`browser-sessions.ts` `handToOwner` + `computer-screen.ts` `fillCard`) onto one server lifecycle, one CDP view/input engine, one route family, and one shared client controller across iPhone, Mac app, and Android. Delete duplicated paths rather than wrapping them.
2. **Full user control, best UX:** clear about what is asked and what is happening, no layout shifts, works consistently on iPhone, Mac app, and Android.
3. **Locked-computer checkout & bank checks:** determine whether checkout, card fill, and 3-D Secure bank checks work safely from the phone while the computer is locked; build it if sound, and ask the owner on a Life card about any real trade-off, prompt update, or new UI structure.

## Facts verified before planning

1. **Code audit on `origin/main` (`dd07406eed`):**
   - Three separate lifecycles watch and hold browsers for the owner today:
     - `apps/server/src/host/site-sign-in/sign-in-by-his-word.ts` (`sessions`, `running`, `watchCard` 5 s poll, `solveCaptchaByHisWord`) + `site-sign-in.ts`.
     - `apps/server/src/host/site-sign-in/page-captcha.ts` (`watchHold` 5 s poll, `settle`, `closeLeftCaptchaCards`, `solvePageCaptcha`) + `platform/browser-sessions.ts` (`holdForCaptcha`, `lookAtHeldCaptcha`, `releaseCaptcha`, `captchaTimerOf`).
     - `apps/server/src/host/platform/browser-sessions.ts` (`--shop` minimized window, `handToOwner`, `watchHis` 5 s poll, global `isBrowserHis()`, `fillCard`) + `connector/computer-screen.ts` (`POST /computer-screen/card`).
   - `POST /sign-in/captcha` in `http/sign-in-routes.ts` dispatches by trying `solvePageCaptcha` then falling through to `solveCaptchaByHisWord`.
   - `platform/computer-handoffs.ts` and `owner-requests/answer-result-view.ts` (`show-on-computer`) do **not** overlap: they place access/setup steps in the Mac menu bar / Windows tray (opposite direction, never forwarding computer pages to the phone). Keep separate.
   - `memory/requests-for-owner.jsonl` on the owner's Mac and `fixtures/migrations/` have **0** stored `kind: "captcha"` cards.
2. **Real headless Chrome for Testing spike (local synthetic multi-origin pages, `--headless=new`):**
   - Full mobile viewport (`400x760 @2x`) JPEG screenshot: ~50 ms, ~9–12 KB.
   - Drag (mouse slider CAPTCHA): works via `Input.dispatchMouseEvent` (`mousePressed` → `mouseMoved` → `mouseReleased`).
   - Scroll: works via `Input.dispatchMouseEvent` (`mouseWheel`).
   - `card-field.ts` (`typeCard` + `typeTapped`) into a cross-origin payment iframe (`127.0.0.1` → `localhost`): filled `["number","expiry","code"]` with zero desktop window.
   - Cross-origin iframe tap + `Input.insertText` (3DS OTP field): typed `"987654"` cleanly.
   - 3DS popup (`window.open` → confirm button → `postMessage` → `window.close`): tracked via `context.activePage()`, confirmed, returned to opener cleanly.
   - Native `<select>` dropdowns do **not** visually paint OS popup menus in headless screenshots (focus + keyboard changes value, so `scope: "page"` surfaces focused `<select>` options for a native client picker).
   - Fingerprint: `HeadlessChrome/159...` UA and `navigator.webdriver = true` (Life never hides automation).

## Consequential Decisions

### 1. Boundary: Browser Turn vs Computer Screen vs Desktop Handoffs

- **Browser Turn (`BrowserTurn`):** owns every step where the owner acts on a page inside Life's own headless browser — sign-in CAPTCHAs, public CAPTCHAs (tap or slider drag), checkout/payment, 3DS bank checks, and any handed-over browser page. Works **locked or unlocked**, on **Mac and Windows**, on **iPhone, Mac app, and Android**, with zero Screen Recording/Accessibility permissions and zero exposure to "Remember the screen" OCR.
- **Computer Screen (`showsComputer` / `ComputerScreenPage`):** stays strictly for full-desktop access (Settings → Computer, native desktop apps, personal browser when unlocked). In PR 2 (once Browser Turn owns `mode: "page"` checkout on all clients), delete `POST /computer-screen/card`, `canFillCard`/`fillCard`/`isBrowserHis` from `computer-screen.ts`, `--shop`/`isShopping`/`hasWindow`/`handsBrowserToOwner`/`sendClickEvent` from `browser-sessions.ts`/`browser-broker.ts`/`browser-command.ts`/`host-platform-*.ts`, and `ComputerScreenFillCard` from iOS/Android `ComputerScreenPage`. (Keep `computerFocus` on `showsComputer` for unlocked desktop apps.)
- **Desktop Handoffs (`computer-handoffs.ts`):** untouched (Mac menu bar / Windows tray steps).

### 2. One Server Engine, Two Strict Scopes (enforced in code)

- **`apps/server/src/host/platform/browser-view.ts`** (replaces `captcha.ts` in `host/platform/`): one CDP viewport and input primitive with two strict scopes:
  - **`scope: "captcha"`** (used by both `signin` CAPTCHA and public CAPTCHA — **ships in PR 1**):
    - Clips strictly to the CAPTCHA provider frame (`DOM.getFrameOwner`), fixed `400x760` viewport (ignores any caller `viewport` override so resizing never resets a CAPTCHA widget).
    - Allows **only** `press` (`x`, `y`) and `drag` (`fromX`, `fromY`, `toX`, `toY`): every coordinate must be finite and inside `captcha.box` on the matching `generation`, AND `DOM.getNodeForLocation` must resolve to the CAPTCHA frame (for `drag`, BOTH start and end points are hit-tested before starting, and `mouseReleased` is guaranteed in `finally` if a mid-drag CDP call throws).
    - **No `text` or `key` on `scope: "captcha"`** (`ponytail` ultra + security invariant: prevents any focused-element spoofing or accidental Enter/Tab escaping into a filled sign-in password form; `isCaptchaFocused` stays strictly an agent-deny check in `browser-sessions.ts`). Public typed challenges use `scope: "page"` hand-over instead.
    - Refuses `scroll`, `select`, `back`, `closeTab`, `dialog`, and `fillCard`.
    - Returns `{ outcome: "done" }` once `findSteadyCaptcha` sees no unsolved CAPTCHA.
  - **`scope: "page"`** (used by one-way handed-over checkout / bank checks — **ships in PR 2**):
    - Dynamic active-page resolution on each call (`context.activePage() ?? pages()[0]`): attaches/detaches CDP cleanly on tab switches, applies `Emulation.setDeviceMetricsOverride` only when dimensions change (and to newly opened popups so 3DS popups fit a phone), and falls back to the opener when a popup closes (only 0 pages or dead Chrome counts as browser gone).
    - **Headless JS dialogs:** on handover, stops recording dialogs for the agent (`browser-broker.ts` switches to owner-dialog mode instead of calling `leaveDialogs()`), keeps intercepting `Page.javascriptDialogOpening`, surfaces any pending dialog (`{ type, message, defaultPrompt? }`) in `view.dialog`, and handles `action: { kind: "dialog", accept, promptText? }` via `Page.handleJavaScriptDialog` so an `alert()`/`confirm()`/`prompt()` never hangs or kills a headless checkout browser.
    - Allows `press`, `drag` (`mouseReleased` in `finally`), `scroll` (`mouseWheel`), `text` (bounded length, no NUL/control chars except newline), `key` (strict allowlist: `Backspace`, `Enter`, `Tab`, `Escape`, `ArrowUp/Down/Left/Right`, `Delete`, `Home`, `End`, `Space`), `select` (`index` on focused `<select>` across top document, OOPIF targets, and shadow roots using isolated worlds like `card-field.ts`, rejecting `disabled` options and dispatching `input` + `change`), `back`, `closeTab` (only when >1 tab is open), `dialog`, and `fillCard` (via `card-field.ts`).
    - Returns verified live `{ url, host, isSecure, canGoBack, isPopup, dialog?, select?, focusedField?, canFillCard }` alongside the JPEG picture (pictures stay in memory only; never logged, stored, or sent to a model). `focusedField` (`{ rect, inputType }`) lets tapping a text field raise the matching phone keyboard without a `Type` button; `select` includes `{ label, rect, options }` for a native picker sheet/popover; card answers are refused while `isPopup` is true; `browser-broker.ts` also listens to `Page.javascriptDialogClosed` so navigation/close clears `view.dialog`.
    - `canFillCard` is derived cheaply from `scope === "page"` + caller being `phone` over Mac link (never running `card-field.ts` `IntersectionObserver` on 1 s polls).

- **`apps/server/src/host/site-sign-in/owner-browser-turns.ts`** (replaces `page-captcha.ts`, `sign-in-by-his-word.ts`'s `watchCard` + `solveCaptchaByHisWord`, and `browser-sessions.ts`'s duplicated hold/watch logic):
  - **One registry & one shared per-card mutex (`withCardTurnLock`):**
    - Shared between `sign-in-by-his-word.ts` (`POST /sign-in`, `POST /sign-in/code`, `disconnectOnePasswordByHisWord`, `closeSignInSession`) and `owner-browser-turns.ts` (`POST /browser-turn`, `POST /browser-turn/card`), eliminating all cross-route races on the same `ref`.
    - Mutating actions (`press`, `drag`, `text`, `key`, `select`, `dialog`, `back`, `closeTab`) and `POST /browser-turn/card` serialize cleanly through the card's queue (so `Fill card` waits briefly for an in-flight 50 ms screenshot poll instead of failing with `busy`, and no concurrent tap can steal focus mid-card-fill). Read-only polls return `{ outcome: "busy" }` only if a mutating step is already running.
  - **One card guard (`verifyTurnCard`):** verifies `readOpenRequestForOwner(ref)`, exact `cardVersion`, `turn.checkReady()` (1Password `connectionGeneration` for sign-in), and `need.site === turn.initialSite` (immutable initial handed-over host, so checkout redirects to Stripe/Adyen/3DS never trigger false mismatches while `view.url`/`view.host` always report Chrome's live tab).
  - **One 5 s watcher loop (`watchTurn`) + immediate cleanup on card answer/close:**
    - `scope: "captcha"` (sign-in): `onCardClosed` closes the sign-in session (`signOut: true`); `onSolved` resumes `attempt.resume()` / `settleOutcome()`.
    - `scope: "captcha"` (public page): `onSolved` records `recordDoneSeenIfOpen(ref, { state: "seen" })` and returns browser to agent; `onCardClosed` releases hold back to agent; `onBrowserGone` withdraws open card with reason (never marks solved).
    - `scope: "page"` (one-way hand-over, PR 2): agent permanently locked out of every command except `close`; `onCardClosed` immediately closes browser and deletes throwaway profile (never returned to agent); **`onBrowserGone` does NOT withdraw the open card** — the card stays open (viewer shows clean ended state) so the owner can still tap `"I paid"` / `"Didn't pay"` after a bank-app switch, merchant `window.close()`, or 30-min timeout.
  - **One startup sweep (`closeLeftBrowserTurns` in `gateway.ts`):** withdraws orphaned `mode: "captcha"` cards whose browsers died on restart (never withdraws `mode: "page"` cards, which may already have been paid!).
  - **Audit log parity (PR 2):** logs one metadata-only `owner-changes.jsonl` line when a `scope: "page"` turn starts/ends (never URLs, screenshots, or card values).

### 3. One Route Family & Input Validation

- **`apps/server/src/host/http/browser-turn-routes.ts`** (mounted in `server.ts`, admitted in `PUBLIC_PORT_ROUTES["his-app"]`):
  - **`POST /browser-turn`** (`isOwnersApp`: iPhone, Mac app, Android; **8 KiB body limit**):
    - Strict Zod schema: `{ ref, cardVersion, action?, viewport? }`. All numbers checked finite (`Number.isFinite`); `viewport` clamped to `[320..600] x [480..1200]` integers (ignored on `scope: "captcha"`); `text` max 500 chars; `key` strict allowlist.
    - Replaces `POST /sign-in/captcha` in **PR 1**.
  - **`POST /browser-turn/card`** (`requireOwnerRoute("phone", { macLink: true })`, phone over Mac link ONLY; **1 KiB `CARD_BYTES` body limit** — **ships in PR 2**):
    - Strict Zod schema: `{ ref, cardVersion, parts: CardPart[1..4], isTapped? }`.
    - Allowed ONLY on an open card's `scope: "page"` one-way turn, targeting **that turn's browser alone**.
    - Scrubs every `parts[].value` from any error response (`scrubOpText`).
    - `mayGoOn` checks all four before every CDP step: within `CARD_MS` (5.5 s), `!req.signal.aborted`, `isPairedClient(clientId)` + token not expired, and the turn on `(ref, cardVersion)` is still open and active.
    - Replaces `POST /computer-screen/card` in **PR 2**.

### 4. Phased Delivery (Clean PR 1 → Owner Decision → Atomic PR 2)

To avoid shipping dead routes, unrendered card needs, or unapproved prompt bumps before Eric answers:

- **PR 1 (Unified Server Engine + Unified CAPTCHA across Server, iPhone, Mac app & Android):**
  - Keeps existing `kind: "captcha"` need and `prompts/ask-captcha-page.v1.md` untouched (zero unapproved prompt bump, zero dead `mode: "page"` surface).
  - Builds `browser-view.ts` (replacing `captcha.ts`) with `scope: "captcha"` (`press` + hit-tested `drag` with guaranteed `mouseReleased`).
  - Builds `owner-browser-turns.ts` (replacing `page-captcha.ts`, `sign-in-by-his-word.ts`'s `watchCard`/`solveCaptchaByHisWord`, and duplicated CAPTCHA hold state in `browser-sessions.ts`) with shared per-card locking.
  - Builds `browser-turn-routes.ts` (`POST /browser-turn`) and **deletes** `POST /sign-in/captcha`.
  - Refactors iPhone/Mac (`LifeTransport/BrowserTurn.swift`, `Life/Items/BrowserTurnStep.swift`) and Android (`browserturn/BrowserTurn.kt`, `BrowserTurnStep.kt`) onto one shared `BrowserTurn` controller + surface (decoupled from `SiteSignIn.Flow`), supporting tap + drag with zero layout shifts while preserving Eric's picked inline CAPTCHA layout (31 Dec Layout A).
  - Updates `route-admission.test.ts`, `mac-app-powers.test.ts`, `sign-in-form.test.ts`, `shown-kinds.ts` + `docs/design/shown-kinds.json`, `E2ELife.swift`, `SI1SignInFormTests.swift`, `SignInPictures.kt`, `SiteSignInsTest.kt`, `SECURITY.md`, `glossary.md`, `.claude/rules/acts-and-sends.md`.

- **Owner Decision (Life Card, parallel with PR 1):**
  - One consolidated Life card with Opus 5.6's tappable visual (verified with `life visual`, `push: "now"`, `life-wake`) asking Eric to confirm:
    1. Locked-computer headless browser for checkout & bank checks (naming `HeadlessChrome` antifraud trade-off, recommending Yes) + replacing `kind: "captcha"` / `ask-captcha-page.v1.md` with unified `kind: "browser"` / `ask-browser-page.v1.md` (preserving both existing CAPTCHA regression cases).
    2. Preferred UI structure (Opus 5.6 Variant A vs Variant B) for `mode: "page"`.

- **PR 2 (Locked-Computer Checkout & Bank Checks + Deletion of Duplicated Shopping Hand-Over — after Eric's pick):**
  - Adds `scope: "page"` to `browser-view.ts` (active tab + popup tracking, headless JS dialogs, cross-origin/shadow `<select>` inspection & mutation, scroll/text/key/back/closeTab) and `POST /browser-turn/card` to `browser-turn-routes.ts`.
  - Replaces `kind: "captcha"` with `kind: "browser"` (`mode: "captcha" | "page"`) in `needs.ts` (after verifying no pilot host holds historical `kind: "captcha"` rows in `requests-for-owner.jsonl`; if any exist, keep `captcha` parseable via one-line normalization or convert cleanly per `memory.md`), `owner-request-problems.ts`, `submit-owner-request.ts`, `submitted-request-events.ts`, `answer-undo.ts`, `fixtures/wire/life/ask_needs.json`, `fixtures/wire/life/server_enums.json`, `scripts/gen/shown-kinds.ts`, `docs/design/shown-kinds.json`.
  - Replaces `prompts/ask-captcha-page.v1.md` with `prompts/ask-browser-page.v1.md`, updates `scripts/gen/prompt-catalog.ts`, `scripts/evals/prompt-versions.test.ts`, `apps/server/src/test-data/model-stage-fixtures.json` (preserving both existing CAPTCHA regression cases + adding `mode: "page"` case), runs live prompt recheck to generate `prompts/rechecks/ask-browser-page.json`, updates `prompts/versions.json`, regenerates `docs/prompts.md`, and updates `assets/default-skills/web-automation/SKILL.md` (unhobbled: states guarantees and lets the agent choose `link` or `showsComputer` if a merchant refuses headless).
  - Switches `life browser hand` to headless `BrowserTurn` (`mode: "page"`, works on Mac AND Windows, locked or unlocked).
  - Implements Opus 5.6's picked `mode: "page"` UI on iPhone, Mac app, and Android (with `FLAG_SECURE` + `OutOfRecents`, host trust bar, Fill card on phone, native `<select>` picker, JS dialog sheet, Back/popup, keyboard, and 1-tap card answer; verifying `takesNoWords`/`takesLater`/`recommended` distinguishes `mode: "captcha"` vs `mode: "page"` on both iOS and Android).
  - **Deletes** `--shop`/`isShopping`/`hasWindow`/`handsBrowserToOwner`/`sendClickEvent` (`browser-sessions.ts`, `browser-broker.ts`, `browser-command.ts`, `host-platform-*.ts`), `POST /computer-screen/card`, `canFillCard`/`fillCard`/`isBrowserHis` (`computer-screen.ts`, `computer-screen-routes.ts`), `ComputerScreenFillCard` / `ComputerScreenCardFill` (iOS & Android), and updates `FillCardPictures.kt` / `SI2.json` / `fixtures/e2e/opening/*`.

## Security Invariants & Input Classes (each tested)

- **PR 1 (`scope: "captcha"` + unified `POST /browser-turn`):**
  - Allowed: owner `phone` or `macApp` on an open sign-in or public CAPTCHA card at exact `cardVersion`, `press` or `drag` inside CAPTCHA box where Chrome hit-tests the CAPTCHA frame.
  - Refused: unauthenticated / agent / satellite / third-party token; stale `cardVersion`; wrong `site`; closed card; `NaN`/`Infinity` coordinates; body > 8 KiB; `press` or `drag` (start OR end) outside box or hitting site chrome; stale `generation`; `scroll`/`text`/`key`/`select`/`dialog`/`back`/`closeTab` on `scope: "captcha"`; agent commands during hold; 1Password disconnect mid-CAPTCHA; concurrent `POST /sign-in` / `POST /sign-in/code` / `POST /browser-turn` racing on same `ref`; browser crash withdraws card (never marks solved).
- **PR 2 (`scope: "page"` + `POST /browser-turn/card`):**
  - Allowed: owner `phone` or `macApp` on open `mode: "page"` card at exact `cardVersion` (even after cross-origin redirect to Stripe/3DS, with `initialSite` checked and live `view.url`/`view.host` reported); owner `phone` over Mac link ONLY calling `POST /browser-turn/card` on that exact open `mode: "page"` card; popup switching and return to opener; headless JS dialog accept/dismiss; cross-origin `<select>` selection.
  - Refused: Mac app or web-address tunnel (non-Mac-link) on `/browser-turn/card`; body > 1 KiB on `/browser-turn/card`; `/browser-turn/card` on `scope: "captcha"`, `signin`, closed card, or stale `cardVersion`; `mayGoOn` abort on disconnect, token expiry, unpair, card close, or timeout; card values leaked in any error/response/log; disabled `<select>` option; `closeTab` with only 1 tab; any agent command except `close` after `hand` (forever, even after card closes); `onBrowserGone` must NOT withdraw an open `mode: "page"` card; card close/answer immediately destroys browser & profile.

## Checks That Would Expose a Wrong Result

1. **PR 1:**
   - Unit & route tests: `owner-browser-turns.test.ts` (replacing `page-captcha.test.ts`), `browser-turn-routes.test.ts`, `route-admission.test.ts`, `mac-app-powers.test.ts`, `sign-in-form.test.ts`, `site-sign-in.test.ts`, `browser-sessions.test.ts`, `ask-coverage.test.ts`.
   - Real headless Chrome E2E: sign-in CAPTCHA at all 4 points + slider drag CAPTCHA + refused site click + public page CAPTCHA tap & drag → card done → browser returned.
   - Apple (`LifeConnectorTests` + `LifeWireTests`) & Android unit tests for unified `BrowserTurn` controller + drag/press/stale-generation handling; hosted CI `group=static` green on exact PR head.
2. **PR 2:**
   - Unit & route tests for all `scope: "page"` & `/browser-turn/card` input classes above + `data-migration-gate.test.ts` + `ask-kinds-wire.test.ts` + `prompt-versions.test.ts` (with live recheck receipt for `ask-browser-page`).
   - Real headless Chrome E2E: one-way `hand`, agent permanently locked out, cross-origin Stripe-style iframe Fill card via `/browser-turn/card`, cross-origin `<select>`, headless `confirm()` dialog, 3DS OTP iframe typing, 3DS popup confirm + return, `onBrowserGone` keeps card open, card answer destroys browser + profile immediately.
   - Apple & Android unit tests + visual check on iPhone, Mac app, and Android + hosted CI `group=static` green.

## Review record

- **Round 1 (2027-01-02, independent read-only review):** `Plan: reshape` — 8 blockers identified (fail-open `isCaptchaFocused` for `text`/`key` on `scope: "captcha"`, headless `leaveDialogs()` hang, `onBrowserGone` withdrawing `mode: "page"` payment cards, `/browser-turn` vs `/browser-turn/card` concurrency/`mayGoOn`/scrubbing/`canFillCard`, shared sign-in lock, popup/OOPIF `<select>`/`initialSite` guard/input bounds, PR 1/PR 2 clean boundary without unrendered `mode: "page"` or unapproved prompt bumps, and missing repo gates/fixtures/evals). All 8 blockers resolved above.

- **Round 2 (2027-01-02, independent read-only recheck):** `Plan: passes` (all 8 Round 1 blockers verified resolved; two implementation notes folded in: keep `watchCardWhile` active for `codeNeeded` sessions and listen for `Page.javascriptDialogClosed` in PR 2's owner-dialog mode).
- **Opus 5.6 UI/UX Design (2027-01-02):** Interactive comparison visual verified with `life visual` across widths 250–390 in dark normal text and light largest text (0 clipping/collisions); Variant A (full screen) recommended. Three server contract fields (`focusedField`, `select.label`/`rect`, and `isPopup` answer guard) folded into PR 2 above.

## Milestones

- [x] Plan review · M1
- [x] Opus 5.6 full-page UI design & Eric Life card (`dec_a4dc8cd0cb3a`) · M2
- [x] PR 1: Unified server browser-turn engine + CAPTCHA unification across server, iPhone, Mac app & Android · M3
- [ ] PR 1: Verification, independent PR review & landing · M4
- [ ] PR 2: Eric-picked locked-computer full-page checkout/bank-check UI on iPhone, Mac app & Android + delete duplicated shopping/Fill-card paths · M5
- [ ] PR 2: Visual check, verification, independent PR review & landing · M6
