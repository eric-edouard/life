# Unhobble Workers: Thread Delivery, Own Matters, Recurring Schedules, and Owner-Day Channel [REVIEWING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/daily-brief-thread-delivery
PRs: https://github.com/eric-edouard/life/pull/5765
Work-Outcome: Workers on owner-requested ongoing tasks can deliver silent/recurring updates directly in the owner's thread, attach to or drop Matters they opened, wait on timezone-aware recurring wall-time schedules, and wake when the owner's day starts.

## Objective

Remove four harness bottlenecks exposed by setting up a daily Morning Brief worker (owner ruling, 25 Dec 2026: "all 1 2 3 4 let's go full send"):

1. **Silent & recurring thread delivery (`report_work_result`)**: workers can currently post to the owner's thread only once per `ask.told` and always with a push notification.
2. **Worker `create_matter` attach & `drop_own_matter`**: workers can open a Matter on a direct task (`matter_id === null`), cannot attach their own assignment to it, and cannot drop a Matter they opened by mistake.
3. **Recurring wall-time waits (`set_assignment_wake_conditions`)**: workers only have one-shot ISO `until` deadlines and must manually recompute next-day timestamps and track timezone changes.
4. **`owner_day` event channel**: Life tracks when the owner's day begins (`owner-day.ts`), but workers cannot wait on it as an event channel.

## Design (ponytail ultra, zero stored-shape changes)

### 1. Silent & repeatable thread posts (`report_work_result`)
- **Affected files**:
  - `apps/server/src/agent-service/registered-agent-tools/work-tools.ts`
  - `apps/server/src/agent-service/main-session/handed-work-results.ts`
  - `apps/server/src/agent-service/store/handed-results.ts`
