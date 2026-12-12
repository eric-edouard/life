# Reference for the shared naming and retirement migration

The [retirement coordinator](../../../plan/2026-12-13-legacy-retirement.md) maintains this single list for
startup and restore. No conversion is approved. Reviewed naming rows and the integration revision are pending.
Keep installation paths, values, private hashes, counts and recovery journals outside this repository.

## Handoff

1. Naming supplies the reviewed mapping at **naming contract frozen**. Include a stable step ID, owner,
   source and target formats or path templates, versions, order, collision rules, refusal conditions,
   invariant, synthetic test and rollback for each row. Reconcile with the [conversion plan](plan.md)
   and [later changes](../2026-12-10-rebuild-data-changes/) before accepting a row.
2. Naming owns stored names, paths, keys, identifiers, client contracts, MCP permissions, prompts,
   CLI, naming gates and its conversion tests. Retirement owns behavior and preservation proofs.
   Coordinate edits to shared files before either side changes them. Disjoint fixtures can proceed.
3. M18 adds only isolated conversion code. Prepare naming M19 and retirement M7 together on one
   candidate. Exchange tested revisions, mapping digest and outstanding blockers before removing
   readers. Neither side waits for the other's final merge. Recheck if the candidate changes.
   Keep incompatible readers out of releases until both proofs and the exact approval are in place.

## Agreed boundary

Planned shared types in `apps/server/src/core/final-migration-contract.ts` belong to retirement.
The host passes explicit read-only roots for state, owner data and machine data. Naming provides
`inspectNaming(source)` without writes, `stageNaming(source, staging)` with writes confined to an
isolated destination, and `verifyNaming(staging)` against current readers. Each returns a promise of
aggregate counts by step and blockers with step IDs and reason codes. Never resolve ambient live paths.

Only the retirement coordinator handles locks, snapshots, ordering, approval digest, journal, activation
and rollback. Resolve pre-anchor assignments against the matching historical log before replacement.
Store changes use versioned steps. Phone and voice stores use their own migrators. Exercise fresh
install, upgrade, interrupted resume and older restore before removing transitional readers.

## Startup and recovery checks

Retirement owns the host coordinator and injects the store runner in `agent-service/life-entry.ts`
after the installer hook. Host must not import the agent service. Supply explicit staged store, state
and historical log paths. Verify the resulting schema and step version even when the runner returns
normally. A missing store or an app-state root can cause it to skip the steps.

Before the approved switch, quiesce both helper generations and prevent relaunch. Check and hold
both `desk.lock` and `agent-service.lock` alongside the other service and memory locks. Refuse a busy
lock without mutating data. Test each helper and each lock independently, including a competing start.

Staging must leave Git worktree links unchanged. Journal the original paths and repair worktrees
only during activation. Verify each checkout and common Git directory, then rehearse interruption
and rollback of both paths and links before re-enabling helpers. Keep prior Claude transcripts as
history and start fresh sessions after migration. Never resume a session against a moved checkout.

## Conversion list

No reviewed rows yet. An empty list blocks activation.
