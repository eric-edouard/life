# Matters: delete-first plan (rows 7b–15 of #2881)

Dated 10 Dec 2026 against `origin/main` (`c983167d1`, after rows 1–7). Replaces rows 7b–15 of
`2026-12-09-matters-full-migration/plan.md`, where 9 PRs added +8,490/−7,630 (+860 net) and grew
`apps/server/src/memory/matters/` prod code from 9,970 to **10,508 lines** by keeping snapshots beside `MatterNow`.

**Owner rulings (10 Dec 2026):** (1) Matter features may stay broken between PRs while old code is nuked. (2) Fresh
start: no data carries, no pins/overrides, backfills/migrations approved for this goal; 60-day recompute at the end.
(3) Best end-state architecture, clearly smaller and simpler. Invariants (`memory/`, archive, app-locked migrations,
green `bun run check`, `scripts/cases-check.ts`) stay in force.

## 1. Measured inventory & target end state

Every non-test file in `apps/server/src/memory/matters/` (32 files, **10,508** → 26 files, **~6,696**; **real net
deletion counting `scripts/matter-eval.ts` ~300 = −3,512 lines** in matters+eval, **−3,677** net across all 6 PRs
including new `prompts/v12.md` + `scripts/recompute-matters.ts`):

| File | Now | Action | Target | PR | Notes |
|---|---:|---|---:|---:|---|
| `matter-eval.ts` | 677 | delete→`scripts/` | 0 | 1, 3 | CLI-only eval; deleted PR 1, rebuilt as `scripts/matter-eval.ts` (~300) in PR 3 |
| `matter-state.ts` | 647 | delete | 0 | 1 | Snapshot reducers; helpers move: 25→`matter-attention`, 10→`matter-delivery`, 3→`matter-event` |
| `matter-carry.ts` / `matter-legacy.ts` / `matter-store.ts` / `matter-snapshot-attention.ts` | 433 / 271 / 121 / 78 | delete | 0 | 1 | Snapshot carry, `matterOfNow`, `readMattersNow`, `appendMatter*`, `markOffered*` (903 lines) |
| `matter-observer.ts` / `matter-reread.ts` / `matter-observer-readers.ts` / `matter-candidates.ts` | 622 / 364 / 183 / 195 | delete→rebuild | 360 / 240 / 130 / 145 | 1, 3 | Truly deleted PR 1 (−1,364); honestly rebuilt on `MatterNow` events + v12 in PR 3 (+875) |
| `matter-sweep.ts` / `matter-catch.ts` | 396 / 180 | delete→rebuild | 250 / 170 | 1, 4 | Truly deleted PR 1 (−576); rebuilt on `MatterNow` + `appendMatterEvents` in PR 4 (+420) |
| `matter-arrival.ts` / `matter-filter.ts` / `matter-support.ts` | 605 / 341 / 102 | gut→rebuild | 460 / 245 / 55 | 1, 3–4 | PR 1 keeps only `runAppointmentReads` (220), `matterSubjectOf`/`matterChatOfNow` (115), raw-read helpers (35); PR 3–4 rebuild screening/filter |
| `close-retired-matters.ts` | 171 | rewrite | 70 | 2a | Delete `closeRetiredMatters` (−101); rename to `close-junked-matters.ts` |
| `matters.ts` / `matter-steps.ts` / `matter-list.ts` | 479 / 678 / 779 | rewrite | 260 / 480 / 660 | 1, 2a–b | PR 1: book onto `readUnmergedMattersIndexed`; PR 2a: drop `matterPhaseOf`/`.open`; PR 2b: `closing`, drop `ownerHoldsSince` |
| `matter-controls.ts` / `matter-delivery.ts` | 428 / 133 | rewrite | 350 / 185 | 1, 2a | PR 1: derived `matter-deliveries.json` (missing file = delivered now), drop `notifiedEventOf`; PR 2a: `proofRefOf`, drop manual close |
| `matter-events.ts` | 750 | rewrite | 730 | 1–5 | PR 1: −`appendCarriedEvents`, +`reopenedAt`; PR 2a: fold-close in `APPLY.step_ended`; PR 3: batch `appendMatterEvents`; PR 5: −`notified`/`legacy`/`pin` & `"legacy"` proof (≤800) |
| `matter-index.ts` / `matter-index-reads.ts` / `matter-index-schema.ts` | 628 / 271 / 38 | keep | 620 / 285 / 38 | 1, 3, 5 | PR 1: shared `resolveMatterPeople` (+5 in `index-reads`); PR 3: fold-state read (+9); PR 5: drop `matter-index.json` shim (−8) |
| `matter-thread.ts` / `matter-situations.ts` / `matter-attention.ts` / `move-ended.ts` / `held-matters.ts` / `matter-direct.ts` / `matter-folds.ts` | 315 / 210 / 103 / 107 / 96 / 65 / 42 | keep | 315 / 210 / 128 / 107 / 96 / 65 / 42 | 1 | `matter-attention.ts` absorbs `matterRecheckOf`/`nextLookOfMatter` (+25); rest unchanged |

