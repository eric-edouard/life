# Matters: delete-first plan (rows 7b–15 of #2881)

Dated 10 Dec 2026 against `origin/main` (`aeb28fe02`, after rows 1–7). Replaces rows 7b–15 of
`2026-12-09-matters-full-migration/plan.md`, where 9 PRs added +8,490 / -7,630 (+860 net) and grew
`apps/server/src/memory/matters/` prod code from 9,970 to **10,508 lines** by keeping the snapshot model beside
`MatterNow`.

**Owner rulings (10 Dec 2026):** (1) Matter features may stay broken between PRs while old code is nuked.
(2) Fresh start: zero data migration or pins/overrides; a 60-day recompute rebuilds matters from raw sources at the end.
(3) Best end-state architecture, clearly smaller and simpler. Data-safety invariants (`memory/`, archive, app-locked
migrations, green `bun run check` on every PR) still hold.

## 1. Measured inventory & target end state

Every non-test file in `apps/server/src/memory/matters/` (32 files, **10,508 lines** → 26 files, **~6,783 lines**, hard
cap **6,800**, **-3,725 lines / -35.4%**):

| File | Now | Action | Target | PR | What changes |
|---|---:|---|---:|---:|---|
| `matter-eval.ts` | 677 | delete (move) | 0 | 1, 4 | CLI-only eval harness (`scripts/eval-matters.ts`); moves to `scripts/matter-eval.ts` (~300 on `MatterNow`) |
| `matter-state.ts` | 647 | delete | 0 | 3, 4 | Snapshot reducers (`applyUpsert`/`applyResolve`/`withNextLook`/`isOpen`); 3 tiny helpers move (25→`matter-attention`, 10→`matter-delivery`, 3→`matter-event`) |
| `matter-carry.ts` | 433 | delete | 0 | 1 | Snapshot-to-event diff, `appendMatterAsEvents`, `isAdmittedOf`, `legacyEventsOf` |
| `matter-legacy.ts` | 271 | delete | 0 | 2 | `matterOfNow`, `matterNowOfLegacy`, `rawRefOfLegacy`, `legacyLifecycleOf` |
| `matter-store.ts` | 121 | delete | 0 | 1 | `appendMatter`, `appendMatters`, `readMattersNow`, `findMatter`, `markOfferedForInbox` |
| `matter-snapshot-attention.ts` | 78 | delete | 0 | 1 | `snapshotWithOverridesOf`, `snapshotIsMatterMoveHidden`, `snapshotShouldInterrupt`, `markOffered` |
| `close-retired-matters.ts` | 171 | rewrite | 70 | 2 | Delete `closeRetiredMatters` (-101); rename to `close-junked-matters.ts` (`closeJunkedMatters` only) |
| `matter-observer.ts` | 622 | rewrite | 360 | 3 | Drop `matterViewOf`, `applyOneUpsert`/`Resolve`, `ObserverTurn` snapshots; emit event drafts directly on `MatterNow` (prompt v12, no `observer-wire.ts`) |
| `matter-reread.ts` | 364 | rewrite | 260 | 3 | Drop `CitingWrites`/`MatterSource` glue; operate directly on `RawRef[]` |
| `matter-observer-readers.ts` | 183 | rewrite | 135 | 3 | Drop `readMatterBook`/`openStepsOf` (steps & text already live on `MatterNow.steps`) |
| `matter-support.ts` | 102 | rewrite | 55 | 3 | Drop snapshot `unsupportedOf` (`matter-events.ts` `unsupportedEventOf` is the one check) |
| `matter-sweep.ts` | 396 | rewrite | 260 | 1, 4 | Pause writes in PR 1; rewrite on `MatterNow`, `readOpenMattersIndexed`, `appendMatterEvents`, `nextLookOfMatter` |
| `matter-arrival.ts` | 605 | rewrite | 480 | 1, 4 | Pause screening in PR 1 (keep `runAppointmentReads`); rewrite on `MatterNow`, drop duplicate `chunkCharsOf` |
| `matter-filter.ts` | 341 | rewrite | 250 | 4 | Delete snapshot `subjectOfMatter` (rename `matterSubjectOf`→`subjectOfMatter`); filter on `MatterNow` |
| `matter-candidates.ts` | 195 | rewrite | 145 | 4 | Delete snapshot `openIndexOf` (keep `MatterNow` version); rank `MatterNow[]` |
| `matters.ts` | 479 | rewrite | 260 | 2 | Read `readUnmergedMattersIndexed`; delete `matterPhaseOf`, `MatterView.open`, `stepEndingFromMatter`, `synthesizeStep` |
| `matter-steps.ts` | 678 | rewrite | 480 | 2 | Delete `MatterReading.open`, `probably_done` (`closing`), `isGoingOn`; lifecycle from `MatterNow` |
| `matter-list.ts` | 779 | rewrite | 660 | 2 | Delete `ownerHoldsSince` wire field and `v.open` checks; use `isOpenMatter` & `closing` |
| `matter-controls.ts` | 428 | rewrite | 350 | 1, 2 | Delete `notifiedEventOf` (PR 1) & `endMatterSteps` manual close (PR 2); add `proofRefOf` |
| `matter-delivery.ts` | 133 | rewrite | 180 | 1 | Delete `appendMatterNotified`; add derived `matter-deliveries.json`, `recordMatterDelivered`, `recordInboxDelivered`, `deliveredHoldsOf`, `sourceVersionsOfMatter` |
| `matter-events.ts` | 750 | rewrite | 765 | 1–3 | Delete `appendCarriedEvents`, `APPLY.notified`/`legacy` effects, double-fold writer; add `reopenedAt`, fold-close in `APPLY.step_ended`, batch `appendMatterEvents` (stays ≤ 800) |
| `matter-index.ts` | 628 | keep | 620 | 5 | Drop legacy `matter-index.json` cleanup shim (-8); bump `INDEX_VERSION` in PRs 1–2 |
| `matter-index-reads.ts` | 271 | keep | 280 | 3 | Add indexed fold-state reader for batch `appendMatterEvents` (+9) |
| `matter-index-schema.ts` | 38 | keep | 38 | 1, 2 | Bump `INDEX_VERSION` |
| `matter-thread.ts` | 315 | keep | 315 | — | Already `MatterView` / record-native |
| `matter-situations.ts` | 210 | keep | 210 | — | Already `MatterView` / record-native |
| `matter-catch.ts` | 180 | keep | 175 | 4 | Match `MatterNow` `screenChunk` signature |
| `matter-attention.ts` | 103 | keep | 125 | 1, 4 | Absorb `matterRecheckOf` & `nextLookOfMatter` (+25) from `matter-state.ts` |
| `move-ended.ts` | 107 | keep | 107 | — | Clean after PR 6 |
| `held-matters.ts` | 96 | keep | 96 | — | Clean |
| `matter-direct.ts` | 65 | keep | 65 | — | Clean |
| `matter-folds.ts` | 42 | keep | 42 | — | Clean |
| **Total (`memory/matters/` prod)** | **10,508** | — | **~6,783** | 1–5 | **-3,725 (-35.4%)**: -1,550 dead modules, -1,498 rewrites, -677 eval moved to `scripts/` |

