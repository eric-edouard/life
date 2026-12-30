# Privacy upgrade rehearsal

This is a release checklist. Record results for the exact candidate before promotion. Use synthetic data, disposable keys and intercepted requests. No user contact, live conversion, deployment or new telemetry.

Use one runtime for fresh and upgraded installs. Preserve tested forward conversions and restore paths. Convert valuable old state once at the supported boundary with approval and recovery proof. Leave unchanged formats alone. Avoid parallel readers, permanent migration flags, recurring reconciliation and routine setup chores.

## Rehearsal matrix

Record one result per combination with the candidate commit, source version or fixture, host and client builds, OS, update order, interruption point, expected and observed outcome, evidence link and remaining blocker. Distinguish source checks, synthetic tests, packaged tests and hardware results. Unknown stays open.

| Starting point | Exercise | Required result |
| --- | --- | --- |
| Fresh install | Start twice with no settings, credentials or backup. Pair and save choices. | Defaults are truthful. The second launch preserves every choice. |
| [v1.7.0](https://github.com/eric-edouard/life/releases/tag/v1.7.0) | Upgrade in place with absent, off, on and partial choices. Keep an existing recovery key and queued work. | No surprise prompts, credential rotation, new consent or duplicate execution. |
| v0.12 settings, [v0.14](../fixtures/migrations/v0.14) and [v1.5](../fixtures/migrations/v1.5), plus every supported forward step | Skip intermediate releases. Compare migrated schemas with fresh and run admission twice. | Preserve pairing, history, unsent captures, synced photos and pending obligations. No second conversion. |
| Production v1.7.5 and actual rolling build | At review, production pointed to `7319b5512b`. Record installed build and feed separately from public release and tags. Repeat upgrade and reconnect. | Same checks as public. A tag alone proves neither distribution nor installation. |
| Mixed versions | Cross Mac and Windows hosts with iPhone, Android and Mac app. Upgrade host first, then repeat client first. Test helper Macs in both orders where supported. Respect minimum host versions for phone updates. Verify incompatible client-first updates wait for a compatible host. Disconnect, restart offline and reconnect. | Old peers ignore additive hints or omit unsupported controls. Preserve permissions, subscriptions and work. A lost reply never authorizes replay. |
| Interrupted update | Stop before any write, during conversion and after the first durable write. Restart twice. | Preflight failure leaves originals usable. After the write boundary, resume forward or enter repair with verified backups. |
| Older backup | Restore into a fresh isolated host and attempt restore on an occupied host. | Migrate in staging before publishing. Keep newer history intact. Warn that later hidden content can return. |

Follow [continuous upgrades](2026-12-22-continuous-updates-and-migrations.md), [compatible updates](2026-12-29-compatible-updates.md) and [helper updates](2026-12-29-host-brings-helpers-along.md). Keep all supported forward steps. Apply the [storage rules](../.claude/rules/memory.md) to the final diff and run the [migration gate](../scripts/gates/data-migration-gate.test.ts).

## Storage changes and downgrade limits

- **A, additive.** Compared with v1.7.0, optional `voice.speechModelsConsent`, submitted request `plugin` and appointment reply `cancelled` require no backfill. Absent speech consent grants nothing. Once present, older strict readers can reject these records. Preserve both true and false.
- **B, derived.** Treat the Apple read cache as disposable. Refresh disposable Apple settings cache entries without recent AI activity. Rebuild changed projections deterministically and verify retained owner state.
- **C and D, breaking changes and retirement.** No credential conversion here. For any breaking store change require approval, a verified backup before mutation, an atomic forward step, validation, repeat-run and fresh-schema parity. Stop producing retired fields before conversion. Keep readable history and wire fallbacks.
- **E, semantic processing.** No paid calls, historical reprocessing or destructive cleanup as part of this privacy upgrade. Apply new filtering prospectively. Keep originals.

Compare [source shape](../scripts/packaging/rollback-shape.ts) with the final Mac appcast and ZIP resource and Windows full feed entry and package resource using the [release check](../scripts/release/check-rollback-shape.ts). Reject missing or mismatched evidence. With each speech choice written, force an upgrade failure and verify forward repair keeps it. Never drop the preference to satisfy an old reader. In v1.7.0 both [Mac](../apps/mac/Sources/MacRecovery/Observation.swift) and [Windows](../apps/server/src/host/windows/recover-update.ps1) restrict rollback after preflight when shapes differ. Verify the actual packaged recovery paths. Never automatically downgrade across a durable write or restore an older snapshot over newer changes.

## Feature checks

1. **[Privacy and reporting](2026-12-29-privacy-choices.md).** Missing stays off. Preserve explicit false and existing ID and time pairs. Explain that earlier automatic enables cannot be distinguished from explicit ones. Setup consent stays separate. Only a fresh supported read with both ongoing fields absent can invite a first answer. Test partial answers, simultaneous devices, lost reply, skip, refusal, stale cache, offline and an older host. Preserve the first saved answer without rotating IDs or asking again after refusal. Skip writes nothing. No event backfill or positive tracking IDs imported from backup. Never roll back to automatic enablement. Check hide-on-read, targeted cleanup and restore warnings.
2. **[AI routes](2026-12-29-ai-egress.md).** Preserve selected provider, account, spend, revocations and explicit opt-outs. Recommend privacy-preserving routes and show retention or uncertainty. Respect informed choices including non-ZDR. No global strict requirement or switch. Never widen access or silently substitute another route. Test a saved engine whose plugin is unavailable. Keep the saved choice until changed. Pause unavailable approved routes without consuming retries. Revoke during retry and compaction, then verify authorized work resumes once. Recent AI activity is volatile, limited to 50 direct attempts. Hide on disconnect or background until a current paired read succeeds. Never infer delivery from an attempt.
3. **[Host storage](2026-12-29-host-storage.md).** Exercise existing and restored keys, interrupted Move, stale Resume, same-computer retry and offline Android recovery. Hold OS credential conversion pending signed upgrade, unattended reboot and new-machine recovery on both hosts.
4. **[Agents](2026-12-29-restricted-agent-execution.md).** Preserve authorized Full Access and ongoing work. Test revoked grants, read-only child delegation, resumed tasks and offline peers. A stop request does not prove remote exit. Never replay a send. Keep unverified isolation disabled.
5. **[Live Activities](2026-12-29-encrypted-activities.md).** Mix sender, relay and reader versions in both orders with cached retries and retained tokens. Hold encryption activation until trusted pairing, payload parity, locked hardware delivery, restore replay resistance and downgrade protection pass. Never return encrypted state to a plaintext writer.
6. **[Vault](2026-12-29-source-secret-protection.md).** Check redaction in summaries, across page boundaries and in time clips. Preserve originals, source IDs, offsets, deletions and payment flows. No bulk rewrite or automatic secret copying. Keep preservation disabled pending authenticated enrollment, replacement and recovery proof.

## Evidence and stop conditions

On 30 December 2026 the public GitHub release was v1.7.0. Its Mac and Windows feeds both declared shape `39e7a177…81f0`. The source rehearsal reproduced at `5702f3d162` produced `fda24f49…1feb`. A synthetic comparison of the v1.7.0 and current Voice schemas accepted absence on both. Only the current schema accepted both explicit values. The Mac recovery test passed the write-boundary case. The synthetic migration gate passed 26 tests and the source shape test passed 11 assertions. These checks do not establish candidate package identity, signed upgrade, installed rolling versions, hardware protection or all mixed-version combinations. Repeat against the final candidate.

Stop promotion on lost data, unexpected sends, weaker consent, broken pairing, unreadable backups, duplicate work or unsafe recovery. Pause affected work and repair forward if old readers or writers cannot safely use current state. Preserve the evidence and the latest verified backup.
