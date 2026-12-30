# One fact in one place: fixes from the fourth separation pass [REVIEWING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/audit-codebase-modularity
Exposure: Strict (plugin permissions, deletions, agent power, card approval)

The owner, 30 Dec 2026: rerun the same audit on fresh main, then fan out to improve it. The audit ran on `9d8c3b79df` with the eight briefs of the [third pass](2026-12-28-separation-of-concerns-third-pass.md).

## Goal

The next change is made in one place, or a check says where else. Real contradictions between copies are fixed first. No new layer, package or facade.

Done when each item below has landed with the test named for it, or is dropped here with a reason.

## Wave 1: four builders, separate files

**A. Memory survives a plugin that is gone** (Strict: deletions)
1. `sourceOf` (`memory/units/sources.ts`) casts a missing descriptor. Reproduced 28 Dec: one stored unit of an unloaded source makes `kindOf` and `publishUnits` throw, which the nightly, episodes and `delete-from-memory.ts` call. Plugins now unregister live, so no restart is needed. Fix: a gone source answers a stored-only descriptor (no `read`) with the `kind` and label it last declared. Remember those where the plugin's other installed facts survive its removal; where the kind is unknown, use the one that hides most on deletion. `isDirect` must not narrow a deletion for a gone source. The builder picks the smallest durable place that a restored backup also has and says why.
   Test: register, publish a unit, unregister, publish again: the unit stays and keeps its kind. Delete words of it: they go.
2. What a card rests on has two copies. `delete-from-memory.ts` counts the message a draft answers or replaces; `visibleCardsOf` (`agent-service/assignments/packet-records.ts`) does not, though its comment says it matches. One function beside the card record, used by both.
   Test: an answered reply card whose target message was deleted leaves the packet.
3. Nothing makes a new stored text honour deletions (missed once: #4815). A gate, `scripts/gates/deletion-coverage.test.ts`: every store in `memory-writers.json` and `DERIVED_STORES` names how it honours a deletion (hidden by key, at read, by time) or why it needs not. A store not listed fails. It checks the named reader really uses that mechanism.
   Test: a made-up unlisted store fails; removing the communication styles from the deletion's reach fails.

**B. Plugins declare what they do** (Strict: permissions)
1. A manifest without `capabilities` may register anything, and its approval card, built from that list, says nothing of it (`plugins/loader.ts` `assertDeclaredCapabilities`). Fix: the field is required with at least one entry; the early return goes. A plugin without it is skipped with a plain reason he can see. `SECURITY.md`, the plugin docs and test manifests follow.
   Inputs: no field, empty list, a listed capability used, an unlisted one used.
2. What a plugin may read is decided in `host/cli.ts`. Move that block to its own host file; no change in behaviour.
   Open: whether his installed plugins all declare it. The three examples do. Checked on the live host before this reaches it.

**C. Agent facts in one table** (Strict: agent power)
1. `run-agent-turn.ts` and `t3-turn-admission.ts` answer "full" for an assignment the owner opened, before the role's own read-only rule in `readAssignmentPower`. No role is known to be opened that way today. Fix: the role's rule is asked first in both. His own ordinary turn keeps its speed.
   Test: an owner-opened assignment of each read-only role gets "reads"; an ordinary one gets "full".
2. Codex, Claude and OpenRouter are mapped to and from T3's driver ids by hand in at least six server files. One table in `core/`, read by the wire, the choices, the diagnostic, reporting and the unions. Phones and Windows setup pages stay as they are. No stored value changes.
   Test: every driver gives its name and back; an unknown one still says "AI provider".
   The other role lists stay: they answer different questions.

**D. The phones say what is true, and Android notices** (iOS and Android together)
1. Backup: both phones say "Backup stopped. Nothing new is copied." even when the copy was made and only its check failed. Show the step's own `reason`, and a title that is true for it. Today's words stay as the fallback.
2. A full pendant: iPhone always says it stopped recording. A Limitless does; an Omi overwrites the oldest. iPhone answers by device. Android is right already.
3. iPhone composer notice: the no voice profile failure is called an unrecognized voice in `RootView`, not in `ThreadView`. One rule in Kit, used by both.
4. Android sends no answer block catalog, so a newer block would vanish on an old app. Send it on typed asks, as iPhone does.
5. Android enums: `FixturesTest.kt` lists 14 of 65 server enums. Every server enum is either compared or named as not decoded. Push kinds are compared with `apps/push-relay/push.ts`.
6. Android has two rules for a typed voice name; one includes the owner. One function, as iPhone's `typedName`.
7. iPhone pages: `RoutePageContent`'s `default: EmptyView()` and the defaults of `isPushed` go, so the compiler asks.
   Tests: one per item, on the function the screen uses; items 5 and 7 by a made-up value or a refused `default`.

## Wave 2, after wave 1 has landed

- **E. Which option needs its proof viewed** is decided three times by two rules: a "Not now" without an icon passes on the phone and can be refused by the server. The server sends it per option; both phone copies go. Strict: it guards approvals. Older phones keep working while the field is added.
- **F. Move stages**: the server sends its labels; the Mac window and Windows page draw them.
- **G. Helper Mac**: the photo limits, config reply and heartbeat are typed once.
- **H. Tidy**: `createStatusReads` takes named dependencies; `LifeSettingsUI` views move into the app; setting names of the two phones agree under a gate; dead paths in `AGENTS.md` and `openspec/`, and the path gate covers `openspec/` and `plan/`.

Later, only when next touched: reminders and plugin chat out of `main-session/`, send routing out of `RootView`, one judge of "what is broken", files of bridged chats as payment evidence.

## Dropped

- The Mac release filter: `2026-12-29-mac-follows-production.md` deletes that code.
- One table for reserved roles: the lists differ on purpose; only the power bypass matters.
- Splitting `LifeThread`, `main-session.ts` or the phone folder knots: no change gets cheaper now.

## For the owner

Not in this work until he answers: deleting the behaviour baseline (after its unasserted safety values get real tests), deleting `tools/life-naming.py`, deleting `artifacts/`, re-pinning the v0.14.0 host contract, and showing Start on matters again, which hides behind automatic assignment, a feature removed on 15 December.

## Milestones

- [ ] Plan review · M0
- [ ] Memory survives a gone plugin · A
- [ ] Plugins declare · B
- [ ] Agent facts · C
- [ ] Phones say what is true · D
- [ ] Wave 2 · E to H
