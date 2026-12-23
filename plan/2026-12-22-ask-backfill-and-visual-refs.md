# Open-Ask Visual Backfill + Systemic `life:visual:<entryId>` Refs [DONE: #4520]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/generative-ui-main (off `a65ba42bf2`)
Thread: 6330e6aa-930d-4456-83ad-d99e8fb973ca

## Objective

Deliver two tightly scoped upgrades building on Phase 1 & Phase 2's shared `RichVisualView` engine:

1. **Track 1 — Open-Ask Visual Backfill & Pilot Auto-Upgrade (`LIFE_STATE_DIR/visuals/asks/`):**
   - Automatically upgrade existing open agent requests (18 open asks on owner's Mac, plus any pilot user's open Inbox when they update `Life.app`) to rich HTML visuals via a host-local `LIFE_STATE_DIR/visuals/asks/<id>.json` cache — **zero mutation of append-only `memory/requests-for-owner.jsonl`**, zero `cardVersion` change, and fresh + updated installs run the exact same code.
   - Owner explicitly authorized the live backfill of his 18 open asks (2026-12-22).
2. **Track 2 — Systemic `life:visual:<entryId>` Refs (Glance at any previously drawn HTML visual):**
   - Register a read-only ref kind `visual:<entryId>` (optional `:<index>`, strictly zero-based, default `0`) resolved from undeleted, completed `thread_entry` answers in `agent-service.sqlite` through an injected `SharedReads` lookup (respecting Fallow's layer boundary).
   - Carry actual `life:visual:<entryId>` refs beside prior history entries so Ask Life can cite any previously drawn visual (`[Spending breakdown](life:visual:42)`) without redrawing it; tapping it unfolds `RichVisualView` right inline inside `LinkUnfold` (`FetchedLinkBody`) when `allowsVisual == true`.

## Track 1: Open-Ask Visual Backfill (`LIFE_STATE_DIR/visuals/asks/`)

### Design
- **Cache ownership, freshness & backup exclusion:**
  - Store under `LIFE_STATE_DIR/visuals/asks/<id>.json` (derived host state, not inside the data repo).
  - Document `LIFE_STATE_DIR/visuals/asks` in `.claude/rules/derived.md` and exclude `visuals` from backup exports via `KEPT_OUT`.
  - Key cached results (including `visual: null` for simple asks judged better as plain text) by `inputsOf(prompt, input)` (digest of prompt version + ask's title/question/context/draft/options/needs) so any change to the ask or prompt automatically invalidates stale entries.
  - Shape: `{ schemaVersion: 1, inputHash: string, visual: VisualBody | null, generatedAt: string }`.
- **Eligibility, validation & ref restriction:**
  - Eligible iff: `state === "open"`, `origin !== "typed"`, `!d.visual`, `!d.handEditedAt`, and not a Life-owned voice/name guess.
  - Recheck eligibility **both** before writing the cache AND on read in `submittedRequestOf` (`d.visual ?? (d.handEditedAt ? null : readCachedAskVisual(d))`), validating the cached body strictly through `BLOCKS.visual.body`.
  - Restrict backfilled `visual.refs` to refs already present on the card (`lifeRefsOf(d.context)`, `d.subject`, `d.matter`) that open via `findRef` (filtering out any unverified/invented ref rather than relying on `readRequestRefsProblem` which reports errors without filtering).
- **Model call & startup contract (`begin().ask` + `watch`):**
  - Call the model through `begin().ask` with `readsOf` (`apps/server/src/memory/runs/run.ts`), keeping `scripts/gates/imports.test.ts` 100% green and honoring the owner's chosen provider with zero tools.
  - Add `prompts/ask-visual-backfill.v1.md` (with `{{owner}}` owner rule, catalog entry, generated `docs/prompts.md`, named case fixture, and `prompts/versions.json` entry).
  - Run a bounded non-blocking background pass from `watch` (supervised on both macOS & Windows hosts) **after `hold("watch")` and outside the voice-listening branch**, skipping measured copies, bounding concurrency (2), max items per pass (25), and failure backoff, and **never holding `inOwnerRequestsTurn` across model inference**. No extra CLI needed — `watch` startup drives the live proof automatically on swap.
- **Retirement:** Keep retirement of legacy `AskLook`/`plan`/`gathered`/static `needs` separate in a follow-up PR after live iPhone proof.

## Track 2: Systemic `life:visual:<entryId>` Refs

### Design
- **Layer-clean lookup boundary (Fallow-compliant):**
  - Add a bounded, read-only lookup `readThreadVisual(entryId: number, index: number): VisualBody | undefined` in `apps/server/src/agent-service-reads/thread-reads.ts` that reads only undeleted, completed `thread_entry` answers, parses closed fences via `blockSplitter` (rejecting `isOpen`), validates via `parseBlock` + `visualOf`, and returns the `index`-th valid visual (strictly zero-based: `visual:<entryId>` === index `0`, `visual:<entryId>:<index>` === `index`).
  - Inject `visual?: (entryId: number, index: number) => VisualBody | undefined` into `SharedReads` (`apps/server/src/memory/reads/find-refs.ts`), following the exact `published` injection pattern, from connector (`fetch`), CLI, and main-session callers — zero `memory/reads → agent-service-reads` import!
  - Parse `visual:<entryId>` / `visual:<entryId>:<index>` in `apps/server/src/memory/refs/refs.ts` (positive integer `entryId`, non-negative integer `index`), resolve in `find-refs.ts` (`{ kind: "visual", visual }`), and return `{ kind: "visual", visual }` from `open-by-id.ts` (or `not found` if missing/deleted/invalid).
- **History citation in `main-session`:**
  - When carrying prior thread entries into `main-session` history, include the actual `life:visual:<entryId>` (or `life:visual:<entryId>:<index>`) ref beside stored visual blocks so the model can cite them reliably without guessing IDs.
- **WebKit execution & consumer gating on iOS:**
  - Extend `LifeLinkRead` (`apps/ios/LifeWire/Sources/LifeWire/Models/LifeLinkRead.swift`) with `.visual(LifeBlock.Visual)` (validated via `LifeBlock.Visual.validated`; malformed/oversized payloads fail closed to `.missing` or literal fallback text).
  - Propagate `allowsVisual: Bool = false` through `LinkUnfold` → `FetchedLinkBody`:
    - `AnswerView` passes its own `allowsVisual` to `LinkUnfold` (so `SituationView` and other fallback-only consumers NEVER execute WebKit).
    - Full-screen evidence in `CardFullScreenView` explicitly opts in (`allowsVisual: true`).
    - `FetchedLinkBody` renders `RichVisualView(visual: visual)` **only** when `allowsVisual == true`, `ref` starts with `"visual:"`, and the payload is valid; otherwise renders literal `Text(visual.fallback)`.
  - **Deletion after cached fetch:** When `LinkUnfold` refreshes a `visual:` ref and the server reports missing/deleted (or failure), `LifeStore` replaces the cached `.visual` with `.missing` so deleted visuals never linger on screen.

## Milestones

- [ ] Pass Astra independent plan review · M01
- [ ] Track 1: `LIFE_STATE_DIR/visuals/asks/` cache + `KEPT_OUT` + `derived.md` + `ask-visual-backfill.v1.md` + `begin().ask` runner + `watch` startup pass + `submittedRequestOf` read seam + tests · M02
- [ ] Track 2: `thread-reads.ts` visual lookup + `SharedReads.visual` injection + `refs.ts`/`find-refs.ts`/`open-by-id.ts` + `main-session` history refs + `LifeLinkRead.visual` + `LinkUnfold`/`FetchedLinkBody` `allowsVisual` gating + deletion test · M03
- [ ] Independent PR review & land on `main` + swap `Life.app` (triggers live backfill on the owner's 18 open asks) · M04
