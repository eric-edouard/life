# Phase 2: Generative Rich UI for Requests to You (`Ask.visual`) [DONE: #4516]

Created: 2026-12-21
Updated: 2026-12-22
Branch: t3/generative-ui-main (off `41a1c2ecf1`)
Thread: 6330e6aa-930d-4456-83ad-d99e8fb973ca

## Objective

Bring Life's shared isolated `RichVisualView` engine (shipped in PR #4496 + #4514) into **Requests to You (`CardFullScreenView`)** via an optional `visual` field written once at `submit_request_for_owner` time.

- **Understanding** (what changed, numbers, audit flags, timeline/diff, concise excerpts) → agent-designed HTML/CSS/SVG/local-JS in `askContextPane`.
- **Authorization & mandatory evidence** (`AskHeader`, native `question` when different from `title`, `ends: "matter"` evidence, exact `DraftCard`, `SignInForm`, Face ID / Unlock Host, all `AskLook.body` needs, `AskActionsSection`, Undo, Later) → 100% native SwiftUI & deterministic code.
- **No model call on open:** an `Ask` is immutable once submitted, so `visual` is written once by the asking agent and opens immediately from stored HTML (with height caching and asynchronous WebKit loading).

## Locked decisions

1. **Prompt version bump approved** (owner, 2026-12-21): bump `prompts/ask-pages.v8.md` → `v9.md` to add `ask/visual` and update `ask/owner_request`.
2. **Exclude `visual` from `cardVersion`**: presentation-only; does not alter authorization or closure semantics.
3. **Typed, revised, merged & hand-edited cards**:
   - Typed cards (`typedRequestOf`) stay visual-free; `submit_request_for_owner` rejects mixed `typed` + `visual` payloads.
   - Revisions (`revises`) and merges (`merges`) never inherit an earlier card's `visual` automatically (the new ask supplies its own `visual` or omits it).
   - Hand edits (`card.isHandEdited`, i.e. `edit:hand`) suppress any stale `visual` on that card (`card.activeVisual == nil` when `card.isHandEdited`), restoring native context so a hand-edited draft never shows an outdated visual.
4. **Evidence routing**: `RichVisualView` emits validated bare refs via `URL.lifeOpen(bareRef)` into `CardFullScreenView`'s `openURL` environment, reusing `RootView`'s existing full-screen `life-open:` route (`.ask(.evidence(...))`, matters, people).
5. **Fallback safety (closes Markdown escape hatch)**: `RichVisualView` renders `visual.fallback` as literal `Text(visual.fallback)` (never `MarkdownView`), so a WebKit failure can never turn undeclared links (`https://`, `life:`, etc.) into clickable URLs outside the `allowedRefs` allowlist.

## Observable success

