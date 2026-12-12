# Retire legacy Life states [REVIEWING]

Created: 2026-12-13
Updated: 2026-12-13
Branch: t3/remove-legacy-architecture
Thread: 0295dc10-f950-4997-8f1e-133dbf51a301
Worktree: t3-6c559316-637a235900185d00
PRs: none

## Objective

A new install and a converted installation use the same current models. Preserve recordings, evidence,
deletions, spending limits, request ownership and pending actions. Loading or restoring old data must
never trigger a new send, dispatch or notification. Require proof for each remaining compatibility path.

## Current state

Naming landed. Baseline 5c88ab2e8. Independent plan review first. No implementation or live conversion yet.
The coordinator owns this plan. Hand off M1 only after resolving review findings. Each later batch
requires its predecessor on main and reviewed conversion details before changing a stored shape.
Use one PR per milestone unless over 1,500 handwritten changed lines or 100 changed test files.
Split by store or producer/consumer with each intermediate head safe. Keep gates with their change.

## Decisions

- D01 · 2026-12-13 · Owner. Prefer clean current models even when conversion is necessary. Review before Gemini builds.
- D02 · 2026-12-13 · Agent. Naming owns terminology. This effort owns residual behavior and stored compatibility.
- D03 · 2026-12-13 · Agent. Extend the [final conversion](../docs/plans/2026-12-10-final-archive-migration/plan.md)
  and [reader inventory](../docs/plans/2026-12-10-final-archive-migration/2026-12-12-legacy-readers.md).
  Reconcile [subsequent changes](../docs/plans/2026-12-10-rebuild-data-changes/) against current readers.
  Preserve historical bytes and supported restore paths. Use synthetic fixtures first. No live writes,
  owner-data copies, model backfills, prompt bumps, archive DDL or release in this assignment.

## Open questions

The exact migration list awaits isolated evidence and explicit approval. Stop on an unmappable record,
missing recording, unknown source version or unsupported mixed-version rollout. Report aggregate counts only.

## Milestones

- [ ] M1 Closure proof · D01 D02. Blocked by: independent review. Trace all writers, persisted caches,
  exports, fixtures and supported server/phone combinations for Matter.Closed.Proof. Server authority
  records/matter-event.ts:52,100 permits owner, code and model. Remove the fourth case in LifeWire
  Models/Matter.swift:209 and the promise in host/http/tools/matter-tools.ts:100 together only if safe.
  If old payloads can still reach decoding, stop before narrowing and move conversion ahead of removal.
  Never invent evidence. Test all three real closed payloads and a rejected fourth in Swift and server,
  preserve open cases and unknown fields as currently supported. Check generated help and fixtures, shrink
  the matching scripts/gates/retiring.json allowance to zero, run the retirement test. No unrelated renames.
- [ ] M2 Inventory and conversion proof · D01 D03. Blocked by: M1 assessment. Trace every positive retirement
  allowance and search beyond names across server, clients, plugins, voice, prompts, config and restore.
  Follow optional fields, default branches, version switches, SQL and dormant writers to consumers. Classify
  each as remove, convert or retain with proof and test. Check projectMatterLog in store-step and history
  scans in memory/matters/matters.ts separately for current upgrade and indexing needs. Reuse existing
  validators and restore fixtures. Specify raw predicates, count by version, ID/hash invariants, owning
  writer and rollback per store. Rehearse refusal, interrupted resume and idempotence on synthetic copies.
- [ ] M3 Settings and agent service · D03. Blocked by: M2. Map raw connector false to explicit off before
  strict validation, including restore. Test absent and configured values. In agent-service/store/store-step.ts
  freeze existing ownership precedence before moves, preserve pins, distinguish unresolved and newly opened
  requests. Preserve original provider when uniquely known, unknown model and usage, historical matter cap
  attribution across reassignment and original project end time. Compare answer destinations, turn totals,
  spending stops and open/closed work in agent-service-reads and service tests before removing fallback joins.
- [ ] M4 Memory and replay · D03. Blocked by: M3. Separate retired read-reply formats from active models.
  Preserve confirmations selected by memory/people/read-replies.ts and observations/extract.ts across
  month boundaries, repeats, low priority and isActionable versus left. Preserve CLI ask timing, quotes,
  correction deletions and pending send outcomes. Exercise replay and restore before retiring parse branches.
- [ ] M5 Audio and backup · D03. Blocked by: M4. Trace TimelineStore, TimelineScanner, Uploader+Backup,
  BackupStore, SyncStore and voice-server backup/jobs. Account for completed unsent imported and pendant
  jobs by identity, hash, source map and receipt. Preserve recoverable pending work and deduplication across
  restart, partial upload and pairing changes. Require byte-equivalent restore and no stranded jobs before
  removing old part reads or endpoint support. Test both sides with BackupTests and server fixtures.
- [ ] M6 Voice history · D03. Blocked by: M5. In voice-server naming, hearings, assignments and export,
  preserve old speaker evidence, unknown transcript state, sample ordering and readable backups. Compare
  candidate IDs and timestamps, ensure no rebilling. Distinguish current pending jobs, external format IDs
  and device protocols from obsolete paths. Keep proven external contracts with compatibility tests.
- [ ] M7 Cutover and verification · D01 D03. Blocked by: M6 and exact owner approvals. Use the existing
  app-owned locked conversion, or implement missing pieces before enabling new readers. No destructive
  switch in M2–M6. Require verified backups, quiescent writers, staged validation, rollback rehearsal,
  second run with zero changes, parity across fresh/upgrade/restore, and no unsolicited effects.
  Retire remaining runtime fallbacks only after proof. Ratchet each removed pattern to zero. Document
  retained boundaries and evidence. Run independent intent verification on delivered main.

## Outcome

Pending. No migration or release approved. Report each PR, remaining exceptions and proof separately.

## Debt plan

Size: big
Risk: strict (connector, migrations, backups, memory and spending)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Remove Legacy Architecture Debt (0295dc10-f950-4997-8f1e-133dbf51a301)
Inventory: rg 'legacy|oldJobs|speakerKinds|firstAssignmentsOf|isActionable ===|HandedKind =' apps scripts/gates.
M1 locations above. core/settings.ts:112, agent-service-reads/owner-request-assignment-reads.ts:64,
agent-service-turn-reads.ts:25,136,230, memory/people/read-replies.ts:102,
Uploader+Backup.swift:94,181, voice-server/src/naming/naming-queue.ts:153.
Shape: canonical server contracts and store-owned version conversions. Fresh and restored readers converge.
State: none in M1. Later changes require exact mappings and approval. No parallel store or new archive table.
Deletes: unsupported proof, then proven obsolete ownership, spending, history and upload branches.
Behavior: each milestone names its consumers and parity checks. Preserve unsupported historical input for
conversion or fail closed before writes. Never silently drop it.
Net lines: M1 estimated +35 / −4 including tests. Re-estimate later PRs from M2 inventory.
Regression case: matter-closure-proof-parity