- **Contract**:
  - Extend `report_work_result` input with optional `silent?: boolean` (default `false`) and `update?: boolean` (default `false`).
  - Pass `isQuiet: silent === true` through `deliverHandedWork` (which already supports `isQuiet` to skip `oweThreadPush`).
  - When `update: true` and `owedNow(db, s.id)` is empty:
    - Look up the assignment's live owner-handed asks for the current subject (`handedAsksOf(db, s.id, currentSubjectOf(db, s.id)?.handed)` filtered to `reportsTo === undefined`).
    - If `asks` is provided, filter to those ask ids and refuse if any named ask is unknown.
    - Insert one `insertLateReplyEntry` following the newest matching entry (which checks `deleted_at is null` in SQL; if null, refuse with `notDone`), respecting `silent` (`!silent && oweThreadPush(...)`), without modifying `deliveredAt` (so `finish_assignment` won't double-post).
  - Existing one-shot behavior (`update` omitted/false) stays unchanged: a second call without `update: true` still refuses.
- **Guard / input classes**:
  - `allowedAgentRoles: ["worker"]` (never `reader`).
  - `turnRules: REPORTS_RESULT` (refuses while owner words wait unread).
  - Deleted origin entry / no handed ask / unknown `asks` id -> refused.
  - `update: true` with `silent: true` -> thread entry written, zero push queued.
  - `update: true` with `silent: false`/omitted -> thread entry written, push queued.
  - `update` omitted on already-delivered ask -> refused.

### 2. Worker `create_matter` attach & `drop_own_matter`
- **Affected files**:
  - `apps/server/src/agent-service/registered-agent-tools/work-tools.ts`
  - `apps/server/src/agent-service/registered-agent-tools/create-matter.ts`
  - `apps/server/src/agent-service/runtimes/session-tool-credentials.ts`
  - `apps/server/src/agent-service/store/agent-session-writes.ts` (allow unbinding `matter_id = null` + syncing `turn.matter_id`)
  - `apps/server/src/memory/matters/matter-protection.ts`
  - `apps/server/src/agent-service/registered-agent-tools/agent-tool-server-roles.test.ts` (add `drop_own_matter` to `worker.tools`, keep description within budget)
- **Contract**:
  - **`create_matter` `attach?: boolean`**:
    - Only allowed on a worker turn where `s.matter_id === null` (refused if `s.matter_id !== null` or on `main` role).
    - After opening (or finding `already_open` from the same `ask`), resolve canonical id (`readMergedInto()(matterId)`), verify `isEligibleForMatterReview(canonical)` and that no other open assignment already holds it, then in one transaction: bind `s.id` to `canonical` via `repointAssignmentToMatter(db, s.id, canonical)`, update `turn.matter_id = canonical` for the active turn, and update the live turn credential's `subjectId` (`setTurnCredentialSubject(db, turn.id, canonical)`).
  - **`drop_own_matter` tool** (`allowedAgentRoles: ["worker"]`, `turnRules: ENDS_WORK`):
    - Input: `{ matter: MatterId, reason: z.string().trim().min(1).max(300) }`.
    - Strictly allowed ONLY when ALL hold:
      1. Canonical matter (`readMergedInto()(matter)`) exists and is open (`isEligibleForMatterReview(m)`).
      2. `m.origin === "agent"` (never observer-inferred or owner-opened).
      3. `m.control !== "owner"` (never drop an owner-held Matter).
      4. `m.steps.length === 0` and `!isOneOfTheFour(m.followedFor)` (never drops a Matter with steps or protected money/legal/health/promise matters).
      5. Ownership proof: `m.primary.ref` is an `ask.told` belonging to `s.id` (`handedAsksOf(db, s.id)`), OR `s.matter_id === m.id`.
      6. No other open assignment holds `m.id`.
    - Appends `{ kind: "closed", ending: "dropped", by: "code", matterId: m.id, at, note: reason, refs: [{ at, ref: m.primary.ref }] }` via `appendMatterEvent`. (`APPLY.closed` already clears watches, and `isOnRaisingLineOnly` already exempts `ending === "dropped"` — no edit to `matter-events.ts` and no `clearWatchOf` call needed.)
    - In `matter-protection.ts` (`isLettingGoProtected`), add the narrow exemption: when `e.by === "code" && e.kind === "closed" && e.ending === "dropped" && e.why === undefined && m.origin === "agent" && m.steps.length === 0 && !isOneOfTheFour(m.followedFor) && !(start && isOneOfTheFour(start.followedFor))`, return `false`. Owner holds (`holds.every(isPastHold)`) still apply in `isAcceptedOf`, so an owner-reopened Matter is always refused.
    - If `s.matter_id === m.id`, in one transaction set `assignment.matter_id = null` and `turn.matter_id = null` for the active turn, and call `setTurnCredentialSubject(db, turn.id, null)` so subsequent calls and restart recovery stay consistent.

### 3. Recurring wall-time schedules on `set_assignment_wake_conditions`
- **Affected files**:
  - `apps/server/src/agent-service/contracts/wake-rule.ts`
  - `apps/server/src/agent-service/assignments/assignment-writes.ts`
  - `apps/server/src/agent-service/assignments/packet-records.ts` (show active schedule in `waitLinesOf`)
  - `apps/server/src/agent-service/store/agent-service-writes.ts` (clear schedule cursor in `closeOpenAssignment`)
  - `apps/server/src/agent-service/registered-agent-tools/work-tools.ts`
- **Contract**:
  - Extend `AgentWaitAsk` with optional `schedule` (reusing `TimedSchedule` without reminder-only `look`), optional `zone` (validated IANA timezone via `Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(z)`), and optional `end_schedule: z.literal(true)`, making `until` optional on `AgentWaitAsk` (resolved to a concrete ISO `until` before `AgentWait` / `writeWait`).
  - **Input validation rules**:
    - Both `until` and `schedule` provided -> refuse ("pass `until` or `schedule`, not both").
    - `end_schedule: true` without `until` -> refuse ("give `until` when ending a schedule").
    - `schedule` with non-default `waitId` or `stepId` -> refuse ("`schedule` applies to the assignment's primary wait only").
    - Neither `until` nor `schedule` provided -> reuse active schedule from cursor `schedule:<assignmentId>` (unless `end_schedule: true`); if none stored, refuse ("give `until` or `schedule`").
  - **Next-occurrence calculation**:
    - Resolve zone: `zone ?? zoneNow() ?? Intl.DateTimeFormat().resolvedOptions().timeZone`.
    - Compute `next = nextRingOf(schedule, resolvedZone, zonedAt(at, resolvedZone))` (which already returns `schedule.at` when in the future).
    - If `next === undefined` -> refuse ("schedule has no future occurrence").
    - Convert to ISO instant and enforce `ahead > 0 && ahead <= WAIT_TO` (365-day horizon).
  - **Persistence & lifecycle**:
    - Persist `{ schedule, zone }` in cursor `schedule:<assignmentId>` inside the wait transaction; clear on `end_schedule: true`, default `cancel: true` (when no non-default `waitId`/`stepId`), or `closeOpenAssignment` (`agent-service-writes.ts`).
    - Surface active standing schedule in `waitLinesOf` (`packet-records.ts`) so fresh sessions know it is active and can omit `until`.
  - **Zero SQLite schema change**.

### 4. `owner_day` event channel
- **Affected files**:
  - `apps/server/src/events/event-channels.ts` (add `OWNER_DAY_CHANNEL_NAME = "owner_day"`, `OWNER_DAY_STARTED = "owner.day_started"`, `ownerDayChannelOf(readDay)`, extend `EventChannel["event"]`)
  - `apps/server/src/events/wait-filters.ts` (add `"owner_day"` to `meaningFilterRefusalOf`)
  - `apps/server/src/events/ended-calls.ts` (include `OWNER_DAY_CHANNEL_NAME` in `EVENT_CHANNEL_NAMES` so `pollCalls` never treats it as a chat app)
  - `apps/server/src/agent-service-reads/owner-day.ts` (export `readOwnerDayCursor(db)` pure read without advancing)
  - `apps/server/src/agent-service-reads/wake-policy.ts` + `wake-policy.test.ts` (add `[OWNER_DAY_STARTED]: { ...FOLLOW_THROUGH, cause: "event" }`)
  - `apps/server/src/agent-service/store/thread-writes.ts` / `apps/server/src/agent-service/main-session/thread-entries.ts` (advance `OWNER_DAY_CURSOR` via `ownerDayAt` when an owner ask is inserted, so voice/pendant/notification asks also start the day)
  - `apps/server/src/agent-service/wakes/agent-service-polls.ts`, `apps/server/src/agent-service/assignments/assignment-writes.ts`, `apps/server/src/agent-service/registered-agent-tools/work-tools.ts`, `apps/server/src/agent-service/registered-agent-tools/main-session-tools.ts`, `apps/server/src/host/agents/registered-agents.ts`, `apps/server/src/host/matters/matter-waits.ts`, `apps/server/src/host/watcher/watch-jobs.ts` (wire `ownerDayChannelOf(() => readOwnerDayCursor(db))` alongside `EVENT_CHANNELS` everywhere channel lists are built so both direct and Matter-bound workers wake on `owner_day`).
- **Contract**:
  - `read` reads stored `OWNER_DAY_CURSOR` only (never calls `ownerDayAt(db, now)` during polling).
  - When `{ began }` is present, emits one `ChannelEvent`: `eventId: "owner_day:" + began`, `at: began`, `day: localDate(began)`, `matchable: { at: began, channel: "owner_day", isNamedOnly: true, text: "day started" }`, `payload: { at: began, day: localDate(began), id: "owner_day:" + began, source: "owner_day", what: "day_started" }`.

### 5. Rules & docs
- Record the owner's dated ruling (25 Dec 2026) in `.claude/rules/agent-service.md` and `SECURITY.md` ("Agents").

## Milestones

- [x] Plan reviewed · P01
- [x] Thread delivery (`silent` + `update` on `report_work_result`) · M01
- [x] Worker `create_matter` `attach` + `drop_own_matter` · M02
- [x] Recurring wall-time `schedule` on `set_assignment_wake_conditions` · M03
- [x] `owner_day` event channel (direct + Matter watches + owner ask day start) · M04
- [ ] Rules, tests, local checks, strict PR review, and merge · M05

## Verification

- Focused unit/integration tests for every new behavior and refusal path:
  - `report_work_result`: `silent: true` queues no push; `update: true` posts recurring updates after initial delivery (with and without `asks`, unknown `asks` refused); `update` omitted still refuses duplicate; deleted origin / no handed ask / reader role refused.
  - `create_matter` + `drop_own_matter`: `attach: true` binds assignment, updates `turn.matter_id` and credential, refuses already-bound or closed/other-held `already_open` matter; `drop_own_matter` drops own step-less agent-opened matter and clears `turn.matter_id` + credential; refuses observer/owner-opened, owner-held (`control: "owner"`), step-bearing, protected (`followedFor`), owner-reopened, or another assignment's matter.
  - Recurring `schedule`: computes next wall time, carries over across turns, adapts to `zoneNow()` change (e.g. Europe/Paris -> Asia/Bangkok), validates `zone`, enforces 365-day horizon, refuses `until`+`schedule` / `end_schedule` without `until` / non-default `waitId`, clears on `end_schedule: true`, default `cancel: true`, and `closeOpenAssignment`, shown in `waitLinesOf`.
  - `owner_day`: `set_assignment_wake_conditions` accepts `channels: ["owner_day"]` (refuses `meaning` + `owner_day`), `pollCalls` ignores `owner_day`, owner ask advances `OWNER_DAY_CURSOR`, `pollChannels` AND `lookForMatterWaits` emit `owner.day_started` once per `began`, wakes immediately (`isAtOnce`), dedupes repeat polls.
- Run `bun test` on all touched test suites + `wake-policy.test.ts` + `agent-tool-server-roles.test.ts` + `data-migration-gate.test.ts` + fallow/lint checks.
