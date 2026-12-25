# Booking Autonomy & Interactive Vault Sign-In [IMPLEMENTING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/airbnb-confirmation-autonomy
Thread: b4da337e-ba85-47f8-bc65-63dbdcff7dab
PRs: https://github.com/eric-edouard/life/pull/5567

## Objective

Fix two coupled gaps exposed by the Berlin Airbnb card (`dec_f90145ec2880`):
1. **Booking autonomy (prompt + browser skill unhobbling):** Workers stopped offering to book/act ("Want me to book it for you?") whenever a site wasn't already signed in or payment wasn't pre-verified, and instead punted straight to a passive manual payment card ("I've paid" + phone checkout link).
2. **Interactive Vault sign-in on approval (owner's ruling of 25 Dec 2026):** Life's Vault sign-in browser (`site-sign-in.ts` / `signed-in-page.ts`) is strictly read-only (`GET` + file download), so even when the owner signs in via iPhone AutoFill / 1Password / Face ID, a worker still cannot click, fill non-secret fields, or submit a booking on the signed-in site.

## Observable Success

1. **Prompt & skill:**
   - When an agent proposes a booking or purchase the owner has not yet confirmed, it asks the decision first (e.g. `"Book it for me"` marked `outgoing: true`, plus `"Find another"` / `"Drop it"`), without requiring pre-verified login or saved card first.
   - `ask/payment` (`prompts/ask-pages.v11.md`) covers both modes cleanly:
     - **Agent books/pays on owner's yes (`outgoing: true`):** puts price/terms in `context` or `visual` — **never** `needs: [{ kind: "amount" }]` or `doneSeenBy: "payment"` (because `payWithNeedOf` and `isPayment` treat `amount`/`account` needs as manual owner-payment cards).
     - **Owner pays manually:** uses `account`/`link` + `amount` + `doneSeenBy: "payment"` + `"I've paid"` (`looks: true`).
   - `assets/default-skills/web-automation/SKILL.md` drops the blanket "punt checkout to a phone link" nudge, tells workers to offer to book/act on approval and use Vault interactive sign-in (`interactive: true` + `act_on_signed_in_site`) or logged-in Chrome/Safari (for Google/Apple SSO or passkeys), falling back to a manual payment link only when the owner genuinely must pay themselves.
   - Prompt version files, `prompts/versions.json`, `scripts/gen/prompts-doc.ts` / `docs/prompts.md`, and prompt evals/tests pass.
2. **Interactive Vault sign-in (`act_on_signed_in_site`):**
   - `SignIn` need in `apps/server/src/memory/asks/needs.ts` accepts optional `interactive?: boolean` (default `false`, read-only). `needLineOf` renders `"Sign in to act on <host>"` when `interactive: true` (vs `"Sign in to <host>"` when read-only).
   - **Phone consent UI (iOS + Android, following `life-ui-ux-design`):**
     - Decode optional `interactive: Bool?` in `apps/ios/LifeWire/Sources/LifeWire/Models/Need.swift` and `apps/android/.../answers/Need.kt`.
     - Display explicit interactive consent copy on `SignInForm.swift` and `SignInPart.kt` when `interactive == true` (e.g. stating that signing in lets the agent act on `<site>` for this task, not just read).
   - `apps/server/src/host/site-sign-in/signed-in-page.ts`:
     - `readShown(p, { includeElements })` / `openOnSite(p, url, { includeElements })`: when `includeElements` is `false` (all read-only cards), `READ_SHOWN` does **not** mutate the DOM (`data-life-ref`) and omits `elements`. When `includeElements` is `true` (`interactive === true` cards), `READ_SHOWN` stamps visible non-password interactive controls with `data-life-ref="e1"`, `"e2"`, … and returns `elements: { ref, tag, role?, label, type?, disabled?, checked? }[]` — **never** reading `.value` of any input/textarea/select, and **never** stamping or exposing `type="password"` inputs.
     - `actOnSite(p, act)` supports 4 bounded actions on the card's exact HTTPS origin:
       - `click`: `{ kind: "click", ref }` — verifies element is on `p.origin`, visible, enabled, non-password; clicks it.
       - `type`: `{ kind: "type", ref, text }` — focuses element via CDP, then runs a `focusCheck` right before `Input.insertText` verifying `location.origin === p.origin` and `document.activeElement` is the exact `[data-life-ref="<ref>"]` element, visible, enabled, `<input>` or `<textarea>`, non-password, non-hidden, and clears its value before typing (defending against focus-hijack handlers shifting focus onto a password field).
       - `select`: `{ kind: "select", ref, value }` — verifies element is a visible enabled `<select>` on `p.origin` and has a matching option before setting value and dispatching `input`/`change`.
       - `press`: `{ kind: "press", key }` (`"Enter" | "Escape" | "Tab"`) — verifies `location.origin === p.origin` and dispatches key event.
     - Every action verifies `isOnOrigin(url, p.origin)` before and after, closes the browser on `OffSite`, keeps the browser alive on `chrome-error:` refusal, waits for settle (`readShown(p, { includeElements: true })`), and returns the fresh `ShownPage` (zero field values, cookies, or secrets).
   - `apps/server/src/host/site-sign-in/signed-in-site-call.ts` & `apps/server/src/host/http/status-reads.ts`:
     - `SiteUse` uses a `.strict()` discriminated union for `act` with bounded lengths (`ref`: `/^e[1-9]\d{0,3}$/`, `text` max 2000 chars, `value` max 500 chars) and `.refine()` allowing at most one of `open`, `save`, `act`.
   - `apps/server/src/host/site-sign-in/sign-in-by-his-word.ts` (single gateway handler `readSignedInSite` handling `act` as well to avoid duplicating the 5 shared guards):
     - Reads `signInNeedOf(card.needs)?.interactive === true` from the **server-stored card** (never trusting caller input).
     - Refuses `act` if `interactive !== true`.
     - Passes `includeElements: isInteractive` to `readShown` / `openOnSite` so `read_signed_in_site` returns `elements` on `interactive: true` cards and omits them on read-only cards.
     - Preserves all existing guards: held session, single-flight `using` lock, `cardProblemOf` (card exists, not deleted, still answered with `signsIn`), `onePasswordGeneration` match, `onHeldPage`, 30-min TTL, Undo closes browser.
   - `apps/server/src/agent-service/registered-agent-tools/signed-in-site-read.ts` & `outside-work-tools.ts`:
     - Keeps `read_signed_in_site` strictly `access: "read"`.
     - Adds `act_on_signed_in_site` (`access: "write"`, `allowedAgentRoles: ["worker"]`, gated by `canSignInNow()`), checking full-power turn, open assignment, asking worker, and server-stored `interactive === true` fail-fast before calling `POST /sign-in/use`. Tool help notes that same-origin `target="_blank"` links are not followed into a new tab (use `read_signed_in_site` with `open` on the link's `href` instead).
3. **Security docs, rules & tests:**
   - Update `SECURITY.md`, `.claude/rules/acts-and-sends.md`, `.claude/rules/agent-service.md` (recording the owner's ruling of 25 Dec 2026), and `docs/glossary.md`.
   - Update `apps/server/src/agent-service/registered-agent-tools/agent-tool-server-roles.test.ts` (worker tool list and description budget) and `scripts/gates/behaviour-renames.json` / `approved-drift.json` as needed.

## Affected Callers & Files

- **Prompts & skill:**
  - `prompts/ask-pages.v10.md` → `prompts/ask-pages.v11.md`
  - `prompts/ask-sign-in-page.v2.md` → `prompts/ask-sign-in-page.v3.md`
  - `prompts/agent-service-brief.v24.md` → `prompts/agent-service-brief.v25.md`
  - `apps/server/src/memory/owner-requests/owner-request-pages.ts`, `apps/server/src/agent-service/assignments/agent-packet.ts`, `apps/server/src/memory/asks/needs.ts`
  - `prompts/versions.json`, `prompts/rechecks/*`, `scripts/gen/prompts-doc.ts`, `docs/prompts.md`, `scripts/gates/prompt-source-contracts.test.ts`, `scripts/gates/behaviour-renames.json`, `scripts/gates/approved-drift.json`
  - `assets/default-skills/web-automation/SKILL.md`
- **Interactive Vault (server):**
  - `apps/server/src/memory/asks/needs.ts`
  - `apps/server/src/host/site-sign-in/signed-in-page.ts`
  - `apps/server/src/host/site-sign-in/signed-in-site-call.ts`
  - `apps/server/src/host/site-sign-in/sign-in-by-his-word.ts`
  - `apps/server/src/host/http/status-reads.ts`
  - `apps/server/src/agent-service/registered-agent-tools/signed-in-site-read.ts` & `outside-work-tools.ts`
- **Phone consent UI (iOS + Android):**
  - `apps/ios/LifeWire/Sources/LifeWire/Models/Need.swift` & `apps/ios/Life/Items/SignInForm.swift`
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/answers/Need.kt` & `SignInPart.kt`
- **Docs & rules:**
  - `SECURITY.md`, `.claude/rules/acts-and-sends.md`, `.claude/rules/agent-service.md`, `docs/glossary.md`
- **Tests:**
  - `apps/server/src/agent-service/registered-agent-tools/signed-in-site.test.ts`
  - `apps/server/src/agent-service/registered-agent-tools/agent-tool-server-roles.test.ts`
  - `apps/server/src/host/http/status-reads.test.ts`
  - `apps/server/src/host/site-sign-in/site-sign-in.test.ts`
  - `apps/server/src/models/prompt-parts.test.ts`
  - `scripts/evals/prompt-versions.test.ts`, `scripts/gen/prompts-doc.test.ts`, `scripts/gates/data-migration-gate.test.ts`

## Input Classes Reaching the Interactive Guard (Tested)

- **Allowed:** full-power turn, asking worker's open assignment, card answered with `signsIn` + `interactive: true`, `click` / `type` / `select` / `press` on visible enabled non-password element on exact HTTPS origin; `read_signed_in_site` returning `elements` on `interactive: true` cards.
- **Refused:**
  - Read-only `signin` card (`interactive` omitted or `false`) calling `act` (refused at both agent tool server and gateway); `read_signed_in_site` omitting `elements` and not mutating DOM on read-only cards.
  - Read-only turn; wrong assignment/agent; closed/undone/deleted card; 1Password disconnect generation mismatch on `act`.
  - Off-origin navigation (`OffSite` closes browser); cross-origin `chrome-error:` refusal after `click`/`press` (refuses action, keeps browser alive).
  - `type` into `type="password"` input; `focus` handler hijacking focus onto a `type="password"` input between `DOM.focus` and `Input.insertText`; `type` on hidden/disabled/non-text elements.
  - `select` with invalid option or non-`<select>`; invalid/stale `ref`.
  - Malformed `POST /sign-in/use` body (combining `act` with `open` or `save`, unknown keys, oversized `text`/`value`, invalid `ref`); missing/wrong loopback local key.

## Consequential Decisions & Guardrails

1. Separate `act_on_signed_in_site` tool (`access: "write"`) + single gateway handler (`readSignedInSite`).
2. Explicit opt-in `interactive: true` on `signin` need (default `false`), surfaced on both iPhone and Android sign-in cards.
3. Single-origin isolation stays enforced in Vault; cross-origin Google/Apple SSO or passkey sites use the owner's real Chrome/Safari (`web-automation/SKILL.md`).
4. Skip iOS `Need.swift` amount copy-button change (owner explicitly skipped it).

## Milestones

- [x] Plan review · D01
- [x] Interactive Vault session, tool & phone consent UI · D02
- [x] Prompt & `web-automation` skill unhobbling + docs/rules/evals · D03
- [ ] Focused tests, gates & independent PR review · D04
