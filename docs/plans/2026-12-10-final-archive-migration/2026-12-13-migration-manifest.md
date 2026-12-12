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
3. Naming signals **naming merged** with the commit. Retirement rebases integration on that revision.
   Neither side releases incompatible readers before the coordinated conversion is ready.

## Agreed boundary

Planned shared types in `apps/server/src/host/final-migration-contract.ts` belong to retirement.
The host passes explicit read-only roots for state, owner data and machine data. Naming provides
`inspectNaming(source)` without writes, `stageNaming(source, staging)` with writes confined to an
isolated destination, and `verifyNaming(staging)` against current readers. Each returns a promise of
aggregate counts by step and blockers with step IDs and reason codes. Never resolve ambient live paths.

Only the retirement coordinator handles locks, snapshots, ordering, approval digest, journal, activation
and rollback. Resolve pre-anchor assignments against the matching historical log before replacement.
Store changes use versioned steps. Phone and voice stores use their own migrators. Exercise fresh
install, upgrade, interrupted resume and older restore before removing transitional readers.

## Conversion list

No reviewed rows yet. An empty list blocks activation.
