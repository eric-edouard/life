# Retire legacy Life states [IMPLEMENTING]

Created: 2026-12-13
Updated: 2026-12-13
Branch: t3/legacy-retirement-continuation
Thread: 0295dc10-f950-4997-8f1e-133dbf51a301
Worktree: t3-6c559316-637a235900185d00
PRs: [#3126](https://github.com/eric-edouard/life/pull/3126), [#3131](https://github.com/eric-edouard/life/pull/3131), [#3132](https://github.com/eric-edouard/life/pull/3132)

## Objective

A new install and a converted installation use the same current models. Preserve recordings, evidence,
deletions, spending limits, request ownership and pending actions. Loading or restoring old data must
never trigger a new send, dispatch or notification. Require proof for each remaining compatibility path.

## Current state

Initial naming landed at baseline 5c88ab2e8. Stored naming reopened under D06. Independent review required two changes, incorporated below. No live conversion.
Gemini cleared M1 and required changes to M2–M7. D05 incorporates those findings.
M1 merged in #3126. M2 source inventory recorded. Synthetic B1 refusal and replay merged in #3132. Production routing remains under M3. Review exact conversion details and obtain approval before stored changes.
Limit each PR to about 1,500 handwritten changed lines and 100 changed test files.
Split by store or producer/consumer with each intermediate head safe. Keep gates with their change.

## Decisions

- D01 · 2026-12-13 · Owner. Prefer clean current models even when conversion is necessary. Review before Gemini builds.
- D02 · 2026-12-13 · Agent. Naming owns terminology. This effort owns residual behavior and stored compatibility.
- D03 · 2026-12-13 · Agent. Extend the [final conversion](../docs/plans/2026-12-10-final-archive-migration/plan.md)
  and [reader inventory](../docs/plans/2026-12-10-final-archive-migration/2026-12-12-legacy-readers.md).
  Reconcile [subsequent changes](../docs/plans/2026-12-10-rebuild-data-changes/) against current readers.
  Preserve historical bytes and supported restore paths. Use synthetic fixtures first. No live writes,
  owner-data copies, model backfills, prompt bumps, archive DDL or release in this assignment.
- D04 · 2026-12-13 · Owner. Use the fewest cohesive PRs separated by data owner. Group same-owner
  changes within the size limits. Treat milestones as acceptance checks, not a required PR count.
  Keep the completed Astra review and request a separate Gemini audit before Gemini builds.
- D05 · 2026-12-13 · Agent after Gemini audit. Target five PRs. PR 1 owns M1. Run M2 read-only
  alongside PR 1 and settle common fixture contracts before parallel builds. PR 2 owns M3 and the
  startup coordinator, PR 3 owns M4 memory adapters and replay fixtures, PR 4 owns M5–M6 phone and
  voice backup, naming and restore fixtures. Use disjoint worktrees and tests. Only PR 2 edits startup,
  settings, agent service and handed-work wire parity. PR 5 owns M7 integration and retirement.
  Serialize heavy checks and landings. Split only for size or unsafe intermediate states.
  M2–M6 are additive only. Keep existing parsers, queries, endpoints and gate allowances until M7 proof.
  Each store owner supplies synthetic conversion and parity tests before enabling anything.
- D06 · 2026-12-13 · Joint handoff. Follow the [shared migration manifest](../docs/plans/2026-12-10-final-archive-migration/2026-12-13-migration-manifest.md).
  D05 assigns edits within retirement only. Coordinate shared paths with naming first. Run disjoint
  inventory and fixtures now. D07 replaces the earlier dependency on a naming merge.
- D07 · 2026-12-13 · Joint handoff after naming review. M18 adds staging only. Prepare M7 and
  naming M19 together on a common candidate. Exchange tested revisions before any removal. The
  [manifest](../docs/plans/2026-12-10-final-archive-migration/2026-12-13-migration-manifest.md)
  sets the startup and rollback boundary. Neither team waits for the other's final merge.
- D08 · 2026-12-13 · Joint handoff. Publish core/final-migration-contract.ts for the additive naming
  adapter before integration. N1–N4 are frozen in the manifest. Inject the adapter, not a separate
  store runner. Retirement owns snapshot copies, memory index rebuild and cursor reconciliation.
- D09 · 2026-12-13 · Joint handoff. Retirement prepares versions below 5 on isolated copies with
  verified historical anchors before naming applies v5 to v6. Behavioral store changes follow N2.
  All eleven positive retirement checks are classified in the manifest. Keep audio vendor and
  export identifiers and the separate job audio namespace.
- D10 · 2026-12-13 · Restore integration. In host/backups/restore.ts verify the original manifest
  and recount the unchanged import before conversion. Check the staged bytes against that same
  manifest before any notes rehoming. Keep the verified input separate from conversion output.
  putState currently installs the original file list before the data root moves. After conversion
  use a verified output inventory and journal state, external notes and data together. Rehearse a
  failure between installs. Never include the archive in conversion. chat-changes.sqlite is excluded
  by host/backups/export.ts, so verify N4 on in-place upgrades and an absent cache on restore.
- D11 · 2026-12-13 · Naming publishes the joint additive candidate once. Sent wiring and B2
  patches after testing the M18 adapter from 5202dad64 plus patch 020f1ac5. The helper's
  `rehearse-migration` command accepts no paths and checks fixed synthetic settings through
  inspect, stage and verify. Naming reported 91 scoped tests and 340 assertions passing on the
  joint candidate, plus TypeScript and scoped the old linter. The prepared source was unchanged and both
  disabled services stayed off. Publication and review remain pending. B1 follows separately.
  Startup locking, restore and activation remain outstanding. Remove the rehearsal after cutover.
- D12 · 2026-12-13 · B1 requires verified logs and explicit snapshot deletion and time lookups.
  Refuse closed, merged, deleted and missing targets. Accept only complete output versions and
  discard scratch after interruption. Use host/backups/final-migration.ts and
  host/backups/prepare-migration-settings.ts for integration. Naming moved the rehearsal command
  to host/commands/migration-rehearsal-command.ts. B1 is a separate additive PR.
- D13 · 2026-12-13 · Isolated handoff against #3131 at 65166e7f9. Running work preserved
  through version 5 blocked version 6 with open_turn_present, leaving both hashes unchanged.
  The empty-store rehearsal passed both steps. The joint test run passed 59 cases. Repeat on
  the merged revision before publishing B1. Keep the naming team's version 6 SQL when resolving
  the shared store-step append. Extend the rehearsal only after the naming handoff. B6 synthetic
  replay coverage can proceed separately.
- D14 · 2026-12-13 · The isolated B6 rehearsal passed 36 tests and typechecking after using the
  real evidence collector. Preserve the per-window selection and stable tie order recorded in the
  manifest. Keep the test changes with M4. A new storage layout and live conversion remain pending.
- D15 · 2026-12-13 · B8 synthetic probes found stale pack receipts and corrupt job audio passing
  through restore. Keep both paths until verified recovery. The Gemini build stopped at its quota
  limit without a patch. Resume the remaining B8 proof with Gemini after the reported 09:30 Bangkok
  reset on 13 December, checking actual availability first. Do not duplicate the completed probe.
  Continue B1 independently after the naming handoff.

- D16 · 2026-12-13 · #3131 landed at 9ffda01c8. The integrated synthetic rehearsal passed
  through B1, B2 and N2 on the merged base. B1 uses the shared directory checks and verifies
  the prepared database digest after naming. No startup or restore activation.

- D17 · 2026-12-13 · #3132 merged at 56e1ecf5f. Review caught a missing spending cursor for
  closed assignments with shared references. Keep the first log match for closed history and
  refuse ambiguous open work. Both paths have regression coverage. Restore and naming share
  file and directory checks. All 5,541 server tests passed along with voice and repeated tests.
  At joint integration, pin the historical schema and steps through v5, then run the isolated
  naming conversion to v6. Use consistent SQLite snapshots after WAL writes. Keep startup off.
  M2 remains open for the B8 recovery proof under D15. The B6 tests stay with M4.

- D18 · 2026-12-13 · The isolated M19 v3 candidate includes the B5 payment preview change once.
  Use the wire option role for plan starts. All 32 bank-link cases passed. The naming team reported
  674 Swift connector tests passing, including 11 payment tests. A clean v3 replay with B6 tests
  passed 79 tests and 442 assertions. The initial v3 receipt digest was `b6bd9ffff54f`.
- D19 · 2026-12-13 · Naming supplied executable cases for the historical gate. Of the 17 receipt
  inputs, only `model-stage-fixtures.json` changed. All 21 offline composition replays passed.
  The verified digest superseding D18 is
  `afad1e374d15497da1f5d4a5378f9032810a8782d5ed5971d1625c1e393ede60`.
  Keep retirement inputs frozen and recheck drift with naming. Naming owns the single refresh.
  This verification covers offline inputs only. Publication and activation remain on hold.

## Open questions

The exact migration list awaits isolated evidence and explicit approval. Stop on an unmappable record,
missing recording, unknown source version or unsupported mixed-version rollout. Report aggregate counts only.

## Milestones

- [x] M1 Closure proof · D01 D02 D04. Blocked by: none. Trace all writers, persisted caches,
      exports, fixtures and supported server/phone combinations for Matter.Closed.Proof. Server authority
      records/matter-event.ts:52,100 permits owner, code and model. Remove the fourth case in LifeWire
      Models/Matter.swift:209 and the promise in host/http/tools/matter-tools.ts:100 together only if safe.
      Remove the extra Swift proof exception in Kit/Tests/LifeConnectorTests/LifesEnumsTests.swift:156.
      Run this parity test. Exercise owner, code and model through the event parser, fold and wire closed.proof.
      Reject the retired proof at the server event's `by` field. Do not create a second validator for MatterNow.
      Keep Swift UnknownTolerant. Decode retired and future strings to unknown without losing the record or
      attributing closure to the owner. Test all three known proofs and both unknowns, preserve open cases.
      Check MatterProof and MatterFullScreenView for unchanged attribution and references. If payloads lose
      meaning, stop before narrowing and move conversion ahead of removal. Check generated help and fixtures, shrink
      the matching scripts/gates/retiring.json allowance to zero, run the retirement test. No unrelated renames.
- [ ] M2 Inventory and conversion proof · D01 D03. Blocked by: none for inventory, M1 assessment for final scope. Trace every positive retirement
      allowance and search beyond names across server, clients, plugins, voice, prompts, config and restore.
      Follow optional fields, default branches, version switches, SQL and dormant writers to consumers. Classify
      each as remove, convert or retain with proof and test. Check projectMatterLog in store-step and history
      scans in memory/matters/matters.ts separately for current upgrade and indexing needs. Reuse existing
      validators and restore fixtures. Specify raw predicates, count by version, ID/hash invariants, owning
      writer and rollback per store. Rehearse refusal, interrupted resume and idempotence on synthetic copies.
      Restore a pre-anchor store with an open assignment and running turn referencing a step only in the
      historical log outside the recompute window. Before replacing the log, stage resolution against the old
      evidence and verify the destination survives in the new log. Refuse before live writes if unresolved.
      Repeat after interruption. Assert no accidental close, cut, reassignment or dispatch. M3 and M7 must
      pass this fixture and retain the older restore step in agent-service/store/store-step.ts:43–61,100–116.
      Repeat after cutover restoring a pre-anchor backup. Before starting the service, pass the matching verified
      matter-log.pre-rebuild.jsonl to the staged anchor step. Refuse before closeUnmapped if evidence is absent,
      mismatched or incomplete. Cover this in store-step.test.ts, including a running turn after restart.
- [ ] M3 Settings and agent service · D03. Blocked by: M2. Map raw connector false to explicit off before
      strict validation, including restore. Test absent and configured values. In agent-service/store/store-step.ts
      freeze existing ownership precedence before moves, preserve pins, distinguish unresolved and newly opened
      requests. Preserve original provider when uniquely known, unknown model and usage, historical matter cap
      attribution across reassignment and original project end time. Compare answer destinations, turn totals,
      spending stops and open/closed work in agent-service-reads and service tests.
      Propose versioned store steps plus fresh schema parity for turn.runtime (unique session evidence only,
      never default unknown to Claude), turn.cap_matter_id (freeze effective cap including null independently
      of direct matter_id, preserve old cursor semantics) and handed_work.ended_at (assignment closure for
      projects, first qualifying turn otherwise). Test new writes, reassignments and still-open projects through
      closure. Keep project until every open row has a proven completion path. Coordinate Handed.Kind,
      RequestThreadItem and LifesEnumsTests at retirement. Retain joins until exact mappings pass.
      Extend host/backups/final-migration.ts for startup and restore behind the existing lock,
      disabled until approval. Require quiescent writers before staging and fail before starting helpers.
- [ ] M4 Memory and replay · D03. Blocked by: M2. Separate retired read-reply formats from active models.
      Preserve confirmations selected by memory/people/read-replies.ts and observations/extract.ts across
      month boundaries, repeats, low priority and isActionable versus left. Preserve CLI ask timing, quotes,
      correction deletions and pending send outcomes. Exercise replay and restore before retiring parse branches.
- [ ] M5 Audio and backup · D03. Blocked by: M2. Trace TimelineStore, TimelineScanner, Uploader+Backup,
      BackupStore, SyncStore and voice-server backup/jobs. Account for completed unsent imported and pendant
      jobs by identity, hash, source map and receipt. Preserve recoverable pending work and deduplication across
      restart, partial upload and pairing changes. Require byte-equivalent restore and no stranded jobs before
      removing old part reads or endpoint support. Test both sides with BackupTests and server fixtures.
- [ ] M6 Voice history · D03. Blocked by: M5. In voice-server naming, hearings, assignments and export,
      preserve old speaker evidence, unknown transcript state, sample ordering and readable backups. Compare
      candidate IDs and timestamps, ensure no rebilling. Distinguish current pending jobs, external format IDs
      and device protocols from obsolete paths. Keep proven external contracts with compatibility tests.
- [ ] M7 Cutover and verification · D01 D03 D07. Blocked by: M1, M3, M4, M6 and additive M18 for
      joint rehearsal. Removal requires joint M19 readiness, passing proofs and exact owner approvals.
      Verify the M3 coordinator on upgrade and restore before enabling new readers. No destructive
      switch in M2–M6. Require verified backups, quiescent writers, staged validation, rollback rehearsal,
      second run with zero changes, parity across fresh/upgrade/restore, and no unsolicited effects.
      Retire remaining runtime fallbacks only after proof. Ratchet each removed pattern to zero. Document
      retained boundaries and evidence. Run independent intent verification on delivered main.

## Outcome

M1 verified on main at 1c4da04be. Server, Swift and retirement checks passed. No migration or release approved. Report each PR, remaining exceptions and proof separately.

## Debt plan

Size: big
Risk: strict (connector, migrations, backups, memory and spending)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Remove Legacy Architecture Debt (0295dc10-f950-4997-8f1e-133dbf51a301)
Inventory: rg 'MatterEventBy|oldJobs|speakerKinds|firstAssignmentsOf|isActionable ===|HandedKind =' apps scripts/gates.
M1 locations above, including the parity exception. core/settings.ts:112, agent-service-reads/owner-request-assignment-reads.ts:64,
agent-service-turn-reads.ts:25,136,230, memory/people/read-replies.ts:102,
Uploader+Backup.swift:94,181, voice-server/src/naming/naming-queue.ts:153.
Shape: canonical server contracts and store-owned version conversions. Fresh and restored readers converge.
State: none in M1. Later changes require exact mappings and approval. No parallel store or new archive table.
Deletes: unsupported proof, then proven obsolete ownership, spending, history and upload branches.
Behavior: each milestone names its consumers and parity checks. Preserve unsupported historical input for
conversion or fail closed before writes. Never silently drop it.
M1 regression case was matter-closure-proof-parity.
B1 in PR 2 uses the same store steps on an isolated copy. Bind historical evidence to the verified
backup before opening the copy for writes. Resolve each affected open assignment once, rejecting
conflicts, invalid merge chains and missing destinations. Never use ambient memory for staging.
A rejected copy is discarded. Restart from verified inputs if an interrupted copy cannot be proven.
Keep ordinary upgrades unchanged until the coordinator takes over. The naming adapter starts at v5.
Net lines: B1 adds about 970 production lines and 1,100 test and fixture lines. Keep the synthetic
replays with the guard despite the original size estimate. Keep activation out of this change.
Regression case: pre-anchor-restore
