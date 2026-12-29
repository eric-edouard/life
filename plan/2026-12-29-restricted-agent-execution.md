# Restricted agent execution [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/agent-isolation-permissions

Keep background and plugin work within its assigned authority without reducing full computer access or changing approvals.

## Milestones

- [x] Delegation · D01. Enforce the existing no-helper rule at the Life credential boundary.
- [ ] Host isolation · D02. Hold OS enforcement for separate review and simultaneous synthetic task proof on macOS and Windows.

## Delegation, revision 1

At c19c7a4 the T3 hook refuses delegation on reads turns, but the tool server issues child credentials for any live root power. Patch 0015 authenticates child lineage. Keep that trusted check. In session-tool-credentials require a full root at issuance and verification of child keys, invalidate children on downgrade, retain root reads. In agent-tool-server reject a present empty child header instead of treating it as a root. Keep unmarked root requests unchanged. No new authority from a header. Document in SECURITY.md.

Test synthetic simultaneous full and reads grants, wrong keys and agents, child chaining, downgrade and re-upgrade, revoke, missing and blank markers, permitted full child and denied reads child at HTTP. Compare existing credential, guard and server tests before and after, including plugin and approval behavior. No extra I/O or stored change. Revert and restart to undo. This protects the delegated route only.

## Host isolation, pending design

Assignment power already distinguishes stranger-only work, reminders, peers, updates and plugin chat from full work. Plugin chat gets connector reads or no tools. Reads may use role-specific Life tools and schema discovery. Full workers retain shell, files, network and local account access under existing guards. Keep provider sign-in and model traffic in trusted T3. Its shared process and per-turn hooks provide no OS sandbox. Establish a separate launch boundary for untrusted execution before claiming same-user protection. Test denied private files, credentials, direct network and messaging alongside permitted Life reads, card approvals, full computer tasks, provider login, cancellation and restart on both hosts. Compare success and latency. Do not change server-wide environment, deploy, migrate data or enable unverified restrictions.

## Delegation evidence

Independent plan review passed revision 1. Synthetic baseline issued a child key to a reads root and served the agent tool list. After the change both routes return 401 with no tools for marked reads children. Root lists and full children still include agent context or connector day reads as appropriate. Connector lists exclude to-do writes. Credential, tool server, guard and plugin turn files passed locally (46 tests). Six embedded plugin integration cases skipped without a built T3. No OS isolation claim.
