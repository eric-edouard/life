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

## Behavioral inventory at 4559bfbfe

All 11 positive entries in `scripts/gates/retiring.json` matched their limits. R numbers below
follow their order at that revision. Counts are matching source lines, never installation counts.
These proposals need synthetic proof and a separate approved list before any real conversion.
Use the same refusal and rollback rules as N1–N4. No automated cleanup of source history.

### Agent service and settings

- B1, before N2. Retirement owns versions 0 through 5 on an isolated snapshot. Detect the
  pre-anchor shape before any store step. Require a verified historical log from the same backup.
  Resolve every affected open assignment to a surviving destination, following merges. Reject
  absent, conflicting or incomplete evidence before running the anchor step. Supply that log
  explicitly, never an ambient or replacement log. Compare open assignments, turn IDs, outcomes,
  pending inputs and ownership after restart. Naming owns v5 to v6 only. Never stamp over a skip.
- B2, alongside N1. Map raw connector false to explicit off before strict validation. Reconcile
  the seven retired settings keys from the conversion plan. Reject collisions. Verify absent,
  disabled and configured cases after upgrade and restore, including credentials and permissions.
- B3, after N2. Preserve existing owner pins, then explicit assignments. Inspect missing owners
  individually against the old resolution order. Never guess an ambiguous destination. Test moves,
  not-yet-assigned requests and pending answers. R03 (7) covers turns with no model. Record runtime
  only for a unique session match. Distinguish missing and conflicting matches from a known provider.
  Compare provider totals, billing basis, unknown costs and stops across reads. Preserve the cap at
  upgrade separately from direct matter attribution. Test unbound work and reassignment.
- B4. Preserve assignment-close timing for project handoffs and first qualifying turn timing for
  others. Test still-open rows through closure before retiring the phone and server cases together.

### Memory and derived stores

- B5, with N3. Inspect raw lines before parsing. Count all six retired correction kinds even though
  only two have parse-only schemas. Keep deletion history, ended moves, reopened matters and unrelated
  Later entries. Separate matter deferrals for review. Count pre-v3 requests, follow and project fields,
  and inferred plan roles before folding. Preserve pending, attempted and completed sends separately.
  Require identical timing and quote output for historical asks. Never replay an action.
- B6. For retired conflict, connection, arrival trigger and confirmation results, preserve original
  answers and references. Compare extraction unit IDs at month boundaries with repeated, low priority
  and older actionable confirmations. Rebuild derived indexes only after all typed changes. Map cursors
  to processed line boundaries, not byte offsets. Require zero new model calls and unchanged deletions.
  Current versions are memory 5, matter 18 and chat search 2. Use period cursors, not the old JSON file.
- R01 (1) is a synthetic matter fixture. The historical anchor step is outside that count. Preserve
  its restore behavior. R11 (2) is a full episode and observation scan used by nightly processing,
  day records and request polling. Replace only after comparing indexed results and bounded read cost.
  Neither count authorizes discarding history.
- B7. Preserve the Gmail messages_at index used by current archive queries. Do not apply the obsolete
  drop in the earlier plan. Keep the archive untouched. Inventory appointment ID mismatches and missing
  calendar timing or output tags separately. No remote calendar mutation during rehearsal or restore.

### Phone and voice

- B8. R02 (7), R04 (6) and R07 (3) form one audio recovery path. Reconcile completed phone parts by
  job, hash, time map and receipt with server objects. Verify contents, not just non-null keys.
  Test imported and pendant audio through partial upload, restart, pairing change, export and restore.
  Block removal on missing bytes or recoverable outstanding jobs. Never reclassify jobs/ audio as
  blocks/ audio. The former can include dictation and must remain ineligible for speech excerpts.
- B9. R05 (1) and R09 (1) cover sample ordering without a matching turn. Preserve creation-time
  fallback and deterministic ID tie breaks until equivalent order is proved. R06 (1) covers old
  speaker evidence. Unknown owner presence is distinct from false. Preserve original outputs,
  mixed assignments, media suppression, candidate IDs and timestamps without a new hearing.
- B10. R08 (1) covers completed notes with missing word timings. Preserve null separately from an
  empty result. Current code can request timing once on demand. Upgrade and restore must never
  invoke it. Verify transcript, billed seconds and zero speech calls. Keep the on-demand behavior
  until a replacement is proved.
- B11. R10 (5) spans Ogg vendor bytes, backup format identifiers and binary recognition. Keep
  hash and restore contracts, including phone export format, and test binary recognition separately.
  Keep hardware protocols, old chapters and audio deduplication boundaries. For voice projection v3
  compare seen timestamps by job and turn before and after complete feed replay, including interruption.
  Refuse lost marks even if counts match. Voice owns its database. Life uses the REST contract.

### Synthetic restore evidence

Two isolated runs of the pre-anchor fixture used a July step, an open assignment and a running turn.
After step one, reopening and repeating the upgrade preserved the open turn with the matching log.
With an empty replacement log the current step closed the assignment and cut the turn. This reproduces
the risk. B1 still needs a permanent refusal test before the adapter runs, including wrong-backup
evidence, missing destination and rollback with the original store unchanged.
