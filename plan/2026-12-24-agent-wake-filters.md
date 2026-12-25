# Respect Worker Wake Filters on Direct Matters [REVIEWING]

Created: 2026-12-24
Updated: 2026-12-24
Branch: `t3/agent-wake-filter`
Work-Outcome: Workers on `direct` matters can tighten or clear their own `set_assignment_wake_conditions` filters (including `events: []`) without code re-injecting blind person-wide triggers, while observer-routed `isStandingAskOf` (`why: "news"`) and fast `direct` wakes on matching events stay intact.

## Objective

Stop `direct` matters from waking on every off-topic message from `matter.people` after the worker has already narrowed or cleared its wait filters.

- `expandWatchTriggersOf` (`apps/server/src/memory/matters/matter-direct.ts`) currently appends `{ person, from_me: false }` for every person on `matter.people` whenever `isDirect(matter.id)` is true — even when the worker explicitly narrowed its triggers or set `events: []`.
- `openWatchesOf` (`apps/server/src/host/matters/matter-waits.ts`) also synthesizes a bare `{ person }` watch for `direct` matters with `active.length === 0`, and `isWakeStillActive` (`apps/server/src/agent-service/wakes/arrival-route.ts`) keeps those wakes alive when `active.length === 0`.
- Combined with `nextWakeOf` waking `direct` events at `in: 0`, any off-topic message from a `direct` person (e.g. in a busy group chat) immediately wakes every open matter listing that person, making it impossible for workers to tighten noisy waits.
- Since standing-ask routing (`isStandingAskOf` on observer `why: "news"`) already evaluates incoming messages from `direct` people in real time and wakes or opens the relevant matter, blind watch-trigger expansion is redundant hobbling.

## Owner Decisions

- **2026-12-24:** Keep *"Cast a wide net, not too wide... when a wake brought nothing for your work, tighten the wait"* in `work-tools.ts` and `prompts/event-message.v2.md` unchanged (workers should cast a wide net first and tighten if needed; regular users don't see the debug worker pop-ups). Fix the code so tightening actually works on `direct` matters.
- **2026-12-24:** Retire the Dec 7 blind person-wide watch expansion on `direct` matters in favor of observer-driven `isStandingAskOf` + the worker's own `set_assignment_wake_conditions`.

## Proposed Approach

1. `apps/server/src/memory/matters/matter-direct.ts`: simplify `expandWatchTriggersOf(triggers)` to apply only the `{ from_me: false, ...f }` incoming-only default to the watch's own `triggers` (drop `people` and `isDirect` expansion).
2. `apps/server/src/host/matters/matter-waits.ts`:
   - In `openWatchesOf`, remove the `active.length === 0 && isHandledDirectly` synthetic fallback watch; only compile actual active waits.
   - Pass `isHandledDirectly` directly to every compiled wait (removing the obsolete `&& waitId === active[0]?.[0]` guard so sibling waits on a multi-wait `direct` matter also keep `isDirect: true` for `matchKeyOf` per-chat deduplication and `canCloseByCode: false`).
   - In `compileOneWait`, make `watch` required (dropping the dead `watch === undefined` / `matter.openedAt` / `matter.lastEventAt` fallbacks) and pass `watch.triggers` to `expandWatchTriggersOf`.
3. `apps/server/src/agent-service/wakes/arrival-route.ts`: in `isWakeStillActive`, remove the `w.why === "watch" && active.length === 0 && isDirect(stored.id)` bypass so a `watch` wake is only active when its wait still exists on the matter, and remove the unused `isDirect` parameter / `readIsDirect` call from `routeMatterWakes`.
4. `.claude/rules/agent-service.md`: update the `direct` line to reflect the 24 Dec 2026 ruling retiring blind person-wide watch expansion while keeping fast `nextWakeOf` wake and `isStandingAskOf` observer routing.

## Affected Callers & Checks

- Callers of `expandWatchTriggersOf`: `apps/server/src/host/matters/matter-waits.ts` (`compileOneWait`, `wakeForMeaningWatchHit`), `apps/server/src/agent-service/wakes/one-wake-loop.test.ts`.
- Callers of `openWatchesOf` / `isWakeStillActive`: `apps/server/src/host/matters/matter-waits.ts`, `apps/server/src/agent-service/wakes/arrival-route.ts`, `apps/server/src/agent-service/wakes/direct.test.ts`, `apps/server/src/agent-service/wakes/standing-ask.test.ts`.
- Regression checks:
  - `apps/server/src/agent-service/wakes/direct.test.ts`:
    - A `direct` matter with no active watch produces `[]` from `openWatchesOf`.
    - A `direct` matter with `triggers: []` and no `until` produces no watch; with `triggers: []` and an `until` deadline it stays compiled, ignores messages from `matter.people`, and still expires via `expiredWatchesOf`.
    - A `direct` matter with narrowed triggers ignores unrelated messages from `matter.people`, still has `canCloseByCode: false`, and wakes at `in: 0` on matching events.
    - A multi-wait `direct` matter gives every sibling wait `isDirect: true` (`matchKeyOf` per-chat dedup) and `canCloseByCode: false`.
  - `apps/server/src/agent-service/wakes/standing-ask.test.ts` (`standing-ask-unrelated`):
    - Assert `openWatchesOf` returns `[]` for watch-less `direct` `DIVORCE`, and routing a stale `why: "watch"` wake through `routeMatterWakes` drops it (`isWakeStillActive`).
    - Then add an explicit watch on `DIVORCE` and route a `why: "watch"` wake to preserve the existing assertion that a `watch` wake never qualifies as a standing ask (`why !== "news"`).
  - `apps/server/src/agent-service/wakes/one-wake-loop.test.ts`: update for the simplified `expandWatchTriggersOf(triggers)` signature.
  - Run `bun test` on `direct.test.ts`, `one-wake-loop.test.ts`, `arrival-route.test.ts`, `matter-waits.test.ts`, `standing-ask.test.ts`, plus fast repo checks.

## Milestones

- [x] Independent plan review passes · P01
- [x] Implement direct-watch fix and update tests + rule · P02
- [x] Run focused tests and fast checks · P03
- [ ] Open PR and pass independent strict PR review · P04
- [ ] Merge to main and verify live · P05
