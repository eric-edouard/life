# Reconnect historical conversations without changing their evidence [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/retire-historical-chat-reader
Base: 494deb82ae
Work-Outcome: historical-chat-continuity | improvement | platform

Find earlier direct messages on the right person's page while preserving each original chat, citation and action destination. New users should never have to install, connect or open the retired client. Keep one format for all installations. The initial import already copied history into the network archives. Do not replay it or rewrite room IDs.

## Milestones

- [x] Review · Check the plan against actual readers, writers and safeguards.
- [x] Inventory · Prove recovery and measure identity dependencies privately.
- [x] Match · Explain each conversation and attachment on the restored copy.
- [x] Rehearse · Compare identities and stop on the first unsafe difference.
- [x] Conversion · Review the proposed one-time backfill and prove its exact effects.
- [x] Apply · Run only the approved changes once on the pilot.
- [x] Retire · Verify the installed result before removing obsolete code.

## 1. Recover and measure first

Planning and review authorize no live changes. First deliver a private report from a read-only inventory and isolated rehearsal. Keep personal data, counts, mappings, paths and tooling outside the public repo. Publish only synthetic fixtures and general rules. Follow the [archive](../.claude/rules/sources.md), [memory](../.claude/rules/memory.md#a-rename-or-a-new-field-backfills) and [directory](../.claude/rules/acts-and-sends.md#only-the-owner-writes-truth) rules.

- Inventory the pilot from the live checkout. Fingerprint the retired store, registered archives, media, bridge membership, enabled sources, directory, memory, indexes and affected runtime state. Record outcomes per version. Take a fresh encrypted Life backup and separately protect the retired store and needed omitted inputs in owner-only encrypted storage. [Export](../apps/server/src/host/backups/export.ts) stages only registered archives. Use SQLite online backup including committed WAL data. Keep capture running. Restore into isolated roots, reject links or absolute paths back to live data, and verify integrity, hashes, counts and citations. No connected accounts, network, live services or model calls in rehearsal.
- Compare each version against the network's recorded cutoff. Check room, event, time, direction, content, edits, reversions, deletion, normalized sender and file IDs. Require one-to-one evidence for independent captures with clock skew. Check reader visibility after `asReadOf` and deletion masks. Preserve and report unexplained differences. Block any retirement that depends on them.
- On identical copies run [identity resolution](../apps/server/src/memory/people/name-reading.ts) with and without the retired handle parser. Compare both spellings of every affected handle, other sources sharing a key and every conversation scope. Count changed outcomes separately for owner statements and exclusions, contacts, inferred people, and already judged names. Check directory results too. Exact directory handles use only the first two keys. Compare resolved person, evidence tier and folds, including unresolved cases.

**Decision before matching.** A handle is already covered only if it resolves correctly without the parser. If many depend on it, or even one would lose evidence without an authorized remedy, keep the current reader in place. Return a scoped one-time conversion proposal for the affected records, with provenance, writer, rehearsal and rollback, for separate review and approval. Do not turn model guesses into owner statements, add a new fallback, or ask the owner to classify the archive. Independent recovery and matching can continue.

## 2. Establish what each match means

[Messaging](../apps/server/src/host/messaging/chat-list.ts) groups all apparent direct chats for the same resolved person across networks. Its [person page](../apps/server/src/host/messaging/chat-page.ts) uses the same rule. A room match is evidence for an identity decision only. No room mapping is stored. Write nothing when both handles already resolve correctly without the parser. Keep the unmerged view and original chat keys.

For rooms without live membership, [the reader](../apps/server/src/sources/bridges/bridged-chats.ts) counts distinct incoming sender strings. Record the current and proposed person-page membership for **every** chat affected by a handle.

| Evidence | Outcome |
| --- | --- |
| Confirmed direct chat with one sender | When comparing rooms require the same network and account, stable peer identity, independently confirmed direct membership on both sides and corroborating history. Propose a missing identity only if unique and uncontradicted. |
| Group with one speaker, or membership uncertain | May already appear on a person's page. Report existing mistakes separately. Block any change that creates or extends a false grouping. An identity correction cannot repair room classification. |
| No incoming sender, or multiple spellings of one sender | The reader sees zero members or a group. Preserve individual history and report the gap. A person correction cannot change the member count. |
| Group, ambiguous peer, conflicting accounts or recycled handle | Preserve baseline and withhold the proposal, including any global correction affecting it. |
| Missing successor or disabled bridge | Preserve the archive. Record availability separately. Never reconnect an account to establish a match. |

Names, normalized handles and timestamp overlap alone are insufficient. Exclude redactions, repeated boilerplate and notices as peer evidence. Batch only consequential identity questions privately. Messaging resolves without conversation scope. Only an explicit owner statement with proven global scope can justify a new global `this-is` via [the owner correction door](../apps/server/src/host/matters/correct-matter.ts). Never bulk-edit the directory, fabricate inferred records or widen a scoped statement.

No new deep-link routing. The newest member drives the merged open link. Verify the actual member and [supported destination](../apps/server/src/sources/shared/networks.ts), including app-only fallback for LINE. Record any unmet exact-link needs. A historical chat can appear in `sendVia` but cannot gain authority to send. Test refusal for an absent room through [Matrix sends](../apps/server/src/sources/matrix/matrix-send.ts).

Check attachment versions and the latest record shown by both readers. Distinguish metadata, thumbnails and original bytes. Look for provable matches in local media, permitted imports and recoverable backups. Never match by filename alone. Preserve deletion masks. Preserve missing-file metadata. Distinguish never cached from formerly available where evidence permits. Report unavailable items and protect verified recoveries separately under encryption. Any new binding or archive addition needs its own plan and approval.

## 3. Prove the proposed change

Compare baseline, proposed records with today's reader, and proposed records with the parser removed. Test individually and together.

- **Memory.** Check `isSameNameOrHandle`, people folds, pages and [episode inputs](../apps/server/src/memory/episodes/episode-people.ts). Compare `answeredBy`, `unknownIn` and `oldGuessesIn` on affected units and a synthetic next arrival in either spelling. Require zero newly requested judgments, lost exclusions or unintended splits. Compare proposed inputs without calling a model. Check promotion to owner-confirmed status, search invalidation and any new page rebuilds.
- **Messaging.** Test each table case. Compare merged and individual pages, pagination, search, attachments, replies, citation targets, deletion masks, duplicate visibility, marks and read points. Require exactly the approved membership changes. Distinguish pre-existing gaps from regressions.
- **Authority.** Compare actual drafts, approvals, recipients, project chat keys, open Matters, waits and wake eligibility, including person filters. Block unintended expansion, misrouting or lost obligations. Stub transports. Require zero sends, receipts, joins, wakes and model calls.

## 4. Apply only what is safe

Give the owner the exact proposed changes, omissions, unresolved links, recovery proof and rollback before any live edit. Require approval of the inventory and the actual statements. For each append, demonstrate reversal on the copy first. A negative assertion can permanently exclude someone and does not undo a positive assertion. If the supported writer cannot restore prior behavior and provenance, withhold that change and report it.

Use the designated writer and its locking rules from the live checkout. Revalidate inputs and destinations immediately before each write. Skip changed items and recompute. Any stored conversion needs separate approval and a single locked run. Check the existing log against the private receipt before retrying an interrupted append, including a crash before the receipt. Stop on failure. Use only a rehearsed, authorized recovery. Never overwrite subsequent capture or roll back unrelated work.

## 5. Retire precisely

After restart, restore a new backup on a clean isolated host. Repeat the full private comparison on post-apply data with the exact removal candidate before landing it. Check fresh setup, links, source registration and documentation for a retired-client dependency. Test a fresh install. If there are no writes, run the same comparison on a fresh snapshot. Keep the reader if any dependent case remains unresolved.

- **Remove when proven safe.** The retired handle parser, obsolete explanatory comments and its behavior baseline entry. Preserve regression intent in the identity, contact, episode, owner-request and model-context tests, including who.test.ts, episode-people.test.ts, same-person.test.ts, answer-owner-request.test.ts, model-context.test.ts and contact-people.test.ts. Leave no converter in the shipped app.
- **Keep.** The [cutover filter](../apps/server/src/sources/bridges/bridged-reads.ts) and its table suppress overlapping bridge backfill in existing archives. Fresh stores start with an empty table. Keep the [Instagram import matcher](../apps/server/src/sources/instagram/instagram-export-copy.ts), the project room certainty rule in [read-truth.ts](../apps/server/src/memory/identity/read-truth.ts), [send guard](../apps/server/src/agent-service/runtimes/send-guard.ts), bridge protocol keys and upstream attribution. Test cutoff boundaries and the export exception. Removing the cutoff requires a separately approved way to preserve visibility.
- **Preserve.** The retired database stays offline and intact. Never delete or move it under this plan. Physical removal requires explicit authorization overriding the archive rule and verified independent recovery.

## Review record

Fable requested changes to draft `508b8bc8`. This revision replaces room linking with person-level evidence, measures parser dependencies before removal and names the archive behavior that must remain. Fable passed revision `8683a571` for inventory, matching and rehearsal. Keep the reversal gate. A new forward-only assignment requires a separate explicit decision before Apply. Without that approval, withhold it and keep the parser if needed.

## Outcome and next decision

The isolated restore and reader comparisons are complete. Removing the parser changed which people own conversations and which names memory considers answered. Adding both spellings indiscriminately to existing guesses still changed person groupings. Both candidates failed before Apply. No new identity statement, conversion, archive change or parser removal is part of this delivery.

Keep the existing reader until a separately reviewed conversion preserves every unaffected fold, owner statement, evidence reference and pending action. Resolve conflicting identities with the owner first. Rehearse only confirmed changes, preserve original provenance, require specific approval before writing and repeat the post-apply checks above. Leave unresolved media references intact.

The link check found an independent bug. One ghost with JSON null identifiers discarded all portals for its network. Handle absent, invalid and mixed identifier lists per row. Verify an existing portal still opens via its supported thread link and an unknown room still has no portal. No destination is inferred from historical identity. The archive export reference now states which files need separate protection.

## Amendment after the isolated comparison

This section supersedes the stop on changed groupings **only for verified duplicate LINE identities**. The first delivery left the parser intact. The owner wants the builder to reconcile accounts and backfill the current format. Stop before a live change without approval for its exact scope. Keep personal decisions and all conversion inputs private.

1. Establish equivalent account keys independently of room routing. Accept only the historical LINE sender envelope with an exact, case-sensitive encoded localpart. Verify the encoding round trip. Reject bot names, display names, collisions, unrelated sources and conflicting owner evidence. For each changed chat require the same peer ID on one current bridge portal, a single incoming sender whose saved name equals the historical chat title, the same profile name on both sides, and no competing account or group evidence. Check message overlap where available. A homeserver room alone proves nothing. Never use a room to redirect a send.
2. Freeze the results privately. An owner-only change file carries the minimum line count and each approved line number, original and replacement bytes and both SHA-256 digests. Bind approval to its digest, this installation and a compiled converter version. Record the actual release commit in the recovery receipt only. Show the owner the exact inventory, grouping changes, uncertainty about one-speaker groups, recovery and temporary writer permission. The historical account match permits a proposed fold despite missing old room membership only on the owner's explicit acceptance of that residual risk. No mapping enters the product.
3. Preserve the earlier owner statement and its scope. If removing the parser would lose its authority, the only exception to §4's reversal requirement is a separately approved forward-only spelling of that statement. Show the exact handle, person, scope and note identifying the earlier statement. A later statement can redirect it but cannot retract it. Require the owner's explicit yes to that exact text. Prove the append alone leaves today's readings and folds unchanged. With the parser still present, run `bun life memory correct` through [recordHisCorrection](../apps/server/src/host/matters/correct-matter.ts) once from the live checkout, outside the installed conversion. Before any attempt recheck the original and the log for conflicts or a completed append, including after a crash. Never widen scope, invent owner evidence or re-append. Withhold the conversion if authority is unresolved.
4. Use a temporary [installed startup step](../apps/server/src/memory/ledger/convert-instructions-v2.ts) in its own module. [Watcher startup](../apps/server/src/host/watcher/watch.ts) is its sole caller. Missing approval silently does nothing, including on fresh installs. [isAppState](../apps/server/src/core/platform.ts) means a checkout targets the app state and must **refuse**. Also refuse a checkout targeting live owner data even with alternate state. A checkout can rehearse only on a copy. Only the installed app on the matched installation may apply with verified private approval. Attempt `locked` once. A busy lock returns `null`, skips the write and retries at the next watcher start. Never loop, wait for the lock or fail startup. Both formats work with the existing reader throughout. Stale or invalid inputs leave the old reader and services running and report a private refusal. The owner must approve adding `memory/people/convert-inferred-handles.ts:convertInferredHandles` to the existing always-locked `people-inferred.jsonl` row in [memory-writers.json](../scripts/gates/memory-writers.json). Cite that dated approval in the [rebuild record](../docs/plans/2026-12-10-rebuild-data-changes/) and regenerate the [writer table](../.claude/rules/memory.md). No lock exception. Keep authority to write the owner statement out of this module.

   - Under lock revalidate recovery, the approved payload, line count floor, unique line indices, original or completed digests, relevant owner evidence and current identity inputs. Reject mixed, missing, reordered or edited target lines and any new row sharing an affected key, comparing `keysOf` on all its names and handles against both spellings of every pair. Preserve unrelated appends byte for byte. Never infer pairs in the converter. Validate every line against `InferredPerson`. Require identical line count and order and unchanged bytes except for additions at the end of `namesAndHandles`. Each addition must be the exact LINE spelling paired by the conversion release's exact localpart capture with an existing entry on that line. Reject repeats and anything else. Preserve the original first entry, IDs, evidence and confidence.
   - Protect the original, use `writeWhole` once and `commitMemory` for only that file. Already fully applied means no rewrite. Check the commit after interruption, including a nightly commit that already included it. Test installed versus checkout paths, alternate state, a busy lock and later retry, fresh setup, invalid or stale approval, unrelated and conflicting appends, crashes before and after commit, repeat and recovery. Rehearse restoring just the approved lines under lock with the same checks, preserving later work. Retain the reader through pilot verification.
5. On the isolated copy compare baseline, correction alone, both changes and the exact removal candidate. Require each historical duplicate to fold into its active person and every active destination to remain stable. Verify §3 including search invalidation and any new page or model work. Scan all networks for uncovered parser-dependent handles in owner exclusions, card handles and already judged names. Check `isRuledOut`, both spellings and all relevant scopes. Stop on any unapproved difference. Repeat on a fresh restored backup after installation. Then remove the parser, converter and temporary writer entry together, regenerate the table and verify §5. Keep the private change file, approval, receipts and exact conversion release commit with the recovery backup. Restoring an older backup requires replay from that commit with the same checks before advancing. Preserve the archive cutoff.

### Conversion review and handoff

Fable passed amendment `5c72a0e6` after revisions to the owner correction door, line approval, installed-only guard and lock handling. Use the compiled helper check and refuse a checkout even when its state is redirected. Test a new case-variant collision using intersecting lookup keys. The private comparison verified the target folds, evidence tiers and judgment inputs. Merged rows can become visible when a filtered conversation joins visible history. Include any such change in the owner's decision. Individual filters and destinations stay intact.

On 20 Dec 2026 the owner approved the complete private inventory, the exact forward-only statement and the temporary writer. Rehearse the approved implementation and recovery before live use. Verify the installed result before retirement.

### Outcome

The installed [conversion release](https://github.com/eric-edouard/life/pull/3948) applied the approved replacements once. The result and the owner statement matched their approved bytes on a fresh encrypted restore. With network membership held constant, only the approved conversations changed people. On the same restored records the retired parser made no difference to resolution, person references or judgment inputs. The temporary writer, startup step and parser are removed together. Recovery from older snapshots uses the [conversion record](../docs/plans/2026-12-10-rebuild-data-changes/2026-12-20-inferred-handles.md).