1. An agent can submit a request with optional `visual: { html, fallback, title?, refs? }` through `submit_request_for_owner`; simple requests omit `visual` and render unchanged.
2. On iPhone (both folded portrait and iPhone Duo open landscape), `CardFullScreenView` renders `RichVisualView` inside `askContextPane` in place of the dense prose wall (and raw incoming chat dump on draft cards via `DraftView`'s `.outgoing` section), while preserving the native `question` (when different from `title`), mandatory `ends: "matter"` evidence, all `AskLook.body` needs, compact recipient/`"See full chat ↗"` header, and all native authorization controls.
3. Invalid/oversized `visual` payloads and unverified/non-read-only `visual.refs` are refused at submission (`submitOwnerRequest`) via `BLOCKS.visual.body` and `readRequestRefsProblem`; malformed/oversized stored visuals decode to `nil` on iOS; WebKit failure renders literal non-clickable `Text(visual.fallback)`.
4. Existing pending asks (without `visual`) continue to render identically with zero regressions.

## Scope & Design

### 1. Server Contract, Validation & Storage
- **`apps/server/src/memory/owner-requests/request-submission.ts`**:
  - Import runtime Zod schema `BLOCKS` from `../../wire/answer-blocks` (`memory → wire` import is legal) and use `BLOCKS.visual.body` directly (`html` <= 64,000 UTF-8 bytes, `fallback` <= 1,000 UTF-8 bytes, optional `title` <= 120 chars, optional `refs` max 20 normalized `LifeRef`s with `<= 300`-char post-transform refine).
  - Add `visual: BLOCKS.visual.body.optional()` to `Ask` (inherited by `OwnerRequestSubmission` via `Ask.omit({ agent: true }).partial()`).
- **`apps/server/src/memory/owner-requests/owner-request-problems.ts` & `submit-owner-request.ts`**:
  - Add `visual: "visual"` error-page mapping so refusal errors direct agents to `fetch("ask/visual")`.
  - Validate canonical `visual.refs` through `readRequestRefsProblem` (stripping the `life:` prefix before lookup so only verified, read-only navigable refs pass); refuse any unknown or non-read-only ref at submission time.
  - Keep `cardVersion` unchanged (excludes `visual`).
  - Keep `typedRequestOf` visual-free and ensure `requestSubmitterOf` (`submit-request-for-owner.ts`) rejects mixed `typed` + `visual` payloads.
  - Ensure `revises` and `merges` never copy `visual` from the superseded card.
- **`apps/server/src/memory/owner-requests/requests-for-owner.ts` & `submitted-request-summary.ts`**:
  - Surface `visual: d.visual ?? null` on `RequestForOwner` (null/absent on existing asks).
- **MCP signature & compatibility gates**:
  - Update `apps/server/src/test-data/connector/connector-tool-signatures.ts` with the new optional `visual` field on `submit_request_for_owner`; keep historical `mcp-compat-gate.test.ts` baseline intact and `mcp-descriptions.test.ts` green.

### 2. Wire & iOS Renderer (`LifeWire`, `RichVisualView`, `CardFullScreenView`, `DraftCard`)
- **`apps/ios/LifeWire/Sources/LifeWire/Models/RequestForOwner.swift`**:
  - Add `public let visual: LifeBlock.Visual?` to `RequestForOwner` plus `public var activeVisual: LifeBlock.Visual? { isHandEdited ? nil : visual }`.
  - Decode `visual` defensively: validate UTF-8 byte limits (`html.utf8.count <= 64_000`, non-empty `fallback.utf8.count <= 1_000`, `refs.count <= 20`); malformed/oversized values decode as `nil` without failing card decode.
- **`apps/ios/Life/Blocks/RichVisualView.swift`**:
  - Replace `MarkdownView(text: visual.fallback, isAnswer: true)` with literal `Text(visual.fallback).font(.threadBody).foregroundStyle(Palette.fg).textSelection(.enabled)` so fallback never parses undeclared external, system, or `life:` links.
- **`apps/ios/Life/Items/CardFullScreenView.swift`** (`askContextPane`) & **`DraftCard.swift`**:
  - When `let visual = card.activeVisual`:
    - **Native question preserved:** if `!card.question.isEmpty && card.question != title`, keep the native question line above `RichVisualView`.
    - **Mandatory `ends: "matter"` evidence preserved:** if any option has `ends == .matter`, keep the native context/evidence (`leadContext` / `nonDraftLead` context) visible below `RichVisualView` so closing a whole Matter never hides required proof.
    - **All `AskLook.body` needs preserved:** keep `askCardBody(requestForOwner: card, look: look)` for all needs (`signin`, `access`, `payment` links/account details, `event`, etc.), including on combined draft-plus-needs cards.
    - **Draft cards (portrait + Duo landscape):**
      - In `DraftCard.swift:140`, pass `section: context == .card && (isDuoSplitPane || card.activeVisual != nil) ? .outgoing : .all` so portrait no longer stacks a raw multi-screen incoming chat dump above the draft when `visual` is active.
      - In `CardFullScreenView.swift`, when `card.draft != nil` and `card.activeVisual != nil`, replace `leadContext` and `DuoDraftContext`'s incoming messages with `RichVisualView(visual: visual)` + a compact native recipient bar with `"See full chat ↗"` so the full raw chat is always one tap away. Keep `EarlierDraftRow` and `DraftCard` (in `askActionsPane`) 100% native.
    - **Non-draft cards:** render `RichVisualView(visual: visual)` in place of the dense `context` prose (keeping native `question` when different from `title`, `ends: "matter"` evidence, `AskLook.body` needs, and `ComputerSurfacePreview`).
    - **Answered/closed cards:** render `card.activeVisual` read-only in `askContextPane` (or literal `Text(visual.fallback)` on failure).
    - **Consumer gating:** `RichVisualView` is ONLY rendered in `CardFullScreenView`, never in inbox list rows, notifications, or widgets.

### 3. Agent Prompting (`submit_request_for_owner`)
- **`prompts/ask-pages.v9.md`** (bumped from `v8.md`, approved by owner) + **`apps/server/src/memory/owner-requests/owner-request-pages.ts`**:
  - Update `ask/owner_request` index and add `## visual` (`fetch("ask/visual")`):
    - **5-second decision north star:** choose the simplest presentation that makes the decision obvious in 5 seconds.
    - **Restraint rule:** omit `visual` for simple 1-sentence asks (e.g. *"Send this?"*); use `visual` when metrics, audit flags, diffs, checklists, or multi-message context would otherwise become a wall of prose.
    - Inline compact CSS tokens & helper classes (`.card`, `.tile`, `.stack`, `.row`, `.grid-2`, `.num`, `.muted`, `.pill`, `.flag`, `.ai`, `.ok`), `life:<ref>` link allowlist rules (`refs`), and plain-text `fallback` rule.
    - Never duplicate `DraftCard` text or draw fake decision buttons inside HTML (buttons and exact drafts stay native).

### 4. Deferred (Phase 2b — out of this PR)
- Nuke presentation-only `AskLook` / `plan` / `gathered` / static `needs` only *after* live iPhone verification on newly submitted visual requests confirms agents use `visual` reliably and existing open requests have rotated.

## Milestones

- [ ] Pass Astra independent plan review · M01
- [ ] Server contract (`BLOCKS.visual.body`), `readRequestRefsProblem` validation, wire summary, MCP signature updates · M02
- [ ] `RichVisualView` literal-text fallback + `LifeWire` `RequestForOwner.visual` defensive decode + `CardFullScreenView`/`DraftCard` integration · M03
- [ ] Prompt update (`prompts/ask-pages.v9.md` + `owner-request-pages.ts` + prompt metadata registration) · M04
- [ ] Focused Bun + Swift tests + live iPhone verification (folded portrait + Duo landscape) · M05
- [ ] Independent PR review & land on `main` + swap `Life.app` · M06

## Verification checks

- **Server tests:** `submit-owner-request` accepts valid `visual`, rejects oversized `html`/`fallback`, rejects invalid/non-read-only `visual.refs` via `readRequestRefsProblem`, rejects mixed `typed` + `visual`, excludes `visual` from `cardVersion`, does not inherit `visual` on `revises`/`merges`, and surfaces `visual` on `RequestForOwner` while keeping existing asks (`visual: null`) unchanged.
- **MCP & gate tests:** `mcp-compat-gate.test.ts`, `mcp-descriptions.test.ts`, `connector-tools.test.ts`, `prompt-metadata.test.ts`, `scripts/gates/imports.test.ts`.
- **Swift tests:** `RequestForOwner` decoding with valid `visual`, absent `visual`, malformed/oversized `visual` (graceful `nil`), `activeVisual == nil` when `isHandEdited == true`; `RichVisualView` fallback renders literal text with undeclared links non-interactive; `RichVisualWebKitTests` remain green.
- **Live iPhone check:** Folded portrait + iPhone Duo unfolded landscape on a visual draft card (combined draft + needs too), a visual non-draft card, an `ends: "matter"` card, and an existing non-visual card.
