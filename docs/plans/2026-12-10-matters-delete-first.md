# Matters: delete-first plan (rows 7b–15 of #2881)

Dated 10 Dec 2026 against `origin/main` (`c983167d1`, after rows 1–7). Replaces rows 7b–15 of
`2026-12-09-matters-full-migration/plan.md`, where 9 PRs added +8,490/−7,630 (+860 net) and grew
`apps/server/src/memory/matters/` prod code from 9,970 to **10,508 lines** by keeping snapshots beside `MatterNow`.

**Owner rulings (10 Dec 2026, rebuild mode + behaviour invariant):** Life is fully **stopped** (Life.app, agents,
launchd, auto-releases off). Zero backward compatibility, no live migrations, no deploy/OTA ordering; every stored-shape
change appends to `docs/plans/2026-12-10-rebuild-data-changes.md` for one final archive migration. Pure deletions are
exempt from the 1,500-line cap. **Plumbing cleanup only:** every product behaviour in `docs/plans/2026-12-03-matters-rebuilt.md`
and `docs/product.md` stays — observer, sweep, arrival, closes, and what the phone shows all come back the same (shape
changes, never meaning); any potential change is listed in §6 for the owner, never decided unilaterally. Invariants
(`memory/` & archive untouched on disk, nothing personal committed, `SECURITY.md`, green `bun run check`,
`tools/merge-pr.sh`, regression cases re-homed) stay in force.

## 1. Measured inventory & target end state

Every non-test file in `apps/server/src/memory/matters/` (32 files, **10,508** → 26 files, **~6,696**; **real net
deletion counting `scripts/matter-eval.ts` ~300 = −3,512 lines** in matters+eval, **−4,050** across all matter code
and scripts excluding temporary `scripts/recompute-matters.ts`, deleted after the final migration):

| File | Now | Action | Target | PR | Notes |
|---|---:|---|---:|---:|---|
| `matter-eval.ts` | 677 | delete→`scripts/` | 0 | 1, 3 | PR 1 deletes `matter-eval.ts`, `scripts/eval-matters.ts` (-193), tests & `check.ts:294`; PR 3 restores one `scripts/matter-eval.ts` (~300) |
| `matter-state.ts` | 647 | delete | 0 | 1 | Snapshot reducers; helpers move: 25→`matter-attention`, 10→`matter-delivery`, 3→`matter-event` (`matterIdOf`) |
| `matter-carry.ts` / `matter-legacy.ts` / `matter-store.ts` / `matter-snapshot-attention.ts` | 433 / 271 / 121 / 78 | delete | 0 | 1 | Snapshot carry, `matterOfNow`, `readMattersNow`, `appendMatter*`, `markOffered*` (903 lines) |
| `matter-observer.ts` / `matter-reread.ts` / `matter-observer-readers.ts` / `matter-candidates.ts` | 622 / 364 / 183 / 195 | delete→rebuild | 360 / 240 / 130 / 145 | 1, 3 | Truly deleted PR 1 (−1,364); rebuilt on `MatterNow` events + v12 in PR 3 (+875) |
| `matter-sweep.ts` / `matter-catch.ts` | 396 / 180 | delete→rebuild | 250 / 170 | 1, 4 | Truly deleted PR 1 (−576); rebuilt on `MatterNow` + `appendMatterEvents` in PR 4 (+420) |
| `matter-arrival.ts` / `matter-filter.ts` / `matter-support.ts` | 605 / 341 / 102 | gut→rebuild | 460 / 245 / 55 | 1, 3–4 | PR 1 keeps `runMatterArrival` as a 220L appointment-only shell (`collectChatItems`+`runAppointmentReads`, still called by `watch.ts`/`nightly.ts`/`replay-desk.ts`), `matterSubjectOf`/`matterChatOfNow` (115), raw-read helpers (35); PR 3–4 rebuild screening/filter |
| `close-retired-matters.ts` | 171 | rewrite | 70 | 2a | Delete `closeRetiredMatters` (−101); rename to `close-junked-matters.ts` |
| `matters.ts` / `matter-steps.ts` / `matter-list.ts` | 479 / 678 / 779 | rewrite | 260 / 480 / 660 | 1, 2a–b | PR 1: book onto `readUnmergedMattersIndexed`; PR 2a: drop `matterPhaseOf`/`.open`; PR 2b: `closing`, drop `ownerHoldsSince` |
| `matter-controls.ts` / `matter-delivery.ts` | 428 / 133 | rewrite | 350 / 185 | 1, 2a | PR 1: derived `matter-deliveries.json` (missing file = delivered now), drop `notifiedEventOf`; PR 2a: `proofRefOf`, drop manual close |
| `matter-events.ts` | 750 | rewrite | 730 | 1–5 | PR 1: −`appendCarriedEvents`, +`reopenedAt`; PR 2a: fold-close in `APPLY.step_ended`; PR 3: batch `appendMatterEvents`; PR 5: −`notified`/`legacy`/`pin` & `"legacy"` proof (≤800) |
| `matter-index.ts` / `matter-index-reads.ts` / `matter-index-schema.ts` | 628 / 271 / 38 | keep | 620 / 285 / 38 | 1, 3, 5 | PR 1: shared `resolveMatterPeople` (+5 in `index-reads`); PR 3: fold-state read (+9); PR 5: drop `matter-index.json` shim (−8) |
| `matter-thread.ts` / `matter-situations.ts` / `matter-attention.ts` / `move-ended.ts` / `held-matters.ts` / `matter-direct.ts` / `matter-folds.ts` | 315 / 210 / 103 / 107 / 96 / 65 / 42 | keep | 315 / 210 / 128 / 107 / 96 / 65 / 42 | 1 | `matter-attention.ts` absorbs `matterRecheckOf`/`nextLookOfMatter` (+25); rest unchanged |

