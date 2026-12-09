# Matters: the full migration (finishing #2443)

Dated 9 Dec 2026, revised the same day after Gemini's plan review ("rework") and the owner's rulings. Checked against
`origin/main` at 40f002c9f (#2871). All paths are under `apps/server/src/` unless they say otherwise. Live data was
read for counts only.

The goal: one matter model, the log, read through the index, with no snapshot model left in code. Every fix made
since 6 Dec on top of the snapshot model gets redone on the log.

**Owner rulings (9 Dec 2026).** Building mode: the best end state, never shaped by migration cost. One-time
migrations and backfills of his data are allowed (tested on a copy, run by the app under the lock; his yes on the
exact counts is still asked per PR). There are no other users, so no shims for other installs. Two design calls he
left to us, decided:

- **Delivery marks leave memory.** `notified` events are Life's own record of telling him; per #2443 and the
  invariant that Life's own output never re-enters memory, they move to Life's derived state, with a one-time move of
  the existing marks (PR 7b).
- **His "next step" folds into his direction.** His next-step input becomes part of his `goal` pin's text: one pin
  kind, no separate field. The one old next-step pin is folded into its matter's direction (PR 5).

Also decided: the phone's word for "probably done" becomes `closing`, and a source's `sourceRef` becomes `ref` (PR
11); pre-7-Dec replay windows are dropped (PR 4a); PRs 13 and 14 are in the train, not optional.

## Guards this train runs under

- **It starts only after the guards PR** from `why-it-stopped-short.md` lands: the epic-close gate, the merge door
  that requires a verdict on the PR's current head, "every follow-up is an issue", the retired-symbol ratchet, and
  the reviewer reading the parent epic.
- **The epic's tracking issue** lists every PR below as a `- [ ]` box, plus the section 7 searches. It closes only
  through the epic-close gate, with every search empty.
- **The thread running the train never reviews or closes it.** Reviews and the close check come from a fresh
  reviewer of another model family.

## 1. What #2443 promised vs what is true on main

| Promise (#2443) | True on main | Evidence |
|---|---|---|
| One append-only event log is the only live store | **Done** | `appendMatterEvent` (`memory/matters/matter-events.ts`). Nothing writes `matter-versions.jsonl` since 7 Dec. |
| One matter model, not two; the adapter is deleted in E2 | **Not done** | `Matter` (`records/matter-version.ts`) is still the working shape. 30 non-test files and 33 test files import from `records/matter-version`. `matterOfNow` (`matter-legacy.ts`) rebuilds a snapshot for readers at 21 sites. |
| Writers emit narrow events, no snapshot diff | **Partial** | `appendMatter`/`appendMatters` (`matter-store.ts`) still take a whole `Matter` and diff it through `appendMatterAsEvents` (`matter-carry.ts`). Callers: the sweep, arrival, arrival-route and the offer mark. |
| Strict admission | **Partial** | The bar (`isAdmittedOf`) lives in `matter-carry.ts` on a snapshot. The 63-row replay gates were never reported (#2472, #2497). |
| Every open matter carries a watch, an owed step or a lease | **Partial** | `uncarriedOpenMattersOf` is checked only in the carry and the migration report. Direct event writers skip it. |
| Readers of open matters read the index, never the whole log | **Partial** | `projectMatterLog(` is called from 11 non-test files; `readMattersNow` (8 files), `readMattersForGateNow` (5) and `findMatter` (7) all fold the whole log. `appendMatterEvent` folds the whole log twice per event (`matter-events.ts:556-567`). `.claude/rules/memory.md` says the opposite. |
| One "is open" rule | **Not done** | Three rules: snapshot `state`/`isOpen` (`matter-state.ts`), the book's `MatterView.open` (`matterPhaseOf`, `matters.ts`), and `MatterNow.lifecycle`. `close-retired-matters.ts` (#2498) exists only to make them agree: the fold never closes a matter when its last owed step ends (`APPLY.step_ended`, `matter-events.ts:184-189`). |
| Pins in one store | **Not done** | His pins go to `corrections.jsonl` (read by `readHisPins`/`readMatterPins`), and sometimes also to the log (`pinInLog`, `host/correct-matter.ts`). The book reads only the corrections copy. |
| Delivery marks leave memory | **Not done** | E2b-2 put them into the log as `notified` events instead (80 in the live log today). PR 7b. |
| Identify by `matter_id`; drop step-ref pins and `foldedInto` chasing | **Partial** | Desk binds by `matter_id`. `foldedInto` and step-ref pins still drive the book. The anchor table remains for standing intentions. |
| Projects as context, agents as profiles, `open_matter` replaces promote | **Done** | `selectWorkerOf`, `open_matter`, #2649/#2656. |
| One watch loop | **Partial** | The loop is built. A second wake path stays (`readMatterWakeFilters`, `desk-store/matter-wake-reads.ts`, read by `desk-polls.ts` and `host/agents-now.ts`; open #2773). |
| Wire v2, legacy wire fields gone | **Partial** | v2 is in and the phone reads `lifecycle`. `read_matter` still builds `sources`/`deadline` through `matterOfNow`. `probably_done` is still on the wire. `ownerHoldsSince` is still on `read_matters` rows. |
| Migrations run once by the app | **Partial** | `migrateMatterLog` and `enrichMatterLog` run on every start and every `bun life` command (`host/migrate.ts`, open #2851). On his data both are complete. |

## 2. Why it stopped short, and the rule that stops it next time

The plan was built bottom-up: storage first, readers later. When E2 (#2491) found the events too thin for the
readers, the next two PRs took the shortest path. E2b-1 (#2493) made every reader fold the log and convert back to
the old `Matter`. E2b-2 (#2494) kept the snapshot writers and diffed their output into events. That turned "storage
moved" into "migration done". All 12 PRs merged in about five hours on one day. The close comment named "two tiny
leftovers", and no issue tracked the rest. Every later fix then built on the shape that was in front of it: the
snapshot. The full post-mortem is `why-it-stopped-short.md`.

**The rule:** a migration is not done while any old-model symbol exists in code. The ratchet lands **first** (with the guards,
#2891): `scripts/retiring.json` keeps one count per search below, and the check fails when a count differs from its max.
Each PR lowers the maxes in the same diff. The last PR brings every max to zero and closes the tracking issue through
`tools/close-epic.sh`.

## 3. The whole extent

Counts are from `rg` on `apps/server/src`, `scripts` and `apps/voice` at 40f002c9f. "Hits" counts every line,
tests included.

| Symbol | Files (non-test) | Hits |
|---|---|---|
| imports from `records/matter-version` | 63 (30) | 64 |
| `appendMatterAsEvents` | 4 (3) | 12 |
| `appendMatter(` / `appendMatters(` | 6 (4) | 11 |
| `matterOfNow` | 7 (6) | 21 |
| `matterNowOfLegacy` | 7 (6) | 17 |
| `projectMatterLog(` | 25 (11) | 47 |
| `readMattersNow(` | 20 (8) | 45 |
| `readMattersForGateNow(` | 7 (5) | 11 |
| `findMatter(` | 16 (7) | 54 |
| `isOpen(` (snapshot) | 7 (7) | 12 |
| `matterPhaseOf` | 5 (4) | 7 |
| `readHisPins` / `readMatterPins` | 4 (2) | 15 |
| `markOffered*` | 11 (6) | 26 |
| `migrateMatterLog` / `enrichMatterLog` | 6 (4) | 19 |
| `seedMatters(` (test helper) | 25 (2) | 75 |
| `probably_done` / `probablyDone` | 15 (8) | 33 |
| `MatterView` (the book's type, kept: section 4) | 27 (21) | - |

For comparison, the new readers: `readOpenMattersIndexed(` 14 files, `readMatterByIdIndexed(` 4 files.

Old-model files and their sizes: `matter-carry.ts` 573 lines, `matter-legacy.ts` 271, `matter-state.ts` 613,
`matter-store.ts` 429, `records/matter-version.ts` 308, `close-retired-matters.ts` 166, `host/matter-log-move.ts` 133,
`scripts/replay-matters-migrate.ts` 800. That is about 3,300 lines, most of which should go.

### Inventory by layer

**Types.** `records/matter-version.ts`: `Matter`, `StoredMatterState`, `StoredMatterWait`, `MatterStep`,
`MatterSource`, `MatterUpsert`/`MatterResolve` (the observer's output), `MatterControl`, `writtenLinesOf`,
`loneStepKeyOf`. `records/matter-event.ts` imports its enums from this file, so the live record depends on the old one.
`MatterSource` is still used as a watch match's type in `host/matter-waits.ts:30` and in `decision-problems.ts`.
`memory/find-refs.ts:36` declares a local `type Matter` alias for the book's entry. `MatterNow` still carries
`legacy` (the versions line it came from) and `notified` (a delivery mark).

**Writers.** `appendMatter`, `appendMatters` (with a `shift` rev hack), `markOffered`, `markOfferedForInbox`,
`withNextLook`, `applyUpsert`, `applyResolve`. All of them build a snapshot, then call `appendMatterAsEvents`. A
second log writer, `appendCarriedEvents` (`matter-events.ts`), skips `appendMatterEvent`'s evidence and admission checks
(callers in `matter-carry.ts`). `appendMatterEvent` itself reads and folds the whole log twice per event. Stale
checks call `findMatter`, which folds the whole log twice per write. Callers: `matter-sweep.ts`, `matter-arrival.ts`,
`desk/wakes/arrival-route.ts`, `matter-store.ts`. `notified` events are written by `markOffered*` (callers
`host/watch.ts:500`, `host/nightly.ts:298`, `arrival-route.ts:312`, `matter-eval.ts`) and by his Later
(`eventsOfControl`'s `defer`, `matter-controls.ts:89`).

**Bridges.** `matter-carry.ts` (the diff, the migration carry, the admission bar, `pinOfCorrection`, `watchOfWait`).
`matter-legacy.ts` (`matterOfNow` makes up `endingAskedAt`, `state: offered`, `rev`, a zero policy hash;
`matterNowOfLegacy`; `legacyLifecycleOf`).

**Readers that fold the whole log.** `readMattersNow`, `readMattersForGateNow` (folds three times), `findMatter`, and
direct `projectMatterLog` calls in `desk/door/open-matter.ts`, `desk/wakes/matter-net.ts`, `close-retired-matters.ts`,
`matter-folds.ts` (`readMatterNow`), `matter-controls.ts` (`projectedOf`, used by `recordMatterControl`,
`endMatterSteps` and `restoreMatterBefore`). Callers include
`memory/extract.ts`, `memory/rule-matches.ts`, `memory/deletion-targets.ts`, `memory/decisions/decisions.ts`,
`desk/decisions/gate.ts`, `desk/assignments/first-turns.ts`, `desk/t3/coding-worktree.ts`, the sweep, arrival and catch.
The index's own `readMatterByIdIndexed` also folds the whole log for a closed matter. Outside `projectMatterLog`:
`acceptedEventsOf` (`matter-controls.ts`) folds the whole log on every Undo check (`life-thread.ts` calls it per read),
and `matter-carry.ts` reads it whole too. `readMatterNow` (`matter-folds.ts`, a whole-log fold for merges) has callers
in 13 files: `t3-thread.ts`, `hand-back.ts`, `main-session-handed-work.ts`, `spending-stop.ts`, `arrival-route.ts`,
`agent-questions.ts`, `decision-after-answer.ts`, `instructions.ts`, `instructions-view.ts`, `matter-direct.ts`,
`matter-list.ts`, `matters.ts`, `scripts/replay.ts`.

**Snapshot helpers.** `matter-state.ts`: `isOpen`, `isEveryStepEnded`, `hisCloseOf`, `recheckOf`, `primaryOfMatter`,
`sourceVersionsOf`, `upsertKeepingOf`, `sourcesCheckedOf`, `verifySources`. `matter-carry.ts`: `isAdmittedOf`,
`watchOfWait`. `matter-controls.ts`: `reopenMatterVersion`, `restoreMatterBefore`, `stepIdOf` (the legacy ref mapping
that `endStepsOnRecords` uses for his to-do ticks and `outdated`), `endMatterSteps` (`:246-281`, called from
`correct-matter.ts:301`: returns a snapshot and writes its own close). `recordMatterControl` returns a snapshot
(`matterOfNow(after)`), read by `answer-decision.ts` (Later's default via `recheckOf`), `rule-matches.ts`,
`decision-after-answer.ts` and others. `subjectOfMatter` (`matter-filter.ts`) and `sourceVersionsOf` hash snapshot
fields: changing them re-reads matters over 14 days.

**Observer I/O and decisions.** `matterViewOf` (`matter-observer.ts`) sends the model `state`, `endingAskedAt`,
`benefit`, `delayCost`, `wait`, `closedAt`, `primarySource`; the v11 prompt asks for `upserts`/`resolves` with
`ending_unconfirmed`. The `ending` decision kind (`decisions.ts`, `decision-context.ts`) needs `endingAskedAt`, which
`matterOfNow` makes up for every closing matter; the `closing` event has no ask field.

**"Is open" checks.** Snapshot `state`: `isOpen`/`isWatched` plus hand-written copies in `rule-matches.ts`,
`matter-observer.ts`, `matter-filter.ts`, `matter-sweep.ts`, `matter-eval.ts`, `matters.ts`, `extract.ts`,
`decisions.ts`. Book: `MatterView.open` read in `matters.ts`, `matter-steps.ts`, `matter-list.ts`,
`matter-situations.ts`, `correct-matter.ts`, `life-thread.ts`, `nightly.ts`, `icon-picks.ts`, `project-situations.ts`,
`read-open-items.ts`, `your-move.ts`, `spending-stop.ts`, `close-retired-matters.ts`. Log: inline `lifecycle`
comparisons at 25 sites in 11 files (`host/matter-waits.ts:114` among them), some testing `mergedInto`, some not.
`matter-net.ts` keeps two outcome functions.

**Pins.** `readHisPins` (`matters.ts`) folds `matter-direction` (goal and next step), `matter-important`,
`matter-icon`, `matter-project`, `deferred` and `matter-reopened` corrections. `pinInLog` writes a second copy in
`correct-matter.ts` only. `saveGoal` (`host/change-registered-agent.ts`) and edit-goal
(`memory/decisions/answer-decision.ts`) write the correction only. `move-ended` corrections (`move-ended.ts`) hold his
Done/Drop and Undo state. `new-matter-dismissed` corrections (`readDismissedMatterPins`) are one more store.

**Migrations.** `migrateMatterLog`, `enrichMatterLog`, `unreadMatterIdsOf` (parse the whole versions file each start),
`migrateMatterNames` and `migrateStepKinds` (still create or rewrite `matter-versions.jsonl`), `migrateIconPicks`,
`host/matter-log-move.ts`, `carryLegacyMatters`/`carryLegacyMarks`, the replay hooks in `scripts/replay-upgrade.ts`,
and `scripts/replay-matters-migrate.ts` (past its own deletion date). Deletion previews still read the whole versions
file (`matterShownLayers`, `keptMatterVersionsOf`, `matterDeletionLayers` in `matter-store.ts`;
`delete-from-memory.ts`; `deletions.ts` `shownKeyOf.matterVersion`). `scripts/replay-upgrade.ts` also rewrites the
versions file (`rewriteLines`). `scripts/imports.test.ts` exempts `matter-log-move.ts`.

**Wire and phone.** `host/matter-talk-read.ts` builds `sources`, `deadline` and `unknowns` through `matterOfNow`
(snapshot `sourceRef` shape). `probably_done` is in `matter-list.ts`, `matter-steps.ts`, `host/http/tools/matter-tools.ts`,
iOS `MatterStatus.probablyDone` (`apps/voice/apps/ios/Kit/Sources/LifeConnector/Models/Matter.swift`) and
`apps/voice/fixtures/wire/life/read_matters_closed.json`. No Android or Mac code reads it. iOS reads the snapshot
`sourceRef` (a required field) in `Matter.swift`, `MatterComponents.swift`, `CatalogAdditionalSamples.swift`,
`ModelsTests.swift`. `MatterStatus` is `UnknownTolerant`: an unknown word decodes as `.unknown`.

**Tests and fixtures.** About 45 test files. `seedMatters` (`test-data/test-matters.ts`) seeds every test matter
through the migration carry, so tests exercise the legacy path, not the live writers. `test-desk.ts`,
`decisions-test-inputs.ts` and `mcp-phone-reads-fixture.ts` build snapshots. `scripts/matter-fixtures/*.json` (8 eval
fixtures, 5 with snapshot `rev`/`state`) are parsed as `Matter` by `matter-eval.ts`.

**Docs and prompts.** `docs/glossary.md` ("matter carry", "matter version", "ending unconfirmed"),
`.claude/rules/memory.md` (the `matter-log.jsonl` paragraph), `.claude/rules/derived.md` (the new marks file),
`docs/SCHEMA.md`, `docs/architecture.md`, `docs/helpers.md`, `docs/tasks.md`, `docs/operations.md`,
`.claude/rules/desk.md` (`ownerHoldsSince`), and glossary rows "matter wait", "owner hold", "matter reopened",
"important mark", "matter fold", "decision kind", "matter status", "matter phase", "matter state", "matter goal",
"next step". The observer prompt (`prompts/memory-matter-observer.v11.md`) shows matters as snapshots and asks for
upsert and resolve.

## 4. Target end state

- **One store:** `memory/matter-log.jsonl`, written only by `appendMatterEvents` (`appendMatterEvent` is its batch of
  one), which runs the evidence, admission and carried checks and folds once per batch, from the index's fold state,
  never the whole log per event. `appendCarriedEvents` (which skips the checks) is gone.
- **One model, one view of it:** `MatterNow` is the log's fold. The book's `MatterView` stays as its one pure
  projection: a `MatterNow` with its steps as the records read now (`projectMatter`), no `open` field, no snapshot
  field, named in the glossary ("matter view"). Its 21 non-test importers keep the type. No `Matter`, no local alias
  of it (`find-refs.ts`).
- **One "is open" rule:** `isOpenMatter(m)` and `isClosingMatter(m)` next to the fold in `matter-events.ts`. Nothing
  else compares `lifecycle`, `state` or `.open` (the index included: it calls them).
- **One reader per question, through `matter-index.ts`:** open matters (`readOpenMattersIndexed`), one matter by id,
  closed included (`readMatterByIdIndexed`, never a fold), the merge map (`readMergedInto`, replacing
  `readMatterNow`), a by-key lookup for `open_matter`, and one matter's accepted events and revision (for Undo and
  staleness). Only the fold itself (`matter-events.ts`), the index rebuild and the one-shot store step may call
  `readMatterLog`, `foldMatterEvents`, `projectMatterEvents`, `emptyMatterFold` or `projectMatterLog`.
- **Writers emit narrow events.** The observer's validated output maps to `opened`, `revised`, `step`, `step_ended`,
  `closing`, `closed` where it is parsed. Admission and the "carried" check run in the writer for events `by` life or
  code only, never refusing his own; the lease reader is passed in by the host/desk caller (memory may not import
  `desk-store/`). Staleness checks the revision read from the index.
- **The fold closes.** Each ending's own writer writes its `step_ended` when it happens, citing a raw ref (section 6,
  PR 9). When a matter's last owed step ends, the fold closes it (`dropped` when every ending was a Drop), or moves it
  to closing through a `closing` event when an ending rests on a link alone (never a `step_ended`), under the same rules as a written close: never on the raising line
  alone, never past his reopen without a newer raw ref, never on a ref he rejected. `closeRetiredMatters` is gone;
  `closeJunkedMatters` stays, in `close-junked-matters.ts`.
- **Pins only in the log** (`pin` and `control` events, `dismissed` included). His direction is one `goal` pin: his
  next-step words go into its text; no owner `nextStep` field. Correction kinds for matters become doors that write
  events. Two correction stores stay because they are not matter stores: `deferred` (his Later on any card, `home`
  included, read through a reader that leaves `matters.ts`) and `move-ended` (his answer to a card: the thread's
  settled row and its words, blanked by deletions), with its `matterRev` coupling removed.
- **Delivery marks in derived state:** `derived/memory/matter-deliveries.json` (one writer, `recordMatterDelivered`;
  state, not rebuildable, listed in `.claude/rules/derived.md`). A mark older than the matter's last reopen
  (`MatterNow.reopenedAt`) counts as none. The log's old `notified` lines stay parsed, applied as no-ops.
- **Step identity:** a step is found by any of its `refs` through one lookup next to the fold (`stepOfRef`); the phone
  keeps keying steps by ref. No legacy ref mapping.
- **`matter-versions.jsonl`** stays on disk as history; nothing reads it. A replay window starting before 7 Dec 2026
  is refused, saying why. The log's 102 `legacy` lines stay parsed, applied as no-ops; `MatterNow.legacy` is gone.
- **Deleted:** `matter-carry.ts`, `matter-legacy.ts`, `matter-store.ts`, `Matter` and every other snapshot type and
  helper (section 7 lists them), `host/matter-log-move.ts`, `scripts/replay-matters-migrate.ts`, both startup
  migrations, `carryLegacyMatters`/`carryLegacyMarks`, `matterPhaseOf`'s open rule, `readHisPins`, `pinInLog`,
  `pinOfCorrection`, `readMatterWakeFilters`, `closeRetiredMatters`.
- **The wire** reads `MatterNow` only: a closing matter's status is `closing`, a source's ref is `ref`; server and
  phone change in one PR, no dual decoder.
- **The observer** sees `MatterNow` and returns events (PR 13, required). Between PR 8 and PR 13 its input and output
  shape lives in `memory/matters/observer-wire.ts`, held by the ratchet like any old symbol and deleted by PR 13. The
  ban (PR 15) has no exception.

## 5. Fixes built on the old model since 6 Dec

"Subsumed" means the migration PR named redoes it. "Own work" means it needs a change of its own inside that PR,
with its own regression case. "Data" means stored data needs a one-time repair. "Keep" means a behaviour and its test
the PRs named must not change.

| Fix | Where it lives | What it relied on | Redoing it right | Kind | PR |
|---|---|---|---|---|---|
| #2398 one phase rule; quiet matters back off (6 Dec) | `matter-state.ts` (`recheckOf`, `withNextLook`), `matters.ts` (`matterPhaseOf`) | snapshot `nextLook`, book phase | Back-off computed on `MatterNow.nextLook` and written as a narrow event; phase from `isOpenMatter`/`isClosingMatter` | Own work (case `quiet-matter-backs-off`) | 8, 10 |
| #2472 admission and candidate ranking | `matter-candidates.ts` | `Matter[]`, `isWatched` | Rank `MatterNow[]` from the index | Subsumed | 7 |
| #2475 `open_matter`, coding worktree | `desk/door/open-matter.ts`, `desk/t3/coding-worktree.ts` | whole-log fold, `findMatter` | Index by-key and by-id reads | Subsumed | 3b |
| #2476 index leftover | `matter-index.ts` | fold for closed by-id | Closed matters kept in the index | Own work | 2 |
| #2478, #2487 Undo of Done/Drop | `host/correct-matter.ts`, `move-ended.ts`, `matter-controls.ts` | `move-ended` `matterRev`, `matter-reopened` | Undo checked against log event ids; `move-ended` kept as his card record | Own work | 6 |
| #2483 controls through the log | `matter-controls.ts`, `host/matter-talk-read.ts` | controls return `Matter`; wire via `matterOfNow` | Return `{isWritten, now: MatterNow}`; wire from `MatterNow` | Subsumed | 6, 11 |
| #2489 matter-net | `desk/wakes/matter-net.ts` | fold plus book fallback | Index and merge map only; an assignment whose matter is missing closes with an explicit outcome | Own work (case `assignment-on-missing-matter-closes`) | 3b |
| #2493/#2494 the readers and writers themselves | `matter-store.ts` | the snapshot | This whole plan | Subsumed | 3 to 12 |
| #2497 replay hooks | `scripts/replay-upgrade.ts` | the migrations | Deleted; replay refuses a window before 7 Dec | Subsumed | 4a |
| #2498 closes decided by the book | `close-retired-matters.ts`, `host/nightly.ts` | `MatterView.open` vs `lifecycle` | Step endings written by every ending's writer citing a raw ref; the fold closes | Own work + data | 9, 10 |
| #2505 preferences touched the gate | `memory/your-move.ts`, `matter-delivery.ts` | `Matter`, `isOpen` | `moveGateNow`, `shouldInterrupt` on `MatterNow` | Subsumed | 7 |
| #2506 offer/impact overrides | `matter-delivery.ts` (`Gated`, `withOverridesOf`) | 9 snapshot fields | `Gated` is a `Pick<MatterNow>` plus the delivery mark | Own work (keep its case) | 7, 7b |
| e76d7fb5c people folded one by one | `matter-state.ts` (`resolveMatterPeople`) | snapshot | Same rule on `MatterNow` people | Subsumed | 8 |
| #2508 standing watches | `matter-carry.ts` (`watchOfWait`) | helper in the carry | Move helper to the watch module | Subsumed | 5 |
| #2519 direct handling | `matter-direct.ts`, `host/matter-waits.ts` | `subjectOfMatterNow` back to snapshot shape, merge fold | `subjectOfMatter` takes `MatterNow` (hash proved identical); merges from the index | Subsumed | 3a, 5, 7 |
| #2573 out mode on handed-out work | `matter-list.ts` (`readIsOutMatter`) | `matterOfNow` before `isOutOf` | `isOutOf` on `MatterNow` | Subsumed | 3a |
| #2575 a made-up step's speaker | `matters.ts` (`projectMatter`) | snapshot steps | Same rule on `MatterNow` steps; case `made-up-step-has-no-owner-speaker` re-pointed | Own work | 10 |
| #2589 junked mail closes a matter (8 Dec) | `close-retired-matters.ts` (`closeJunkedMatters`), `matter-talk-read.ts` (`why: junked`) | inline `lifecycle !==`, the shared file | Moves to `close-junked-matters.ts`, open check through `isOpenMatter(m) || isClosingMatter(m)` (today's `lifecycle !== "closed"` and not merged); wire field kept; case `junked-mail-closes-matter` kept | Subsumed | 10, 11 |
| #2685 per-chat direct wakes | `host/matter-waits.ts`, `deletion-targets.ts` | `MatterSource`, `readMattersNow`, merge fold | `RawRef`; index reads | Subsumed | 3a, 5 |
| #2701, #2715 Undo while to-dos unchanged | `matter-controls.ts` (`isLogBack`, `isStoreBack`, `acceptedEventsOf`) | rev count, whole-log fold per check | Event-id check on the index's per-matter events | Own work | 6 |
| #2717, #2792, #2871 book reads | `matters.ts` | book from snapshots | Carry over once the book reads `MatterNow` | Subsumed | 10 |
| #2761 instructions over matters | `memory/instructions.ts`, `instructions-view.ts`, `matter-catch.ts` | merge fold | `readMergedInto` | Subsumed | 3a |
| #2773 merged matter's wake dropped for a tick (open) | `desk/wakes/desk-polls.ts` | raw `matter_id` vs merged | Polls resolve through `readMergedInto` | Own work (case from the issue) | 3b |
| #2795 icon picks | `host/migrate.ts` (`migrateIconPicks`) | his icon as a correction | His icon as a log pin; migration removed after it ran | Subsumed | 4a, 5 |
| #2801 burndown | `matter-filter.ts` (`matterChatOf`), Later Undo | `Pick<Matter>`, `deferred` corrections | `MatterNow`; a matter's Later is a `control: defer`; card Laters stay `deferred` | Subsumed | 5, 7 |
| #2842 goal on start (babysitter 4) | `host/change-registered-agent.ts`, `held-matters.ts`, `matter-list.ts` | goal as a correction only; `MatterView` | Goal is a log `pin`; worker selection on `MatterNow` | Own work + data | 5 |
| #2254 "Wake Agents on Owner Messages" (`bdddd03f`, 5 Dec) | `host/matter-waits.ts:118-120` | a watch omitting `from_me` matches incoming only (`from_me: false` default) | Behaviour unchanged when the type moves to `RawRef`, when writers move, and when the wake paths become one; test "a matter watch omitting `from_me` stays incoming-only…" (`host/matter-waits.test.ts:87`) kept | Keep | 5, 8, 14 |
| "Life Agent System Parity Audit" (`b78757eb`, #2582) | `bun life ask` | no matter model | Nothing | None | - |
| "Life agents evening scorecard" runs | its scheduled prompt (T3) | the wire, read-only | PR 11 reads its prompt and confirms it names no removed wire field (`ownerHoldsSince`, `probably_done`, `sourceRef`); if it does, the prompt is updated in the same PR | Check | 11 |
| Babysitter 1 (#2550, instructions) | `memory/who.ts`, instructions | already log-native | Nothing; its `isOutOf` use is covered by #2573's redo | None | - |
| Babysitter 2 (unfinished #2553) | branch only | - | If resumed, resolve mode from `MatterNow` | None now | - |
| Babysitter 3 (#2600, #2608, #2711) | mail, cards, push | no matter model | Nothing | None | - |
| Fix 3A (54 closes, 6 Dec; 53 re-closed, 1 left out: a model's done close citing only its raising line) | old stores, then moved by `migrateMatterLog` | the carry | Check each of the 53 is closed or merged in the log before the migration code goes; if any is not, an owner-gated repair in PR 4a, proved on a copy | Data check | 4a |

**Count:** 25 fixes to redo (excluding the "none" rows, the umbrella #2493/#2494 row, the #2254 keep, the scorecard
check and the Fix 3A check). 15 are subsumed by a migration PR. 10 need their own work: #2398, #2476, #2478/#2487,
#2489, #2498, #2506, #2575, #2701/#2715, #2773 (still open), #2842. Data repairs: #2842's pins (with the folded
next-step pin), #2498's step endings, and the delivery marks' move (PR 7b), plus one data check (Fix 3A).

## 6. The PR sequence

18 PRs: 1, 2, 3a, 3b, 4a, 4b, 5, 6, 7, 7b, 8, 9, 10, 11, 12, 13, 14, 15 (was 19: the old 4c is gone, the old 11a
and 11b are one PR 11, 7b is new). Every PR follows golden-rule, lowers the ratchet ceilings in its diff, and passes
`bun run check`. "Proof on a copy" means `LIFE_OWNER_DATA_DIR` pointed at a copy of his data, with a before/after
diff of the index (open, closing and closed ids, steps, pins) that must be empty unless the PR says what changes.
Regression case ids are proposals.

**Data repairs** (PRs 4a if needed, 5, 7b, 10, 14 if needed): each runs through `onMemoryOnce` under the lock, but its
`isDue` is a done marker check that costs nothing at start (no read of corrections or the log). His yes on the exact
counts is recorded in the PR before merge, because main auto-releases within minutes. The backup is the data repo's
before-commit. The next PR deletes the repair and lowers its ratchet ceiling.

| # | Goal | Exact deletes | Main files | Net lines | Track | Proof | Stored data | Unblocks |
|---|---|---|---|---|---|---|---|---|
| 1 | Ratchet first; make the rules true | none | the ratchet is `scripts/retiring.json` (section 7's searches with today's counts, checked by `scripts/retiring.test.ts`; landed with the guards), `.claude/rules/memory.md`, this plan | +60 | Default | every retiring entry's count equals its max on main; a new `matterOfNow` call fails the check | No | everything |
| 2 | Index answers every read; one open rule | the fold inside `readMatterByIdIndexed` | `matter-index.ts` (closed matters' last state and their holds, merge map, by-key lookup, per-matter accepted event ids and revision; bump `INDEX_VERSION`; its own `lifecycle` compares go through the new predicates), `matter-events.ts` (`isOpenMatter`, `isClosingMatter`, `stepOfRef`) | +120 | Default | index rebuilt on a copy equals a full fold, id by id, holds included; cost at 10 years measured; case `matter-by-id-never-folds` | No (derived index rebuilds) | 3a, 3b, 6 |
| 3a | memory/ readers onto the index | `readMatterNow` (renamed `readMergedInto`, so every caller changes), `readMattersNow`/`findMatter` uses in these files, inline `lifecycle` compares | `matter-folds.ts`, `matter-list.ts` (`readIsOutMatter`), `matter-direct.ts`, `matters.ts` (its `readMatterNow` uses), `instructions.ts`, `instructions-view.ts`, `matter-catch.ts`, `extract.ts`, `rule-matches.ts`, `deletion-targets.ts`, `decisions/agent-questions.ts`, `decisions/decision-after-answer.ts`, `scripts/replay.ts` | -120 | **Strict** (`agent-questions.ts`) | same index diff; cases of #2573, #2685, #2761 still pass; case `one-open-rule-everywhere` | No | 7 |
| 3b | desk/ readers onto the index | `endOutcomeOf`, matter-net's book fallback, whole-log folds in `open-matter.ts` | `open-matter.ts`, `matter-net.ts`, `coding-worktree.ts`, `first-turns.ts`, `gate.ts`, `t3-thread.ts`, `hand-back.ts`, `main-session-handed-work.ts`, `spending-stop.ts`, `arrival-route.ts` (reads), `desk-polls.ts` (#2773) | -80 | **Strict** (desk/, plan review) | on a copy, list open assignments whose `matter_id` is missing or merged (critic counted 7 open with a matter, 1 missing): merged ones follow the merge map, missing ones close with an explicit outcome; cases `assignment-on-missing-matter-closes`, #2773's | No | 14 |
| 4a | Migrations and the replay carry deleted | `migrateMatterLog`, `enrichMatterLog`, `unreadMatterIdsOf`, the versions parts of `migrateMatterNames`/`migrateStepKinds`, `migrateIconPicks`, `host/matter-log-move.ts` (and its `scripts/imports.test.ts` exemption), `carryLegacyMatters`, `carryLegacyMarks`, the replay hooks in `scripts/replay-upgrade.ts` (`rewriteLines` on the versions file included), `scripts/replay-matters-migrate.ts`. No start fence | `host/migrate.ts`, `matter-carry.ts`, `scripts/replay-upgrade.ts`, `scripts/replay.ts` (refuses a window starting before 7 Dec 2026, saying why) | -1,900 | **Strict** (migrations) | a start on a copy of his data and on a fresh `init` reads no versions file and runs no matter migration; Fix 3A's ids closed or merged in the log (53 re-closed; the one model `done` citing only its raising line stays out, as before); closes #2851; case `start-never-reads-matter-versions` | Only if Fix 3A fails: an owner-gated repair | 4b |
| 4b | Deletion preview without versions | `matterDeletionLayers`, `matterShownLayers`, `keptMatterVersionsOf`, `readMatters`, `withoutDroppedOf`, `isMatterVersionDeleted`, writers of `shownKeyOf.matterVersion` (parsing stays) | `matter-store.ts`, `delete-from-memory.ts`, `deletions.ts` | -300 | **Strict** (deletion path) | the deletion preview on a copy, for a sample of refs, equals today's minus the version keys; case `deletion-preview-reads-matter-log` | No. Old `keptMatterVersions` fields stay parseable, unread | 12 |
| 5 | Pins in one store; his direction is one pin | `readHisPins`, `readMatterPins`, `pinnedOf`, `PINNED`/`*Pin`, `pinInLog`, `pinOfCorrection`, `readLaterPins`, `readDismissedMatterPins` (becomes a log `control: dismissed`), the `matter-*` correction writers, the matter copy of `deferred`, his owner `nextStep` (`ByWhom<NextStep>`: his next-step words go into his `goal` pin's text) | `matters.ts`, `matter-steps.ts`, `records/matter.ts`, `records/matter-event.ts` (`dismissed` control), `correct-matter.ts`, `change-registered-agent.ts`, `answer-decision.ts`, `memory-files.ts`, `matter-list.ts`, `decisions.ts`, `host/life-thread.ts`, `later-home.ts` (reads card Laters through the moved reader, `deferredHome` kept), `host/matter-waits.ts` (`MatterSource` import at :30 becomes `RawRef`; the inline `lifecycle !== "open"` at :114 becomes `isOpenMatter`; the `from_me: false` default kept); `readLaterUntil`/`laterKeyOf`/`laterMatterOf` move to a card-Later reader outside `matters.ts`; move `watchOfWait` to the watch module | -250 | **Strict** (memory writers) | the repair is computed with the book's own resolution (`directionsOf`, `importantIdsOf`, `chosenIconsOf`, `chosenProjectsOf`, step and successor mapping), diffed against the log's pins for every kind; first check every matter Later already has its `control: defer`; #2842's goal tests re-pointed; #2254's test kept; cases `goal-pin-reaches-merged-target` (#2790), `next-step-words-fold-into-goal-pin` | **Yes**: missing pins of every kind appended (critic's live count: 1 goal by step mapping, 2 important; exact counts in the PR), the one old next-step pin folded into its matter's goal pin through the same successor mapping, plus `dismissed` controls; pins that reach no log matter (critic: 8 directions; the next-step pin too if its matter reaches none) listed as retired | 6, 10 |
| 6 | His controls and Undo on `MatterNow` | `eventsOfControl(current: Matter)`, `stepIdOf`'s legacy mapping (replaced by `stepOfRef`), `reopenMatterVersion`, `restoreMatterBefore`, `projectedOf` (its three callers in `matter-controls.ts` read `readMatterByIdIndexed`), `acceptedEventsOf`'s whole-log fold, `isLogBack`'s rev count, the `matter-reopened` writer, `move-ended`'s `matterRev`; `recordMatterControl` and `endMatterSteps` return `{isWritten, now: MatterNow}` only | `matter-controls.ts` (`reopenMatter`, `restoreMatter`, `endMatterSteps`), `correct-matter.ts` (its `endMatterSteps` call at :301), `change-todo-item.ts`, `move-ended.ts` (kept, slimmer), `answer-decision.ts` (Later's default from `MatterNow.nextLook`), `rule-matches.ts`, `decision-after-answer.ts`, `answered-himself.ts`, `hand-edit.ts`, `t3-thread.ts`, `matter-sweep.ts` | -200 | **Strict** | Undo cases of #2478, #2701, #2715 kept; thread settled rows and their deletion blanking unchanged on a copy; an Undo with no log revision is refused; case `undo-reads-log-event-ids` | No. Old `move-ended` lines stay read for the thread | 12 |
| 7 | Gate, delivery and decisions read `MatterNow` | `readMattersForGateNow`, snapshot `matterGateOf`, the gate's own `isOpen`/`isWatched` uses | `matter-delivery.ts`, `matters.ts` (`matterGatesOf`), `your-move.ts`, `decisions.ts` (the `ending` kind reads `closing` events' new `ask` field; old `closing` events without it read as asked, today's behaviour), `decision-context.ts`, `decision-problems.ts`, `records/matter-event.ts` (`closing.ask`), `arrival-route.ts` (gating), `matter-list.ts` (`readHandOutMatters`), `matter-candidates.ts`, `matter-filter.ts` (`MatterNow` callers routed through `subjectOfMatterNow`; PR 8 then deletes the snapshot `subjectOfMatter` and renames `subjectOfMatterNow` to `subjectOfMatter`); hidden closures on `MatterNow` | -150 | **Strict** (desk/, decisions) | on a copy, a night's push and inbox picks match today's; every open matter's `policyHash` and `sourceVersionsOf` byte-identical before and after (else stop: section 8, item 3); #2506 overrides case kept; cases `gate-reads-matter-now`, `ending-check-asks-only-when-asked` | No | 7b |
| 7b | Delivery marks leave memory | `markOffered`, `markOfferedForInbox`, every `notified` writer (`matter-controls.ts:89`'s Later baseline included), `MatterNow.notified`, `APPLY.notified` (a no-op; the kind stays parsed; its clearing of `snoozedUntil` and `deferredAt` moves to the gate: `matterGateOf` and `shouldInterrupt` compare both against the matter's delivery mark, `deferredAt` active only while there is no mark or it is not older than `deferredAt`, an expired `snoozedUntil` re-interrupts only while there is no mark or it is older than `snoozedUntil`) | `matter-delivery.ts` (`recordMatterDelivered`, `readMatterDeliveries`), `derived/memory/matter-deliveries.json` (new), `records/matter-event.ts` (`MatterNow.reopenedAt`), `matter-events.ts`, `matter-index.ts` (bump `INDEX_VERSION`), `matter-controls.ts` (Later writes his baseline mark), `host/watch.ts`, `host/nightly.ts`, `arrival-route.ts`, `matter-eval.ts`, `host/migrate.ts` (the one-time move), `.claude/rules/derived.md`, `.claude/rules/memory.md`, `docs/glossary.md` ("delivery mark") | -60 | **Strict** (memory writers, desk/) | on a copy: the moved marks equal each matter's latest `notified` since its last reopen; a night's push and inbox picks equal PR 7's; nothing re-pushes; a snoozed or Later matter re-pushes once and only once after its time; cases `delivery-mark-outside-memory`, `snooze-and-later-consumed-by-mark` | **Yes**: each matter's latest `notified` since its last reopen moved to the marks file (80 `notified` lines in the log today; exact count of marks in the PR) | 8 |
| 8 | Model writers emit events; one fold per batch | `appendMatter`, `appendMatters`, `appendMatterAsEvents`, `appendCarriedEvents` (replaced by `appendMatterEvents`, same checks; its `INSTANTS_AT` entry goes), `appendMatterEvent`'s two whole-log folds per event (it becomes a batch of one: one read of the index's fold state, the batch checked in order against the running fold), `legacyEventsOf`, `withNextLook`, `applyUpsert`/`applyResolve` as snapshot builders, `isAdmittedOf` on a snapshot, `isOpen`, `isWatched`, the snapshot helpers of `matter-state.ts` (`isEveryStepEnded`, `hisCloseOf`, `recheckOf`, `primaryOfMatter`, `sourceVersionsOf` on snapshots, `upsertKeepingOf`, `sourcesCheckedOf`, `verifySources`), the rest of `matter-carry.ts` | `matter-observer.ts` (output mapped to events at parse; I/O shape moved to `observer-wire.ts`, on the ratchet until PR 13), `observer-wire.ts` (new), `matter-state.ts` (event builders only), `matter-sweep.ts`, `matter-arrival.ts`, `matter-catch.ts`, `arrival-route.ts`, `matter-reread.ts`, `matter-support.ts`, `matter-observer-readers.ts`, `matter-eval.ts`, `scripts/matter-fixtures/*.json` (as events), `matter-events.ts` (admission and carried check for `by` life/code, lease reader passed in), `host/nightly.ts` | -700 | **Strict** (memory writers) | a recording harness captures the observer's and sweep's parsed output for 3 nights on a copy through the old writers, then feeds it to the new ones: same events and order (ids match on a measured copy, where `newId` is deterministic); the observer's rendered input diffed field by field, naming each field that drops (those `matterOfNow` makes up: `endingAskedAt`, `rev`, zero policy hash; and `benefit`/`delayCost`/`wait`, absent from `MatterNow`); a 50-event batch reads the log once; #2254's test kept; `scripts/eval-matters.ts` passes; cases `observer-writes-events`, `carried-check-on-every-write`, `owner-event-never-refused`, `quiet-matter-backs-off` (#2398), `batch-folds-once` | No | 9, 13 |
| 9 | Every step ending written at its source, citing a raw ref | none (adds writers) | writers of `step_ended`, each citing a raw ref, never an `obs_…` alone (`observation` is in `DERIVED_KINDS`, `memory/refs.ts:286`, so `hasRawRef`, `matter-events.ts:231`, refuses a `by: "code"` ending citing only one): to-do tick and backend sync (`change-todo-item.ts`, already: the to-do item key); his `outdated` (`correct-matter.ts`, already: `by: "owner"`, no raw ref needed); observation replaced in the night (`extract.ts`): the unit the replacing observation was read from; observation said outdated by an agent's report: the retired observation's own unit; an ending resting on a link alone: a `closing` citing the later step's unit. `proofRefOf` moves from `close-retired-matters.ts` next to `stepEndingsOf` (`matter-controls.ts`) as the one rule | +150 | **Strict** (memory writers) | on a copy, for 3 nights: the set of open matters whose owed steps are all ended in the log, with done/dropped/closing, equals `closeRetiredMatters`' closes; zero endings refused by `hasRawRef`; case `every-ending-writes-step-ended` | No | 10 |
| 10 | The fold closes; the book is a projection of `MatterNow` | `matterPhaseOf`'s open rule, `closeRetiredMatters`, `legacyLifecycleOf`, `isBeyondRaised`, `MatterView.open`, `endMatterSteps`' own close (the fold does it), `find-refs.ts`'s local `type Matter` alias | `matter-events.ts` (`APPLY.step_ended` closes when the last owed actionable step ends: `closed` by the ending's `by`, `dropped` when every ending was a Drop; a link-only ending is never a `step_ended`: it stays PR 9's `closing` event, handled by `APPLY.closing`; `isActionable` moves next to the fold; the fold's close obeys `isOnRaisingLineOnly`, `isPastHold` against his `reopened` (a Life ending after his reopen needs a raw ref newer than it) and his `rejectedClosures`), `matter-index.ts` (bump `INDEX_VERSION`), `matters.ts` (`MatterView` = `MatterNow` with record-read steps, no `open`), `matter-steps.ts`, `matter-situations.ts`, `matter-list.ts`, `correct-matter.ts`, `life-thread.ts`, `nightly.ts`, `icon-picks.ts`, `project-situations.ts`, `read-open-items.ts`, `your-move.ts`, `spending-stop.ts`, `find-refs.ts`, `matter-controls.ts`, `close-retired-matters.ts` (only `closeJunkedMatters` stays, moved to `close-junked-matters.ts`); waits carried as log steps (#2753); `docs/glossary.md` ("matter view"); `.claude/rules/memory.md` (the rule "never a close: that is the night's `closeRetiredMatters`" is reversed, by name) | -250 | **Strict** | on a copy, open and closing counts from the book equal the index's; the index diff names every matter whose lifecycle changes, each traced to its repaired endings; a matter he reopened stays open unless a newer raw ref ends it; cases `matter-open-after-steps-ended` and `matter-log-closes-when-steps-retire` re-pointed to the fold (not removed); #2575 case re-pointed; cases `book-open-is-lifecycle`, `fold-close-respects-reopen`; the ratchet's type test: `MatterView` has no `open` | **Yes**: `step_ended` events computed with the book's own ending rule over every source (not only `outdated`), skipping steps a later reopen lifted and any a deletion reaches, each citing a raw ref by PR 9's rule (one with none is listed, not written); the plan's 41 steps in 10 matters (outdated only) is the floor; exact counts of endings and of the closes they cause in the PR | 11 |
| 11 | Wire and phone read `MatterNow` only, in one merge | `matterOfNow` in `matter-talk-read.ts`; `ownerHoldsSince` on `read_matters` rows; `probably_done` (now `closing`); `sourceRef` (now `ref`); iOS `MatterStatus.probablyDone` and `Source.sourceRef` | `host/matter-talk-read.ts`, `matter-list.ts`, `matter-steps.ts`, `host/http/tools/matter-tools.ts` (descriptions agents read), `apps/voice/fixtures/wire/life/*.json` (incl. `read_matter.json`, `read_matters_closed.json`, `.ending` decision fixtures), iOS `Matter.swift`, `MatterComponents.swift`, `CatalogAdditionalSamples.swift`, `ModelsTests.swift`; the evening scorecard's scheduled prompt read (section 5) | -60 | **Strict** (host/http) | wire fixtures; phone builds; decoding tests for `closing` and `ref`; server and phone ship from the same merge (main's release swaps Life.app and ships the phone OTA); case `read-matter-sources-are-raw-refs` | No | 12 |
| 12 | Delete the snapshot model | `records/matter-version.ts` (moved first into `records/matter-event.ts`: `Impact`, `Evidence`, `Delivery`, `MaterialChange`, `Feedback`, `StepKind`, `LIFE_LINK`, `MatterControl`; nothing else), `matter-legacy.ts`, `matter-store.ts`, `readMattersNow`, `findMatter`, `seedMatters` (replaced by an event-based seeder), `MatterNow.legacy` and `APPLY.legacy`'s effect (a no-op; the kind stays parsed; bump `INDEX_VERSION`) | about 45 test files, `test-data/test-matters.ts`, `test-desk.ts`, `decisions-test-inputs.ts`, `mcp-phone-reads-fixture.ts`, `scripts/demo.ts`, `matter-events.ts`, `matter-index.ts` | -1,500 | Default (tests, types) | all cases keep their ids; every ceiling zero except `observer-wire.ts` and the wake filters (PRs 13, 14) | No | 13 |
| 13 | Observer prompt shows `MatterNow` and returns events | `observer-wire.ts`, `MatterUpsert`/`MatterResolve`, `ending_unconfirmed` | `prompts/memory-matter-observer.v12.md`, `matter-observer.ts` | ~-80 | **Strict** (prompts) | re-check the observer's cases; run the 63-row replay gates (never reported) and report them | No (the version bump needs his yes: section 8, item 2) | 15 |
| 14 | One wake path | `readMatterWakeFilters` (its filters become the matter's own watch in the log) | `desk-store/matter-wake-reads.ts`, `desk/wakes/desk-polls.ts`, `host/agents-now.ts`, `arrival-route.ts`, `host/matter-waits.ts` | -100 | **Strict** (desk/, plan review first: the design is not settled) | an assignment's extra filters wake it the same on a copy; #2254's incoming-only default and test kept; case `one-wake-path` | Only if the filters need `watch` events: his yes on the count | 15 |
| 15 | Ban and docs | the ratchet's ceilings (all zero, no exception); glossary rows "matter carry", "matter version" (marked history), "ending unconfirmed", and the rows citing the snapshot: "matter wait", "owner hold", "matter reopened", "important mark", "matter fold", "decision kind", "matter status", "matter phase", "matter state", "next step" (his words now ride the goal) | `scripts/retiring.json` (every max 0; closed through `tools/close-epic.sh`), `docs/glossary.md`, `.claude/rules/memory.md`, `.claude/rules/desk.md` (`ownerHoldsSince`), `docs/SCHEMA.md` (`move-ended`'s `matterRev`, the `legacy` and `notified` kinds as parsed history), `docs/architecture.md`, `docs/helpers.md`, `docs/tasks.md` (`ownerHoldsSince`, `probably_done`), `docs/operations.md` | -80 | Default | the ban test (section 7); close the tracking issue through the epic-close gate | No | done |

Splitting: PR 12 is the 61-file removal. If it is too big to review, split it by layer: 12a records and `test-data`,
12b `memory/matters` tests, 12c desk and host tests. Each still ends with the ratchet lower.

Order notes: 3a and 3b need 2; 4a can run beside 3a/3b. 5 before 10 (the book reads pins). 7 before 7b before 8 (gate
inputs, then the marks the gate reads). 8 before 9 (writers on events). 9 before 10 (no close may be lost). 13 after 8;
14 after 3b and 8. 15 needs every other PR. The anchor table for standing intentions (#2443 ruling 3) is a desk store
step, not the snapshot model; it is tracked as its own issue, and the tracking issue says so.

## 7. The 100% proof

After PR 15, each of these returns nothing (run from the repo root). Each was re-run on 40f002c9f and prints lines
today; each is scoped so that it is empty only when the work is truly done (no unrelated symbol shares its pattern:
`\bisOpen\b` alone hit 6 unrelated files and `isWatched` an unrelated desk field, so both are matched as calls;
`sourceRef` alone hit `sourceRefOf` and local names, so it is scoped to the phone, the fixtures and the wire file;
`"state"` hit decision fixtures, so fixture keys are split by folder).

```sh
rg -n 'records/matter-version' apps/server/src scripts
rg -n '\b(matterOfNow|matterNowOfLegacy|rawRefOfLegacy|legacyLifecycleOf|appendMatterAsEvents|appendCarriedEvents|legacyEventsOf|carryLegacyMatters|carryLegacyMarks|pinOfCorrection|pinInLog|projectedOf|subjectOfMatterNow)\b' apps/server/src scripts
rg -n '\b(appendMatter|appendMatters|markOffered|markOfferedForInbox|withNextLook|findMatter|readMattersNow|readMatterNow|readMattersForGateNow|readHisPins|readMatterPins|readLaterPins|readDismissedMatterPins|matterPhaseOf|closeRetiredMatters|readMatterWakeFilters)\b' apps/server/src scripts
rg -n '\b(isOpen|isWatched)\(' apps/server/src scripts
rg -n '\b(isEveryStepEnded|hisCloseOf|recheckOf|primaryOfMatter|upsertKeepingOf|sourcesCheckedOf|verifySources|isAdmittedOf|watchOfWait|readMatters|matterDeletionLayers|reopenMatterVersion|restoreMatterBefore|writtenLinesOf|loneStepKeyOf|StoredMatterWait|MatterWait|MatterSources?)\b' apps/server/src scripts
rg -n '\b(type|interface) Matter\b' apps/server/src scripts
rg -n '\b(migrateMatterLog|enrichMatterLog|unreadMatterIdsOf|matterShownLayers|keptMatterVersionsOf|isMatterVersionDeleted|withoutDroppedOf)\b' apps/server/src scripts
rg -n 'shownKeyOf\.matterVersion\(' apps/server/src -g '!*.test.ts'
rg -n 'MATTER_VERSIONS|matter-versions\.jsonl' apps/server/src scripts -g '!*.test.ts' -g '!**/records/matter-event.ts'
rg -n '\.legacy\b' apps/server/src -g '!**/memory/matters/matter-events.ts' -g '!*.test.ts'
rg -n '(legacy|notified)\?: \{' apps/server/src/records/matter-event.ts
rg -n 'kind: "notified"' apps/server/src -g '!*.test.ts'
rg -n 'ByWhom<NextStep>' apps/server/src
rg -n 'ending_unconfirmed|StoredMatterState|MatterUpsert|MatterResolve|foldedInto|endingAskedAt|ownerHoldsSince' apps/server/src
rg -n '\b(projectMatterLog|readMatterLog|foldMatterEvents|projectMatterEvents|emptyMatterFold)\(' apps/server/src -g '!**/memory/matters/matter-index.ts' -g '!**/memory/matters/matter-events.ts' -g '!**/desk/store/store-step.ts' -g '!*.test.ts'
rg -n 'lifecycle ===|lifecycle !==' apps/server/src -g '!**/memory/matters/matter-events.ts' -g '!*.test.ts'
rg -ln 'matter-carry|matter-legacy|matter-log-move|replay-matters-migrate|observer-wire' apps/server/src scripts
rg -n '"(state|rev|foldedInto|ownerHoldsSince|endingAskedAt)"' scripts/matter-fixtures
rg -n '"(foldedInto|ownerHoldsSince|endingAskedAt)"|probably_done' apps/voice/fixtures
rg -n 'probablyDone|probably_done' apps/voice/apps/ios apps/server/src
rg -n '\bsourceRef\b' apps/voice/apps/ios apps/voice/fixtures apps/server/src/host/matter-talk-read.ts
rg -n 'ending_unconfirmed|ownerHoldsSince|matterOfNow|appendMatter\b|closeRetiredMatters|Matter\.(wait|state|ownerHoldsSince)|matterPhaseOf|probably_done|MatterView\.open' docs .claude/rules prompts -g '!docs/plans/**' -g '!docs/handoff/**' -g '!prompts/memory-matter-observer.v1[01].md' -g '!prompts/memory-matter-observer.v[0-9].md'
```

Plus one type test PR 10 adds beside `matters.ts`: `MatterView` has no `open` key (`// @ts-expect-error` on reading it).

Allowed on purpose: `records/matter-event.ts` parses the `legacy` and `notified` event kinds (the log is append-only:
102 `legacy` and 80 `notified` lines today; both apply as no-ops) and the `matter-versions.jsonl` literal of `legacy`;
old corrections' `keptMatterVersions` and `matter:<id>:<rev>` keys stay parseable; `move-ended` and `deferred`
corrections stay as card stores (section 4); `MatterView` stays as the book's one projection type (section 4).

**The guard:** `scripts/retiring.json` holds these searches under #2881, each with today's count as its max
(`git grep -P` on tracked files; plain `:!` pathspecs, so a path exclusion never silently fails). `bun run check` fails
when a count differs from its max: above is a new use, below means lower the max in the same PR. The merge door refuses
a raised max or a dropped entry. From PR 15 every max is zero; the close door (`tools/close-epic.sh 2881`) closes the
epic only then. PR 15 also gives `scripts/imports.test.ts` a rule: only `matter-index.ts`, `matter-events.ts` and
`desk/store/store-step.ts` may import the fold functions above.

## 8. What needs the owner

Everything else is decided (rulings of 9 Dec, top of this plan). Three things stay his:

1. **His yes on the exact counts of each data repair**, per PR, proved on a copy first, run by the app under the lock:
   - PR 5: his pins that exist only in corrections, every kind, appended to the log; the one old next-step pin folded
     into its matter's goal pin; `dismissed` controls; the list of pins that reach no log matter, retired.
   - PR 7b: the delivery marks moved out of the log into derived state.
   - PR 10: the step endings written where their ending happened before the move, and the closes they cause (at
     least 41 steps in 10 open matters).
   - PR 4a, only if Fix 3A's check fails: re-close those matters.
   - PR 14, only if the wake filters need `watch` events.
2. **The observer prompt's version bump (PR 13)**, with the cases it re-checked and the replay gates' numbers.
3. **The PR 7 stop-gate:** if the `policyHash`/`sourceVersionsOf` check fails, moving the hash to `MatterNow` would
   re-read matters over 14 days (model quota). The PR stops and asks rather than accept it.

The old `matter-versions.jsonl` and the retired matter files stay on disk untouched. Nothing is deleted without his yes.

## 9. Risks and how each is contained

| Risk | Containment |
|---|---|
| A rewritten writer writes different events and corrupts the log (append-only, so a bad event is forever) | PR 8 records the observer's and sweep's parsed outputs on a copy and requires identical events from old and new writers before merge. Strict track. Checks run in `appendMatterEvents` for life/code events, so a bad write is refused; his own events are never refused. |
| Matters stop closing when `closeRetiredMatters` goes | PR 9 adds every ending's writer, each citing a raw ref, and proves on a copy that the matters they leave fully ended equal the night's closes; PR 10 makes the fold close and removes the night's close in one diff. |
| The fold closes a matter he reopened | The fold's close obeys the same hold rules as a written close (`isPastHold`, `rejectedClosures`, `isOnRaisingLineOnly`); case `fold-close-respects-reopen`. |
| A step ending is refused for citing only Life's reading | PR 9 names each writer's raw ref; its proof requires zero `hasRawRef` refusals. |
| The book's open count shifts when `matterPhaseOf` goes | PR 10 compares open and closing counts on a copy; the step-ending repair lands in the same PR, so the count moves once, on purpose. |
| A repair re-runs or costs every start | A done marker `isDue`; deleted by the next PR; refused from a checkout on his data. |
| A lost or stale delivery mark pushes a matter again | PR 7b moves each matter's latest mark since its last reopen and proves a night's picks unchanged on a copy. |
| Deletion previews change and a "deleted" item comes back | PR 4b proves on a copy that the preview equals today's minus version keys. |
| A hash change re-reads every matter | PR 7 proves `policyHash` and `sourceVersionsOf` identical per open matter, or stops for his yes. |
| The phone runs an old build when the server changes the wire | PR 11 ships both from one merge. Until the OTA lands (minutes), the old build reads `closing` as `.unknown` (`UnknownTolerant`) and a `read_matter`'s sources may fail to decode; no other user exists. |
| His thread loses its settled rows | `move-ended` stays as his card record; PR 6 proves the rows and their blanking unchanged on a copy. |
| His own follow-up wakes or closes a matter's watch | #2254's incoming-only default and its test are kept through PRs 5, 8 and 14. |
| The 61-file test rewrite hides behaviour changes | Regression cases keep their ids; PR 12 changes test setup, not assertions, and splits by layer if needed. |
| The migration stalls half-way again | The guards (top of this plan); the ratchet (PR 1) fails any new old-model use; the tracking issue closes only through the epic-close gate with every section 7 search empty. |
| Index cost grows with closed matters kept in it | Closed matters keep only their last `MatterNow` and holds; measured in PR 2. |

## 10. Critic points not taken

- **Critic 2, "keep `move-ended` as is"**: taken in part. It stays as his card record, but its `matterRev` coupling goes.
- **Critic 1, "map steps to log step ids on the phone"**: not taken. The phone keeps ref-keyed steps; one `stepOfRef`
  lookup replaces the legacy mapping. Changing the phone's key gains nothing the lookup doesn't give.
- **Live-data counts from the critics** (pins: 1 goal, 2 important, 8 unreachable directions; 7 open assignments, 1 on
  a missing matter; 14 `deferred` lines with no matter) were not re-read here; each PR recomputes its own on a copy.
- **Gemini's review (9 Dec):** every point taken. Where it offered a choice: the phone's dual decoder is avoided by
  shipping server and phone in one PR 11 (no PR 11c), because main's release ships both from one merge and
  `MatterStatus` already tolerates an unknown word; `MatterView` is kept as the book's one projection type rather than
  replaced, because it is the book's `MatterNow` plus the steps as records read now, a shape 21 files need and that a
  replacement would rebuild in each.
- Earlier critic points now settled by the owner's rulings: the replay window (dropped, PR 4a; PR 4c gone) and PR 13
  (required, no named exception).