**External callers:** `records/matter-version.ts` (286→0, PR 1; 38L shared enums+`matterIdOf`→`records/matter-event.ts`, which drops `notified`/`legacy`/`pin`+`"legacy"` proof in PR 5: 502→~470); `test-data/test-matters.ts` (67→~45 `seedMatterEvents` + 27 test files / 110 call sites + `test-desk.ts` + `scripts/demo.ts`, PR 1); `host/matter-talk-read.ts` (135→125: `MatterNow` in PR 1, `sourceRef`→`ref` in PR 2b); `host/{nightly,watch,command}.ts`, `arrival-route.ts`, `apply-instruction.ts`, `complaint-record.ts`, `replay-desk.ts` (PR 1–4); `memory/extract.ts` (`step_ended` citing replacing unit, PR 2a), `memory/find-refs.ts` (delete `type Matter`, PR 2a), `v.open` callers (`icon-picks`, `your-move`, `project-situations`, `read-open-items`, `correct-matter`, PR 2a); `decisions/{answer-decision,card-later,decision-problems}.ts` (PR 1 helper imports); `matter-tools.ts`, iOS `Matter.swift` + 3 files & wire fixtures (PR 2b); `desk-store/matter-wake-reads.ts` (101→50, delete `readMatterWakeFilters`, PR 4); `prompts/memory-matter-observer.v12.md` (~110, PR 3); `scripts/recompute-matters.ts` (~180, PR 5).

## 2. Replacement for rows 7b–15 (6 PRs — truly delete first, honest sizes)

Pure deletions are exempt from the 1,500-line cap. Replace the `#2881` epic checkboxes with PRs 1–5 below.