**External callers:** `records/matter-version.ts` (286→0, PR 1; 38L shared enums+`matterIdOf`→`records/matter-event.ts`, which drops `notified`/`legacy`/`pin`+`"legacy"` proof in PR 5: 502→~470); `test-data/test-matters.ts` (67→~45 `seedMatterEvents` + 27 test files / 110 sites + `test-desk.ts` + `scripts/demo.ts`, PR 1); `host/matter-talk-read.ts` (135→125: `MatterNow` PR 1, `sourceRef`→`ref` PR 2b); `host/{nightly,watch,command}.ts`, `arrival-route.ts`, `apply-instruction.ts`, `complaint-record.ts`, `replay-desk.ts` (PR 1–4; `watch`/`nightly`/`replay-desk` keep calling `runMatterArrival` for `runAppointmentReads`); `memory/extract.ts` (`step_ended` citing replacing unit, PR 2a), `memory/find-refs.ts` (delete `type Matter`, PR 2a), `v.open` callers (`icon-picks`, `your-move`, `project-situations`, `read-open-items`, `correct-matter`, PR 2a); `decisions/{answer-decision,card-later,decision-problems}.ts` (PR 1); `matter-tools.ts`, iOS `Matter.swift` + 3 files & wire fixtures (PR 2b); `desk-store/matter-wake-reads.ts` (101→50, delete `readMatterWakeFilters`, PR 4); `prompts/memory-matter-observer.v12.md` (~110, PR 3); `scripts/eval-matters.ts` (193→0 PR 1) → `scripts/matter-eval.ts` (~300, PR 3); `scripts/recompute-matters.ts` (~180, PR 5, deleted after the final archive migration runs).

## 2. Replacement for rows 7b–15 (6 PRs — truly delete first, Life stopped)

Pure deletions are exempt from the 1,500-line cap. Replace the `#2881` epic checkboxes with PRs 1–5 below.

