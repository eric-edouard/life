# Readable privacy guide [DONE]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/readable-privacy

Replace the 36,744-word entry point with a plain-language PRIVACYANDSECURITY.md
and a short GitHub SECURITY.md signpost including private reporting and old anchors.
Keep the technical evidence intact in docs/SECURITY.md with adjusted links. Point
README, contributor guidance and public docs metadata to the appropriate level.
No changes to product behavior, defaults or audit verdict criteria.

## Milestones

- [x] Guide · Answer what stays local, what leaves, what can act and what survives deletion.
- [x] Evidence · Retarget the host inventory gate and include all three paths in scoped checks.
  Prove the inventory is unchanged, verify links and test a guide-only and reference-only diff.
- [x] Publish · Prepare the guide and checks for independent review and hosted static.

The full reference body matches after reversing relative link changes. All 28 host and
scope tests passed. The same two instructions-paths tests failed before and after the move.
Verify publication on main after review and CI.

A clearer guide can resolve misunderstandings. It cannot certify every use case.

## Review amendments

List the guide in docs/architecture.md. Include it in instructions-paths, naming,
life-naming and door-measure-checks. Include the reference in the outgoing host
checks. Point the landing page, docs site and both release audit instructions
at the technical reference. Leave historical records and source comments alone.
