# Explain Life’s data and simplify its storage code [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/visualize-memory-and-database-architecture
Work-Outcome: data-map | improvement | developer_tooling
Work-Outcome: storage-ownership | refactoring | platform

A contributor should be able to trace a message from capture to a cited answer or a follow-up, locate the writer and understand recovery. Keep product behavior intact. Capture → Memory → Action describes responsibilities. It does not prescribe three databases or a new directory layout.

## Milestones

- [x] Review · Narrow the draft after independent review.
- [x] Recheck · Review the revised approach and checks once.
- [x] Explain · Publish the reader’s map and correct conflicting documentation.
- [x] Inventory · Derive the technical reference and check coverage.
- [x] Simplify · Remove duplicate paths and identical version reads.
- [x] Verify · Compare outcomes and report any unclassified files privately.

## Phase 1. Explain the architecture

### Change 1. A page people can read

Start `docs/data-architecture.md` with a Mermaid diagram and a fictional appointment change. Trace a captured message through Attention and Matters alongside the slower episode, observation and page path. Show how a reader can reach the source without an agent, how Life owns assignments, wakes, permissions and send approval, and how the agent in T3 decides what to do. Check the example against the actual callers. It is an illustration, with no new model-driven test.

Explain each family's owner, reason for separation, what could be lost and what rebuilding costs. Distinguish the owner's files, archives, durable runtime state and indexes. Include Voice’s API and separate backup, phone stores, bridges, T3, external apps and relay as boundaries. Describe Mac and Windows differences. A separate store should have a reason such as independent ownership, recovery or writing schedules.

Link from the README and docs index. Move storage rationale out of `docs/architecture.md` and link to it from there. Keep record formats in `docs/SCHEMA.md`, operational steps in the backup guide and writer invariants in the rules. Replace stale index versions in prose with a link to the code. Correct the Gmail path to `archive/gmail.sqlite` in the schema, sources guide and mail reader/copier comments. Distinguish the installed state root from a checkout’s `derived/` in affected docs and comments. Check links, diagram rendering and stale claims. This change stands alone.

### Change 2. A reference that follows code

Add a short generated table to the page in a delimited section. Generate only fields supported by code. List registered archives from source descriptors with a store and `archiveDb`, derived paths and rebuild routes from `DERIVED_STORES`, and other host SQLite paths from their owning definitions. Use root-qualified relative names, stable sorting and `slashed` separators. Group sidecars under the database. Keep reasons, recovery costs and external internals in prose. No second inventory or runtime discovery.

Use a synthetic export fixture to verify Life export membership, including retained photo descriptions and agent state, omitted search indexes and T3 home, and the separately staged voice copy. Never infer inclusion from the directory alone. Reuse existing export assertions. The export exclusion in `host/backups/export.ts` covers every derived row. For any other export label, use the result of a named fixture assertion or leave it to linked prose. Do not copy the private exclusion list or change staging to serve the generator. Run generation under isolated test roots with no live settings, paths, data or secrets. Check that committed output matches regeneration on synthetic paths with both separators.

Extend the existing derived-store gate narrowly. Keep its `join(OUT, ...)` coverage. Check literal SQLite paths in `join(LIFE_STATE_DIR, ...)`, `stateFile(...)` and `agentServicePath(...)` against rendered paths. Match multiline calls with multiple segments. Use the actual `memory/photo-descriptions.sqlite` declaration as a positive fixture and an unknown sibling as a negative one. Test unknown and missing entries, duplicates within a root, valid equal basenames in distinct roots, and drift. Limit the additions to production host declarations. Computed paths, aliases and external stores require review. No repository-wide scanner. Run the existing derived-store, source registry, export and backup round-trip tests plus the reference checks.

## Phase 2. Simplify the implementation

### Change 3. Reuse the paths and version reader

Separately, from the live checkout compare a read-only Mac listing of database names and sizes under state, data and archive with the reference. Reuse current metadata where possible. Check historical names such as `unit-quotes.sqlite` and `gmail-send.sqlite` without assuming they exist. Cross-check unexplained files against writers, history and staging metadata. A missing backup entry does not prove redundancy. Report privately, keep output outside the repo and leave unresolved files alone. No Windows host inspection.

Recheck main and run the relevant existing tests on synthetic data before and after the edit. Use `INDEX` and `OUT` from `memory/store/memory-paths.ts` in place of `INDEX_PATH` and `OUT_DIR` in `memory/index/memory-store.ts`. Update every caller and test without aliases. Preserve custom paths and default-only cleanup. Keep the existing `quote-day-index` regression and its sidecar assertions. Verify a custom rebuild leaves the default directory untouched if that branch changes.

Reuse `readUserVersion` from `memory/store/projection.ts` for the equal checks in `memory-store.ts`, `index-writer.ts` and `chat-search-index.ts` where imports and behavior match. Confirm each target version remains nonzero so a missing version and the helper’s zero fallback both fail the comparison. Preserve missing-database handling, per-store version constants and reset decisions. Leave the retired quote cleanup loop alone because `removeProjection` requires the target’s sibling lock. Leave export journals, agent storage, locking and corruption handling unchanged.

Compare the memory-store, index-writer, chat-search-index, projection, imports and derived-store tests. Recheck the generated page and export membership. Reuse unchanged evidence. Record inherited failures and platforms not exercised natively. Revert any edit that changes behavior. No general recovery harness.

## One installation format

Build for a fresh install. The owner’s pilot installation is the known conversion target. None of the three changes needs a stored-format change. No blanket database consolidation or cleanup of live files. If a necessary conversion emerges, inventory affected records and unfinished work, obtain approval for the specific change and follow the [one-time conversion rules](../.claude/rules/memory.md#a-rename-or-a-new-field-backfills). Prove it on a copy, retain a recovery backup, convert once under the designated lock, verify fresh and converted installs share the same shape and resume work, then remove the converter. No shims, parallel readers or fallback paths.

## Review and outcome

The first review of `a6891a9d` requested a narrower baseline, a reference grounded in available metadata and a separate private file check. This revision splits delivery into three independently useful changes and addresses those findings. The second review passed `373ffeff` on `5c86a0191c`. The final clarifications cover multiline paths, export evidence, version comparisons and checking files before cleanup decisions. Removing the existing cleanup would change tested behavior and is outside this refactor.

The new page includes a rendered diagram, a memory file tree and a checked store table. The Mac inventory was compared privately. No files were moved or converted. The shared version reader compares against nonzero versions in all three callers. The default and custom index tests cover cleanup boundaries.

The nine focused suites passed on synthetic data before and after the change, including the Restic round trip. The new reference checks cover regeneration, separators, missing rows, duplicate paths and unknown state stores. Two optional style checks were skipped both times. TypeScript passed. Lint reported two existing console calls and an existing error type on unchanged lines. Windows separators were tested synthetically. No native Windows run or live restore was performed.
