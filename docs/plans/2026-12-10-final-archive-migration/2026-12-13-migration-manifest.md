# Reference for the shared naming and retirement migration

The [retirement coordinator](../../../plan/2026-12-13-legacy-retirement.md) maintains this single list for
startup and restore. No conversion is approved. The naming mapping is frozen. Integration and conversion proof are pending.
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

Shared types in `apps/server/src/core/final-migration-contract.ts` belong to retirement.
The host passes explicit read-only roots for state, owner data and machine data. Naming provides
`inspectNaming(source)` without writes, `stageNaming(source, staging)` with writes confined to an
isolated destination, and `verifyNaming(staging)` against current readers. Each returns a promise of
aggregate counts by step and blockers with step IDs and reason codes. Never resolve ambient live paths.

Only the retirement coordinator handles locks, snapshots, ordering, approval digest, journal, activation
and rollback. Resolve pre-anchor assignments against the matching historical log before replacement.
Store changes use versioned steps. Phone and voice stores use their own migrators. Exercise fresh
install, upgrade, interrupted resume and older restore before removing transitional readers.

## Startup and recovery checks

Retirement owns the host coordinator and injects the naming adapter in `agent-service/life-entry.ts`
after the installer hook. Host must not import the agent service. Supply explicit staged store, state
and historical log paths. Verify the resulting schema and step version even when the runner returns
normally. A missing store or an app-state root can cause it to skip the steps.

Before the approved switch, quiesce both helper generations and prevent relaunch. Check and hold
both `desk.lock` and `agent-service.lock` alongside the other service and memory locks. Refuse a busy
lock without mutating data. Test each helper and each lock independently, including a competing start.

Staging must leave Git worktree links unchanged. Journal the original paths and repair worktrees
only during activation. Verify each checkout and common Git directory, then rehearse interruption
and rollback of both paths and links before re-enabling helpers. Keep prior Claude transcripts as
history and start fresh sessions only on the next authorized turn. Never resume a session against a moved checkout.

## Conversion list

Naming v1 to v2, in order. These are proposed transformations, not authorization. Retirement
snapshots unrelated state and memory too, using consistent SQLite backups. Staging starts with
the old relative names. Pass absolute state, ownerData and machine roots plus the logical finalState
for mapping stored paths only. Never perform file operations through finalState. The injected
agent-service/naming-migration.ts adapter owns store steps internally. No second store runner.

| Step | Naming changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Proof before activation                                                                                                                                                  |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| N1   | In settings rename desk to agentService. Move desk/ to agent-service/, desk.sqlite to agent-service.sqlite, desk.key to agent-service.key and doors/ to session-tool-credentials/.                                                                                                                                                                                                                                                                                              | Preserve disabled state, permissions, queues, credentials and other children including pi/terminal-launch.json. Exclude service locks from copies.                       |
| N2   | Apply existing store steps first. Rebuild assignment.opened_by with desk mapped to agent_service and restore its four indexes. Map agent.folder and assignment.notes_path only under the old root. Rename decision_owner to request_owner, spending_stop_decision to spending_stop_request and decision_id to request_id with indexes.                                                                                                                                          | Check relationships, spending, pending actions, unrelated paths and transcript history. Never re-key a Claude project or resume uncertain work.                          |
| N3   | Rename memory/decisions.jsonl to requests-for-owner.jsonl. Map typed desk roles in asker and after.agent, including ledger.jsonl.                                                                                                                                                                                                                                                                                                                                               | Preserve line order, evidence, IDs and free text. Retirement rebuilds affected indexes and remaps cursors at the same processed line boundary. No reprocessing or sends. |
| N4   | Naming maps network_reach.state ok to unknown in chat-changes.sqlite, retaining reads and why. In usage summaries only, map billed, equivalent and reported to meteredUsageCost, estimatedListPriceCost and hasCompleteCostData respectively. Map decision to requestForOwner in request payloads and requestId in contested inputs. Map desk_off, desk_unreachable, desk_accepted and desk_full to the agent_service prefix. Phone team converts notification keys and caches. | Never infer readiness, cost or consent. Reject stale approvals and prevent duplicate sends. Check both wire and persisted fixtures.                                      |

For every row reject collisions, mixed inputs and unknown versions. Test fresh, upgrade, interrupted,
repeat and restore cases. On failure discard staging or restore the full snapshot with binaries and
worktree pointers. Activation remains blocked until the behavioral inventory and joint proof are complete.
