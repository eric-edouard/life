# Reference for retiring old readers before the first multi-user release

```sh
git grep -nE 'ARRIVAL_CONFIRM_READ|readConfirmedArrivals|RETIRED_MOVE_READS|firstAssignmentsOf|attachLegacyRuntimes|HANDED_END|speakerKinds' -- apps
```

Source audit at `60cd21e23`. These are leads for the [conversion](plan.md), with no approval to change data.
The search locates implementations and tests. It cannot tell which records exist on a particular installation.
Reconcile the [later store changes](../2026-12-10-rebuild-data-changes/) before fixing the conversion list.
Paths below are relative to `apps/server/src/` unless qualified.

## Remove contract drift first

`records/matter-event.ts:52,100` allows code, model and owner as closure proof. The connector still advertises
`legacy` in `host/http/tools/matter-tools.ts:99` and the phone accepts it in
`apps/ios/LifeWire/Sources/LifeWire/Models/Matter.swift:209`. Check persistent phone payloads and the supported
server version before narrowing the decoder. Test all three values across the wire and reject the fourth on both
sides. No new proof may be inferred for an old closure. The conversion already covers the old log and overrides.

## Count these separately on an isolated copy

| Stored case                                                                                | Why it still matters                                                                                                                                                                                     | Condition for deleting the branch                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Raw settings with `connector: false`                                                       | `core/settings.ts:110` converts it to `{off:true}`. Absence defaults to on.                                                                                                                              | Map false before validation. Test disabled, absent and configured settings through startup and restore. Never recover invalid settings by starting with defaults.                                                                    |
| Agent decisions without an owner row                                                       | `desk-reads/decision-owner-reads.ts:37` uses the embedded assignment, then the agent's oldest assignment. Moving work pins old owners in `desk/store/desk-writes.ts:538`.                                | Count explicit, embedded, inferred and unresolved owners separately. Preserve existing pins. Compare assignment and answer destination before and after a move. Stop on ambiguity. Cover a new card before its first assignment too. |
| Completed turns with no model                                                              | `desk-reads/desk-turn-reads.ts:16` looks up runtime by session reference. A runtime identifies a provider, not a model.                                                                                  | Separate missing and conflicting references from unique matches. Preserve unknown usage. Compare provider totals, billed amounts and spending stops. Never fabricate a model from a provider.                                        |
| Handed work of kind `project`                                                              | `desk-reads/desk-turn-reads.ts:207–229` ends it at assignment close. Other work ends on the next qualifying turn.                                                                                        | Preserve end time and open status explicitly before removing this branch. A rename to `other` changes the result.                                                                                                                    |
| Stored model replies for `conflict`, `connection`, `arrival_trigger` and `arrival_confirm` | `records/read-reply.ts:10–39` excludes all four from new questions. Confirmations still select units for extraction through `memory/people/read-replies.ts:92` and `memory/observations/extract.ts:473`. | Count by kind. Preserve original replies and references. Compare selected unit IDs across replay windows, including old `isActionable`, later `left` and repeated confirmations. Do not translate confirmations into appointments.   |

## Keep the behavior at the boundary

- Historical asks still supply CLI timings and quotes through `host/cli.ts:329` and `host/cards/asks.ts:94`.
  Preserve those outputs if the ledger projection changes.
- Old voice results still contribute naming evidence through `apps/voice-server/src/naming/naming-queue.ts:152`.
  Keep original model output. A current projection must yield the same candidates without another model call.
- Device protocol variants, stable event IDs and versioned upgrade steps have external readers or restore duties.
  Removing them requires separate evidence that every supported device, retry and backup still works.

## Release proof

Compare a fresh install with a converted fixture using the same current readers. Restore an older backup through
the same conversion before starting services. Repeat conversion and require zero further changes. Reject an
unrecognized shape before writing. Check that no send, agent dispatch or notification results from replay.
Only then retire runtime branches, keeping old fixtures at the conversion boundary. Follow the existing
[backup, approval and rollback procedure](plan.md) for any real store.