**Target justification:** Deleting the 5 dead snapshot modules removes 1,550 lines; collapsing dual snapshot/log
plumbing across 15 rewritten files removes another 1,498 lines (**-3,048 genuine prod deletion** before moving
anything). Moving the CLI-only eval harness `matter-eval.ts` (677 lines, zero server callers) into `scripts/matter-eval.ts`
(~300 lines on `MatterNow`) restores the prod/scripts boundary and brings `apps/server/src/memory/matters/` to **~6,783
lines** (hard cap **6,800**).

**External matter callers:**

| File / Area | Now | Action | PR | Notes |
|---|---:|---|---:|---|
| `records/matter-version.ts` | 286 | delete | 4 | Move ~35 lines of shared enums + `LIFE_LINK` + `matterIdOf` into `records/matter-event.ts` (-250 net) |
| `desk-store/matter-wake-reads.ts` | 101 | rewrite | 5 | Delete `readMatterWakeFilters` & `wakeFiltersOf` (-50); keep `leasedAssignmentOf`/`canonicalAssignmentOf` |
| `desk/wakes/desk-polls.ts`, `host/agents-now.ts`, `arrival-route.ts`, `host/matter-waits.ts` | — | rewrite | 1, 5 | PR 1: `recordMatterDelivered` in `arrival-route.ts`. PR 5: one wake path (assignment filters live in log watch; keep #2254 incoming-only default) |
| `host/matter-talk-read.ts` | 135 | rewrite | 2 | Delete `matterOfNow`/`subjectOfMatter`; read `sourcesOfMatter(now)` (`ref`), `deadline`, `unknowns` directly |
| `host/nightly.ts`, `host/watch.ts` | — | rewrite | 1, 2 | PR 1: `recordInboxDelivered`. PR 2: drop `closeRetiredMatters` & `v.open` |
| `host/http/tools/matter-tools.ts`, iOS (`Matter.swift`, `MatterComponents.swift`, `CatalogAdditionalSamples.swift`, `ModelsTests.swift`), `apps/voice/fixtures/` | — | rewrite | 2 | `probably_done`→`closing`, `sourceRef`→`ref`, drop `ownerHoldsSince` (server + iOS in one merge) |
| `memory/extract.ts`, `memory/find-refs.ts`, `v.open` callers (`icon-picks`, `your-move`, `project-situations`, `read-open-items`, `correct-matter`) | — | rewrite | 2 | `extract.ts` emits `step_ended` citing replacing unit; delete `find-refs.ts` `type Matter`; `v.open`→`isOpenMatter` |
| `memory/decisions/{answer-decision,card-later,decision-problems}.ts`, `memory/complaint-record.ts`, `desk/test-support/test-desk.ts` | — | rewrite | 1, 4 | Re-point `sourceVersionsOfMatter` (PR 1→`matter-delivery`) & `nextLookOfMatter` (PR 4→`matter-attention`); keep `MATTER_OBSERVER_PROMPT`; drop `Matter` in `test-desk.ts` |
| `test-data/test-matters.ts`, `scripts/demo.ts`, 46 legacy test files | 604+ | rewrite/delete | 1–4 | Delete tests of deleted modules in PRs 1–3; replace `seedMatters` with `seedMatterEvents` and drop `Matter` in `demo.ts` in PR 4 |
| `prompts/memory-matter-observer.v11.md` | 135 | replace | 3 | Add `v12.md` (~110 lines: `MatterNow` input, event-draft output; owner yes for version bump) |
| `scripts/eval-matters.ts`, `scripts/matter-fixtures/*.json` | 193+ | rewrite | 1, 4 | PR 1 pauses `--check`; PR 4 restores on `scripts/matter-eval.ts` + event fixtures |

## 2. Replacement for rows 7b–15 (5 delete-first PRs)

Every PR is **net-negative**, keeps `bun run check` green (deleting/updating tests of removed modules in the same PR),
lowers the line-cap ratchet and `scripts/retiring.json`, and stays at **≤ ~1,500 changed prod lines**.

| PR | Scope & track | Prod diff (net) | `matters/` cap | Breaks temporarily | Fixed by |
|---|---|---:|---:|---|---|
| **PR 1** | **Nuke store, carry, snapshot-attention & eval-in-prod; delivery marks leave memory; line-cap ratchet** (*Strict*: memory writers, `arrival-route.ts`). Delete `matter-eval.ts`, `matter-carry.ts`, `matter-store.ts`, `matter-snapshot-attention.ts`, `appendCarriedEvents`, `notifiedEventOf`, `appendMatterNotified` + their tests. Fold PR #2977's clean derived marks (`derived/memory/matter-deliveries.json`, `deliveredHoldsOf`, `reopenedAt`, `APPLY.notified` no-op) into `matter-delivery.ts`/`matter-events.ts`. Pause `appendMatters` in `matter-arrival.ts`/`matter-sweep.ts` (keep `runAppointmentReads`) and `eval-matters --check`. Add `DIR_LINE_CAPS` in `scripts/imports.test.ts`. | `+115 / -1,365` (**-1,250**) | **9,250** | Arrival screening, nightly sweep, `eval-matters` paused; empty marks file may re-offer shown matters once. | PR 3–5 |
| **PR 2** | **Delete `closeRetiredMatters`, `matter-legacy` & `MatterView.open`; fold closes; book & wire/iOS onto `MatterNow`** (*Strict*: memory writers, `host/http`, iOS). Rename `close-retired-matters.ts`→`close-junked-matters.ts`; delete `matter-legacy.ts`, `matterPhaseOf`, `MatterView.open`, `MatterNow.legacy`, `probably_done`, `sourceRef`, `ownerHoldsSince`, `find-refs.ts` `type Matter`. Add fold-close in `APPLY.step_ended` (obeying `isOnRaisingLineOnly`/`isPastHold`/`rejectedClosures`), `proofRefOf` in `matter-controls.ts`, `step_ended` in `extract.ts`; move book, list, `matter-talk-read.ts` & iOS onto `MatterNow` in one merge. | `+220 / -1,135` (**-915**) | **8,300** | Pre-rebuild matters with retired steps lack `step_ended` events and read open; observer/sweep stay paused. | PR 5 |
| **PR 3** | **Direct event-emitting observer (prompt v12) + batch `appendMatterEvents`; gut `matter-state`** (*Strict*: memory writers, `prompts/`). Delete observer reducers from `matter-state.ts` (-520); rewrite `matter-observer.ts`, `matter-reread.ts`, `matter-observer-readers.ts`, `matter-support.ts` directly on `MatterNow` + `prompts/memory-matter-observer.v12.md` (no `observer-wire.ts`). Replace double-fold `appendMatterEvent` with batch `appendMatterEvents` (folds once from index, admission/carried/staleness checks). | `+330 / -1,185` (**-855**) | **7,350** | Nightly sweep & arrival stay paused until wired to the new observer; `records/matter-version.ts` still used by sweep/filter/candidates/tests. | PR 4 |
| **PR 4** | **Delete `matter-state` & `records/matter-version`; event-native sweep, arrival, filter, candidates & `scripts/matter-eval`** (*Strict*: memory writers). Delete rest of `matter-state.ts` & `records/matter-version.ts` (move shared enums to `records/matter-event.ts`, `matterRecheckOf`/`nextLookOfMatter` to `matter-attention.ts`). Rewrite `matter-sweep.ts`, `matter-arrival.ts`, `matter-filter.ts`, `matter-candidates.ts`, `matter-catch.ts`, `test-data/test-matters.ts` (`seedMatterEvents`), `scripts/demo.ts`. Restore `scripts/matter-eval.ts` (~300) + event fixtures (`eval-matters --check` live). | `+495 / -995` (**-500**) | **6,820** | Live store still holds pre-rebuild data; `readMatterWakeFilters` remains for one more PR. | PR 5 |
| **PR 5** | **One wake path, ban, docs, 60-day fresh recompute & close #2881** (*Strict*: `desk/`). Delete `readMatterWakeFilters` (assignment filters live in log watch; keep #2254 test), `matter-index.ts` legacy json shim (-8), `whole-reads.test.ts` `memory/matters/` exemption, all `#2881` retiring counts→`0`, obsolete docs/glossary rows. Add fold-import ban in `scripts/imports.test.ts`; verify Section 5 regression cases; run 60-day fresh recompute on a copy, compare old vs new, swap on owner yes; close `#2881` via `tools/close-epic.sh 2881`. | `+55 / -205` (**-150**) | **6,800** | None. | Done |

## 3. Verdict on PR #2977 (row 7b)

**Close PR #2977.** It is **net-positive (+166 lines: +427 / -261)** because half its diff preserves legacy snapshot
adapters (`matter-legacy.ts`, `matter-store.ts`, `matter-carry.ts`, `matter-eval.ts`, `matter-sweep.ts`,
`matter-store.test.ts`) that PR 1 deletes immediately. Reuse its clean derived delivery-marks core (~150 lines:
`derived/memory/matter-deliveries.json`, `recordMatterDelivered`, `deliveredHoldsOf`, `MatterNow.reopenedAt`,
`APPLY.notified` no-op) directly inside PR 1, where deleting those legacy files makes the same change **-1,250 net**.

## 4. Line-cap ratchet

Add `DIR_LINE_CAPS: Record<string, number>` right beside `TOTAL_LINE_CAPS` in `scripts/imports.test.ts` (PR 1):

```ts
const DIR_LINE_CAPS: Record<string, number> = {
  "apps/server/src/memory/matters": 9250, // PR1: 9250 → PR2: 8300 → PR3: 7350 → PR4: 6820 → PR5: 6800
};
```

In the existing line-cap test, sum total lines (`trimEnd().split(LINE_BREAK).length`) over `codeUnder(dir)` (all
non-test `.ts` files) and assert `total <= cap`. Each PR lowers the cap in its diff and never raises it. **Why
`scripts/imports.test.ts` instead of `scripts/retiring.json`:** `scripts/retiring.ts`'s `checkRetiringDrop` strips
directory pathspecs and re-runs the pattern repo-wide, so a line-counting regex in `retiring.json` breaks whenever any
unrelated file grows. `scripts/retiring.json` stays dedicated to symbol-retirement counts ratcheting to `0`.