| PR | Scope & track | Prod diff (net) | Test diff (net) | Breaks temporarily → Fixed by | `Regression case:` |
|---|---|---:|---:|---|---|
| **PR 1** | **Nuke snapshot model & old producers; event seeder, book-on-index, derived marks, fixed caps & set old log aside** (*Strict*: memory writers, migrations, `arrival-route.ts`). Delete all 6 dead modules + old producers (`observer`, `reread`, `readers`, `candidates`, `sweep`, `catch`, screening/filter halves), `records/matter-version.ts`, `appendCarriedEvents`, `notifiedEventOf`, `appendMatterNotified`. Update their 7 caller/guard sites (`nightly.ts`, `watch.ts`, `command.ts`, `replay-desk.ts`, `complaint-record.ts`, `apply-instruction.ts`, `imports.test.ts` `DAY_WRITERS` + pause `eval-matters.ts`) so PR 1 compiles cleanly. Land `seedMatterEvents` across 27 test files (110 sites) + `demo.ts` + `test-desk.ts`; move `matters.ts` onto `readUnmergedMattersIndexed`+`withOverridesOf` & `matter-talk-read.ts` onto `MatterNow`; fold PR #2977's derived `matter-deliveries.json` (missing file = "delivered now") + `reopenedAt`; add `resolveMatterPeople` in `matter-index-reads.ts`; install fixed `DIR_LINE_CAPS` + `merge-pr.ts` raise refusal; app migration under lock sets old `matter-log.jsonl` → `matter-log.pre-rebuild.jsonl` (`.claude/rules/memory.md` updated) so `handOutNext` sees 0 stale matters while broken; re-home all 16 registered cases (§3). | `+280 / −5,373` (**−5,093**) | `+600 / −8,500` (**−7,900**) | Matter observation, sweep, catch, eval & live matters empty (`handOutNext` hands out 0 stale matters). → PRs 3–5 | `delivery-mark-outside-memory`, `snooze-and-later-consumed-by-mark`, `missing-marks-file-baselines-now` + 16 re-homed (§3) |
| **PR 2a** | **Fold closes; book/steps/list onto `MatterNow`; delete `closeRetiredMatters` & `MatterView.open`** (*Strict*: memory writers). Rename to `close-junked-matters.ts`; fold closes in `APPLY.step_ended` (obeys `isOnRaisingLineOnly`/`isPastHold`/`rejectedClosures`, bump `INDEX_VERSION`); `proofRefOf` in `matter-controls.ts`; `step_ended` in `extract.ts`; delete `matterPhaseOf`, `MatterView.open`, `MatterReading.open`, `find-refs.ts` `type Matter`, manual close in `endMatterSteps`; `@ts-expect-error` test for `MatterView.open`. | `+185 / −674` (**−489**) | `+120 / −350` (**−230**) | Producers still deleted; wire still sends `probably_done`/`sourceRef`/`ownerHoldsSince`. → PR 2b, 3–4 | `every-ending-writes-step-ended`, `book-open-is-lifecycle`, `fold-close-respects-reopen`, re-point `matter-open-after-steps-ended`, `matter-log-closes-when-steps-retire`, `made-up-step-has-no-owner-speaker` (#2575), keep `junked-mail-closes-matter` |
| **PR 2b** | **Wire & iOS onto `MatterNow` (`closing`, `ref`, drop `ownerHoldsSince`)** (*Strict*: `host/http`, iOS). Server + iOS + wire fixtures in one merge; verify evening scorecard prompt. | `+55 / −145` (**−90**) | `+50 / −60` (**−10**) | Brief OTA window (old phone decodes `closing` as `.unknown`). → Same release | `read-matter-sources-are-raw-refs` |
| **PR 3** | **Direct event-emitting observer (prompt v12), batch `appendMatterEvents`, `scripts/matter-eval.ts` & event fixtures** (*Strict*: memory writers, `prompts/`). Add event-native `matter-observer.ts` (360), `matter-reread.ts` (240), `matter-observer-readers.ts` (130), `matter-candidates.ts` (145), `matter-filter.ts` (+130), `matter-support.ts` (+20), batch `appendMatterEvents` (+75/−40, folds once from index with admission/carried/staleness checks), `prompts/memory-matter-observer.v12.md` (+110, owner yes on bump), `scripts/matter-eval.ts` (+300) + event fixtures (`eval-matters --check` live alongside v12; never off during observer work). | `+1,504 / −40` (**+1,464**) | `+900 / −0` (**+900**) | Nightly sweep, arrival screening & catch still absent. → PR 4 | `observer-writes-events`, `carried-check-on-every-write`, `owner-event-never-refused`, `batch-folds-once`; re-check `observer-cites-a-unit`, `observer-cites-what-it-searched`, `observer-namesake-relative` (kept in `matter-observer.test.ts` for `cases-check.ts`), `observer-reads-project-entry`, `observer-quotes-their-words`, `derived-sole-proof`, `number-not-in-source`, `payment-sole-support-kept`, `summary-quote-not-raw`, `todo-key-raw` |
| **PR 4** | **Event-native sweep, arrival & catch; one wake path (delete `readMatterWakeFilters`)** (*Strict*: memory writers, `desk/`). Add `matter-sweep.ts` (250), `matter-arrival.ts` (+240), `matter-catch.ts` (170); delete `readMatterWakeFilters` & `wakeFiltersOf` (−55, assignment filters live in log watch; keep `#2254` test). | `+690 / −111` (**+579**) | `+550 / −80` (**+470**) | Live store holds only post-PR-1 events until 60-day recompute. → PR 5 | `quiet-matter-backs-off` (#2398), `sweep-cap-drains-queue`, `appointment-failed-not-stamped`, `night-never-screened-held`, `one-wake-path`, keep `#2254` (`host/matter-waits.test.ts:87`) |
| **PR 5** | **Resumable 60-day recompute, cutover, delete legacy event kinds, lock caps & close #2881** (*Strict*: memory writers, migrations). Delete `notified`/`legacy`/`pin` kinds & `"legacy"` proof from `records/matter-event.ts` (−70) & `matter-events.ts` (−50), `matter-index.ts` json shim (−8), `whole-reads.test.ts` exemption, retiring counts→`0`, old docs/glossary. Add `scripts/recompute-matters.ts` (~180), fold-import ban, exact-equality cap lock. Prove & run 60-day recompute (§4); verify all `2026-12-09-matters-full-migration/plan.md` §5 fixes/cases; close `#2881` via `tools/close-epic.sh 2881`. | `+200 / −248` (**−48**) | `+100 / −60` (**+40**) | None. → Done | `recompute-cutover-preserves-live-events`, `no-legacy-event-kinds-parsed` |

## 3. Regression case ledger (`scripts/cases-check.ts`)

`scripts/cases-check.ts:62-79` scans `apps/server/src/**/*.test.ts` (never `scripts/`) for all 89 registered
`status: "test"` cases. Exactly **16** live solely in tests deleted by PR 1; every one has live behaviour and is
re-homed in PR 1 (expanded in PR 3–4 when its producer returns):

| Registered cases (16) | PR 1 home (`apps/server/src/...`) | Expanded in |
|---|---|---|
| `attention-deletion-freezes-matter`, `attention-stale-write-over-his-control`, `attention-closure-on-stored-text`, `ending-asked-on-own-line`, `links-2-late-answer`, `observer-cites-a-unit`, `observer-cites-what-it-searched` | `memory/matters/matter-events.test.ts` (fold, evidence, `isOnRaisingLineOnly`, `isRawReadOf`, unit-ref check) | PR 3 (`matter-reread.test.ts`, `matter-observer.test.ts`) |
| `attention-hidden-close-pings-again`, `attention-private-mark-stored` | `memory/matters/matter-gate-now.test.ts` | — |
| `held-check-from-new-source`, `look-1-asked-before-looked` | `memory/matters/matter-delivery.test.ts` (`matter-attention.ts`) | PR 4 (`matter-sweep.test.ts`) |
| `conditional-promise-no-matter` | `memory/matters/matter-steps.test.ts` (`isOpenKind`) | — |
| `held-matter-missed-on-arrival` | `memory/matters/matter-index.test.ts` | PR 3 (`matter-filter.test.ts`) |
| `mail-source-read-as-voice-turn` | `sources/voice-server/voice-turns.test.ts` (`parseTurnRef`) | PR 3 (`matter-reread.test.ts`) |
| `night-never-screened-held` | `memory/arrival-gate.test.ts` (`arrivalsDue`) | PR 4 (`matter-arrival.test.ts`) |
| `observer-namesake-relative` | `memory/matters/matter-events.test.ts` (fixture parse check) | PR 3 (`matter-observer.test.ts`, full eval) |
| Inline cases in deleted tests (`matter-log-*`, `undo-*retick*`, `step-ending-written-same-minute`, `done-on-a-line-of-its-day`, `quiet-step-never-looked-at`; producer/eval cases `reply-owed-admission`, `observer-wait-only-due`, `paid-invoice-closes`, `upsert-policy-hash-unchanged`, `sweep-update-on-stored-raw`, `matter-eval-*`) | Fold/undo/recheck cases → `matter-events.test.ts`, `matter-controls.test.ts`, `matter-delivery.test.ts` (PR 1) | Producer & eval cases restored in PR 3–4 |

**Obsolete inline cases (not registered in `cases/*.json`; one owner yes to retire):** `matter-event-legacy-adapter-reads-as-old-reader`, `matter-event-legacy-reopen-opens-what-reads-closed`, `matter-log-carry`, `matter-delivery-notified-bytes-identical` (old snapshot/carry/`notified` log removed); `observer-null-waits-on`, `observer-steps-owed-only` (v11 `MatterUpsert` quirks replaced by v12 event-draft schema); `stale-next-step-old-prompt-dormant` (retired snapshot prompt); `close-after-reopen-reads-like-log` (`closeRetiredMatters` deleted, replaced by `fold-close-respects-reopen`).

## 4. 60-day fresh recompute & cutover (PR 5)

Owner yes on migrations/backfills (10 Dec) is in hand; still **prove cheaply first**: (1) time 1 day-chunk & estimate
quota/cost; (2) prove on a 3-day copy & diff against `matter-log.pre-rebuild.jsonl`; (3) run 60 days within quota via
resumable day-checkpointed `scripts/recompute-matters.ts` writing to a fresh copy. **Cutover (app migration under
lock, `.claude/rules/memory.md` updated):** replay any live events written to `matter-log.jsonl` since PR 1's cutover
(`open_matter`, post-PR-4 arrivals) on top of the recomputed log so zero live work is lost; baseline
`derived/memory/matter-deliveries.json` to "delivered now" for all recomputed open matters so swap pushes nothing en
masse. **Dangling old IDs:** desk assignments on pre-rebuild IDs close via `matter-net.ts`
(`assignment-on-missing-matter-closes`); old `move-ended`/`deferred` corrections stay harmlessly non-matching (thread
history intact); open decisions on missing IDs expire/close cleanly; unknown delivery marks drop on write. **Owner
note:** past Done, Drop, and Later answers on pre-rebuild matters do not survive the fresh start.

## 5. Verdict on PR #2977 & line-cap ratchet

**Close PR #2977** (`+427/−320`, +107 net): half its diff preserves legacy snapshot adapters (`matter-legacy.ts`,
`matter-store.ts`, `matter-carry.ts`, `matter-eval.ts`, `matter-sweep.ts`) that PR 1 deletes. Fold its clean ~150-line
derived delivery-marks core (with missing file = "delivered now") straight into PR 1.

**Fixed line-cap ratchet (`scripts/imports.test.ts` + `scripts/merge-pr.ts`):** Add `DIR_LINE_CAPS` beside `CAPS` /
`TOTAL_LINE_CAPS` in `scripts/imports.test.ts` from PR 1, capping both the source dir and every move destination:
`"apps/server/src/memory/matters": 6800`, `"apps/server/src/records/matter-": 560`, `"scripts/matter-eval.ts": 350`.
`scripts/imports.test.ts` checks `lines <= cap` during PRs 1–4 and **exact equality** (like `CAPS` at `:460-469`) once
PR 5 locks the final counts. **`scripts/merge-pr.ts` refuses any PR that raises a cap or removes an entry** (parallel
to `checkRetiringMerge`). (`scripts/retiring.json` is unsuitable because `checkRetiringDrop` strips directory pathspecs
and re-greps repo-wide; it stays dedicated to symbol-retirement counts ratcheting to `0`.)