| PR | Scope & track | Prod diff (net) | Test diff (net) | `Regression case:` (agrees with §3) |
|---|---|---:|---:|---|
| **PR 1** | **Nuke snapshot model, old producers & old eval; event seeder, book-on-index, derived marks, JSON caps & set-aside guard** (*Strict*: memory writers, migrations, `arrival-route.ts`). Delete all 6 dead modules, old producers (`observer`, `reread`, `readers`, `candidates`, `sweep`, `catch`, screening/filter halves), `records/matter-version.ts`, `scripts/eval-matters.ts`+test+`check.ts:294`, `appendCarriedEvents`, `notifiedEventOf`, `appendMatterNotified`. Keep `runMatterArrival` (220L) calling `collectChatItems`+`runAppointmentReads` for `watch`/`nightly`/`replay-desk`; update `command`/`complaint-record`/`apply-instruction`/`imports.test.ts` `DAY_WRITERS`. Land `seedMatterEvents` (27 test files, 110 sites) + `demo.ts` + `test-desk.ts`; move `matters.ts` onto `readUnmergedMattersIndexed`+`withOverridesOf` & `matter-talk-read.ts` onto `MatterNow`; fold PR #2977's derived `matter-deliveries.json` (missing file = "delivered now") + `reopenedAt`; add `resolveMatterPeople` in `matter-index-reads.ts`; install `scripts/line-caps.json` (read by `imports.test.ts` & `merge-pr.ts`); set-aside migration simply refuses when `matter-log.pre-rebuild.jsonl` exists (logged in `2026-12-10-rebuild-data-changes.md`). Re-home all 16 registered cases (§3; placeholder homes tagged in `retiring.json`). | `+280 / −5,566` (**−5,286**) | `+600 / −8,700` (**−8,100**) | `delivery-mark-outside-memory`, `snooze-and-later-consumed-by-mark`, `missing-marks-file-baselines-now`, `matter-versions-never-written`, `ending-check-unchanged-on-matter-now`, `matter-writer-number-check-ignores-quotes`, `done-on-a-line-of-its-day`, `quiet-step-never-looked-at`, `matter-wait-checks-current-state` + 16 re-homed (§3) |
| **PR 2a** | **Fold closes; book/steps/list onto `MatterNow`; delete `closeRetiredMatters` & `MatterView.open`** (*Strict*: memory writers). Rename to `close-junked-matters.ts`; fold closes in `APPLY.step_ended` (obeys `isOnRaisingLineOnly`/`isPastHold`/`rejectedClosures`, bump `INDEX_VERSION`); `proofRefOf` in `matter-controls.ts`; `step_ended` in `extract.ts`; delete `matterPhaseOf`, `MatterView.open`, `MatterReading.open`, `find-refs.ts` `type Matter`, manual close in `endMatterSteps`; `@ts-expect-error` test for `MatterView.open`. | `+185 / −674` (**−489**) | `+120 / −350` (**−230**) | `every-ending-writes-step-ended`, `book-open-is-lifecycle`, `fold-close-respects-reopen`, re-point `close-after-reopen-reads-like-log`, `matter-open-after-steps-ended`, `matter-log-closes-when-steps-retire`, `made-up-step-has-no-owner-speaker` (#2575), keep `junked-mail-closes-matter` |
| **PR 2b** | **Wire & iOS onto `MatterNow` (`closing`, `ref`, drop `ownerHoldsSince`)** (*Strict*: `host/http`, iOS). Server + iOS + wire fixtures in one merge (Life stopped, no OTA ordering concern); verify evening scorecard prompt. | `+55 / −145` (**−90**) | `+50 / −60` (**−10**) | `read-matter-sources-are-raw-refs` |
| **PR 3** | **Direct event-emitting observer (prompt v12), batch `appendMatterEvents` & restored one-file `scripts/matter-eval.ts`** (*Strict*: memory writers, `prompts/`). Add event-native `matter-observer.ts` (360), `matter-reread.ts` (240), `matter-observer-readers.ts` (130), `matter-candidates.ts` (145), `matter-filter.ts` (+130), `matter-support.ts` (+20), batch `appendMatterEvents` (+75/−40, folds once from index with admission/carried/staleness checks), `prompts/memory-matter-observer.v12.md` (+110, owner yes on bump). Restore one `scripts/matter-eval.ts` (+300) + `check.ts:294`, carrying all 8 fixture inputs & expected matters/closures over as events so v12 meets v11's bar; retire PR 3 placeholder tags in `retiring.json`. | `+1,504 / −40` (**+1,464**) | `+950 / −0` (**+950**) | `observer-writes-events`, `carried-check-on-every-write`, `owner-event-never-refused`, `batch-folds-once`; re-point `observer-null-waits-on`, `observer-steps-owed-only`; expand `attention-closure-on-stored-text`, `observer-cites-a-unit`, `observer-cites-what-it-searched`, `observer-namesake-relative` (in `matter-observer.test.ts` for `cases-check.ts`), `held-matter-missed-on-arrival`, `mail-source-read-as-voice-turn`; restore `observer-reads-project-entry`, `observer-quotes-their-words`, `derived-sole-proof`, `number-not-in-source`, `payment-sole-support-kept`, `summary-quote-not-raw`, `todo-key-raw`, `matter-people-refof-index`, `attention-eval-stops-only-on-decided-failure`, `matter-eval-*`, `reply-owed-admission`, `paid-invoice-closes`, `upsert-policy-hash-unchanged` |
| **PR 4** | **Event-native sweep, arrival & catch; one wake path (delete `readMatterWakeFilters`)** (*Strict*: memory writers, `desk/`). Add `matter-sweep.ts` (250), `matter-arrival.ts` (+240), `matter-catch.ts` (170); delete `readMatterWakeFilters` & `wakeFiltersOf` (−55, assignment filters live in log watch; keep `#2254` test); retire remaining placeholder tags in `retiring.json`. | `+690 / −111` (**+579**) | `+550 / −80` (**+470**) | `quiet-matter-backs-off` (#2398), `sweep-cap-drains-queue`, `appointment-failed-not-stamped`, `one-wake-path`; expand `held-check-from-new-source`, `look-1-asked-before-looked`, `night-never-screened-held`, `matter-wait-checks-current-state`, `observer-wait-only-due`, `sweep-update-on-stored-raw`, keep `#2254` (`host/matter-waits.test.ts:87`) |
| **PR 5** | **Delete legacy event kinds, lock caps, add recompute runner & close #2881** (*Strict*: memory writers). Delete `notified`/`legacy`/`pin` kinds & `"legacy"` proof from `records/matter-event.ts` (−70) & `matter-events.ts` (−50), `matter-index.ts` json shim (−8), `whole-reads.test.ts` exemption, retiring counts→`0`, old docs/glossary. Lock exact-equality caps in `scripts/line-caps.json` + fold-import ban; add `scripts/recompute-matters.ts` (~180, reusing `matter-catch.ts`'s `screenChunks`, deleted after the final archive migration runs); verify `2026-12-09-matters-full-migration/plan.md` §5 fixes/cases; close `#2881` via `tools/close-epic.sh 2881`. | `+200 / −248` (**−48**) | `+100 / −60` (**+40**) | `no-legacy-event-kinds-parsed`, `recompute-uses-screen-chunks` |

## 3. Regression case ledger (`scripts/cases-check.ts`)

`scripts/cases-check.ts:62-79` scans `apps/server/src/**/*.test.ts` (never `scripts/`) for all 89 registered
`status: "test"` cases. Exactly **16** live solely in tests deleted by PR 1; every one is re-homed in PR 1. All
placeholder homes carry a `placeholder-case-2881` tag tracked in `scripts/retiring.json` under `#2881` so the epic
cannot close until PR 3–4 replace them with real producer tests:

| Case IDs | PR 1 home (`apps/server/src/...`) | Placeholder? | Expanded / restored in |
|---|---|---|---|
| `attention-deletion-freezes-matter`, `attention-stale-write-over-his-control`, `ending-asked-on-own-line`, `links-2-late-answer` | `memory/matters/matter-events.test.ts` | No (live fold/guard) | — |
| `attention-closure-on-stored-text`, `observer-cites-a-unit`, `observer-cites-what-it-searched`, `observer-namesake-relative` | `memory/matters/matter-events.test.ts` (`placeholder-case-2881`) | **Yes** (`retiring.json`) | PR 3 (`matter-reread.test.ts`, `matter-observer.test.ts`) |
| `attention-hidden-close-pings-again`, `attention-private-mark-stored` | `memory/matters/matter-gate-now.test.ts` | No (live gate) | — |
| `held-check-from-new-source`, `look-1-asked-before-looked` | `memory/matters/matter-delivery.test.ts` (`look-1` tagged `placeholder-case-2881`) | `look-1`: **Yes** (`retiring.json`) | PR 4 (`matter-sweep.test.ts`) |
| `conditional-promise-no-matter` | `memory/matters/matter-steps.test.ts` (`isOpenKind`) | No (live rule) | — |
| `held-matter-missed-on-arrival` | `memory/matters/matter-index.test.ts` (`placeholder-case-2881`) | **Yes** (`retiring.json`) | PR 3 (`matter-filter.test.ts`) |
| `mail-source-read-as-voice-turn` | `sources/voice-server/voice-turns.test.ts` (`parseTurnRef`) | No (live parser) | PR 3 (`matter-reread.test.ts`) |
| `night-never-screened-held` | `memory/arrival-gate.test.ts` (`placeholder-case-2881`) | **Yes** (`retiring.json`) | PR 4 (`matter-arrival.test.ts`) |
| Inline cases: `matter-versions-never-written`, `ending-check-unchanged-on-matter-now`, `matter-writer-number-check-ignores-quotes`, `matter-wait-checks-current-state`, `matter-log-*`, `undo-*retick*`, `step-ending-written-same-minute`, `done-on-a-line-of-its-day`, `quiet-step-never-looked-at` | Kept/re-homed in PR 1 (`matter-events`, `matter-controls`, `matter-gate-now`, `matter-delivery`, `matter-versions-never-written`) | No | `matter-wait-checks-current-state` expanded PR 4 (`matter-sweep.test.ts`) |
| Inline producer/eval cases: `observer-null-waits-on`, `observer-steps-owed-only`, `matter-people-refof-index`, `attention-eval-stops-only-on-decided-failure`, `matter-eval-*`, `reply-owed-admission`, `paid-invoice-closes`, `upsert-policy-hash-unchanged`, `observer-wait-only-due`, `sweep-update-on-stored-raw`, `close-after-reopen-reads-like-log` | Re-pointed directly to their owning PRs | No | PR 2a (`close-after-reopen-reads-like-log`→fold), PR 3 (observer/candidates/eval), PR 4 (sweep/wait) |

**Obsolete list (exact 5; owner yes requested):** `matter-event-legacy-adapter-reads-as-old-reader`,
`matter-event-legacy-reopen-opens-what-reads-closed`, `matter-log-carry`, `matter-delivery-notified-bytes-identical`,
`stale-next-step-old-prompt-dormant`.

## 4. 60-day recompute in the final archive migration (not a live PR 5 cutover)

Because Life is stopped, the recompute runs once inside the final archive migration driven by
`docs/plans/2026-12-10-rebuild-data-changes.md` (zero live writers, zero cutover boundary, zero duplicates):
1. **Prove cheaply first:** time 1 day-chunk → estimate cost/quota → prove on a 3-day copy & diff against
   `matter-log.pre-rebuild.jsonl` → run 60 days within quota via resumable `scripts/recompute-matters.ts` (reusing
   `matter-catch.ts`'s `screenChunks`, **deleted after the run**).
2. **Deterministic IDs (`matterIdOf`) & non-observer matters:** carry the **10 owner-opened** matters (`origin: "ask"`)
   verbatim from `matter-log.pre-rebuild.jsonl` (clean `opened` + his `step` events; closed stay closed); re-check the
   **43 code-opened** matters (`origin: "agent"`) against their raw sources, carrying only still-open valid ones as
   clean events and retiring closed/obsolete ones.
3. **Explicit drops & desk/marks state:** old `Later`, `Done`, `Drop`, and matter instruction overrides are **not
   carried** (ruling c) and are **explicitly dropped** from `corrections.jsonl` (`move-ended`/`deferred`/`matter-*` for
   pre-rebuild IDs). Of the **6 open desk matter assignments**, close the 4 desk-opened ones and re-bind/recreate the
   2 owner-opened ones onto their carried owner-opened matters. Baseline `derived/memory/matter-deliveries.json` to
   "delivered now" for all recomputed open matters so restarting Life pushes nothing en masse.

## 5. Verdict on PR #2977 & JSON line-cap ratchet

**Close PR #2977** (`+427/−320`, +107 net): half its diff maintains legacy snapshot adapters (`matter-legacy.ts`,
`matter-store.ts`, `matter-carry.ts`, `matter-eval.ts`, `matter-sweep.ts`) deleted in PR 1. Fold its clean ~150-line
derived delivery-marks core (missing file = "delivered now") into PR 1.

**One JSON cap file (`scripts/line-caps.json`, added PR 1):** read by **both** `scripts/imports.test.ts` and
`scripts/merge-pr.ts` (comparing `base` vs `merged` via `mergedTreeOf` / `git show`, parallel to
`scripts/merge-pr.ts:383-389`): `{"apps/server/src/memory/matters": 6800, "apps/server/src/records/matter-": 560,
"scripts/matter-eval.ts": 350}`. `imports.test.ts` checks `lines <= cap` during PRs 1–4 and **exact equality** (like
`CAPS` at `:460-469`) once PR 5 locks final counts; `merge-pr.ts` refuses any PR that raises a cap or removes an entry.
(`scripts/retiring.json` stays for symbol counts and `placeholder-case-2881` ratcheting to `0`.)

## 6. Behaviour questions (for the owner before PRs 1–5 change anything)

PRs 1–4 are plumbing-only: observer (`closing.ask`, `observer-sees-step-words`, admission/raw-support guards), sweep
(recheck back-off, `askLookOf`, `SWEEP_NIGHTS` cap), arrival (quiet window, `runAppointmentReads`), fold-closes
(immediate equivalent of `closeRetiredMatters`), delivery gating (`shouldInterrupt`, `snoozedUntil`, `deferredAt`),
`#2254` incoming-only watches, and fallback primary step when `steps` is empty all keep their exact behaviour. Five
places where plumbing cleanup touches a visible or stored behaviour need the owner's call:

1. **`read_matters` `ownerHoldsSince` (PR 2b, `matter-list.ts:340`, `matter-tools.ts:50`):** iOS does not read it, but
   MCP/agent callers of `read_matters` currently see `ownerHoldsSince` (while `read_matter` exposes `control` +
   `heldSince`). Should `read_matters` drop it outright, or replace it with `control` (matching `read_matter`)?
2. **`QUIET_DAYS` (7-day quiet close for step-less matters, PR 2a, `matter-steps.ts:41,396-421`):** Deleting
   `MatterReading.open` / `isGoingOn` means a matter with zero actionable steps stays `lifecycle: "open"` until the
   observer or a watch closes it. Keep the 7-day quiet auto-close in the fold/sweep, or let the observer/watch close it?
3. **Observer `benefit` and `delayCost` fields (PR 3, `matter-observer.ts:375,379`):** v11 accepts and echoes them back
   across rounds, though `MatterNow` never stored them and no UI shows them. Drop them in v12, or add them to
   `revised` / `MatterNow`?
4. **Historical `move-ended` thread rows in the final migration (§4, `docs/product.md:114`):** `docs/product.md:114`
   keeps settled Done/Dropped pages in his thread via `move-ended`. Should the final archive migration keep historical
   `move-ended` lines (dropping only pre-rebuild `deferred` Laters & `matter-*` overrides), or drop `move-ended` too?
5. **10 owner-opened & 43 code-opened matters in the final migration (§4):** Confirm whether the final archive
   migration should carry open owner-opened (`origin: "ask"`) and still-valid open code-opened (`origin: "agent"`)
   matters from `matter-log.pre-rebuild.jsonl`, or recompute strictly from 60-day raw sources alone (and whether the 5
   obsolete inline cases in §3 are approved to retire).
