# One fact in one place: fixes from the fourth separation pass [IMPLEMENTING]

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
1. `sourceOf` (`memory/units/sources.ts`) casts a missing descriptor. Reproduced 28 Dec: one stored unit of an unloaded source makes `kindOf` and `publishUnits` throw, which the nightly, episodes and `delete-from-memory.ts` call. Plugins now unregister live, so no restart is needed. Fix: a gone source answers a stored-only descriptor (no `read`) with the `kind` and label it last declared. Remember them in `memory/plugin-sources.jsonl` (`{at, name, kind, label}`, one line when a plugin source's differs from its last): `memory/` is what a backup and a restore carry beside the units; `plugins/` is not in the export. `writeUnits` appends it, already under the memory lock, before it writes a plugin source's units; registering holds no lock, so it writes nothing. A new additive store: no migration. An older unit with no line reads as `chat`, the kind whose deletion reaches furthest (people, styles, 1:1). `isDirect` goes through `sourceOf`, so a gone source follows the rule of one that cannot tell a group (`others <= 1`), as while it was loaded: the deletion asks with 0 and is told yes. It never answers a flat yes, which would pin a group on one person in its other callers.
   Test: register, publish a unit, unregister, publish again: the unit stays and keeps its kind. Delete words of it, with a remembered kind and with none: they go, and reach the same people and styles as while it was loaded.
2. What a card rests on has two copies. `delete-from-memory.ts` counts the message a draft answers or replaces; `visibleCardsOf` (`agent-service/assignments/packet-records.ts`) does not, though its comment says it matches. One function beside the card record, used by both. It keeps the `!isOwnerComposedMessage` guard: a draft the owner wrote himself never hides because the message it answers was deleted.
   Test: an answered reply card whose target message was deleted leaves the packet; one the owner composed stays.
3. Nothing makes a new stored text honour deletions (missed once: #4815). A gate, `scripts/gates/deletion-coverage.test.ts`: every store in `memory-writers.json` and `DERIVED_STORES` names how it honours a deletion (hidden by key, at read, by time) or why it needs not. A store not listed fails. It checks that the named reader calls that mechanism's own function, so a claim alone fails.
   Test: a made-up unlisted store fails; removing the communication styles from the deletion's reach fails.

**B. Plugins declare what they do** (Strict: permissions)
1. A manifest without `capabilities` may register anything, and its approval card, built from that list, says nothing of it (`plugins/loader.ts` `assertDeclaredCapabilities`). Fix: the field is required with at least one entry; the early return goes. A plugin without it is skipped, and Settings, Plugins and `plugin status` say in plain words that it must be updated to say what it does, never a raw schema error. `SECURITY.md`, the plugin docs and test manifests follow.
   Inputs, each allowed or refused by a test: no field; empty list; a listed capability used; an unlisted one used; a `command` plugin and an in-process one; `live_voice` alone (it returns before the usual registration); `chat` with and without its block; `events` in the manifest without the capability; the `annotations` and `pill` calls.
2. What a plugin may read is decided in `host/cli.ts`. Move that block to its own host file; no change in behaviour.
   Checked on the live host, 30 Dec: every installed plugin declares it, as do the three examples, so none stops loading.

**C. Agent facts in one table** (Strict: agent power)
1. `run-agent-turn.ts` and `t3-turn-admission.ts` answer "full" for an assignment the owner opened, before the role's own read-only rule in `readAssignmentPower`. No role is known to be opened that way today. Fix: one synchronous check beside `readAssignmentPower` (reminder, `peers`, `plugin_chat`, `host_update`), asked first in both. His own ordinary turn keeps its speed.
   Test: an owner-opened assignment of each read-only role, and one with a reminder, gets "reads"; an ordinary one gets "full".
2. Codex, Claude and OpenRouter are mapped to and from T3's driver ids by hand in at least six server files. One table in `core/`, read by the wire, the choices, the diagnostic, reporting and the unions. Phones and Windows setup pages stay as they are. No stored value changes.
   Test: every driver gives its name and back; an unknown one still says "AI provider".
   The other role lists stay: they answer different questions.

**D. The phones say what is true, and Android notices** (iOS and Android together)
1. Backup: both phones say "Backup stopped. Nothing new is copied." even when the copy was made and only its check failed. Show the step's own `reason`, and a title that is true for it. The unchecked copy takes the server's own title ("Backup couldn’t be checked", `backupWordsOf`). Today's words stay as the fallback, and where tests and the glossary pin them.
2. A full pendant: iPhone always says it stopped recording. A Limitless does; an Omi overwrites the oldest. iPhone answers by device. Android is right already.
3. iPhone composer notice: the no voice profile failure is called an unrecognized voice in `RootView`, not in `ThreadView`. One rule in Kit, used by both.
4. Android sends no answer block catalog, so a newer block would vanish on an old app. Send it on typed asks, as iPhone does.
5. Android enums: `FixturesTest.kt` lists 14 of 65 server enums. Every server enum is either compared or named as not decoded. Push kinds are compared with `apps/push-relay/push.ts`.
6. Android has two rules for a typed voice name; one includes the owner. One function, as iPhone's `typedName`.
7. iPhone pages: `RoutePageContent`'s `default: EmptyView()` and the defaults of `isPushed` go, so the compiler asks.
   Tests: one per item, on the function the screen uses; items 5 and 7 by a made-up value or a refused `default`.

## Review

Plan review of `00b6603b38`: reshape, four blockers (where a gone plugin is remembered, the owner-composed guard, the capability inputs and words, the reminder). All folded in above. A1's storage and `isDirect` differ from what the reviewer proposed, so they were rechecked at `752b0ca0da`: passes, with the small file cached rather than read per unit.

## Wave 2, after wave 1 has landed

- **E. Which option needs its proof viewed** is decided three times by two rules: a "Not now" without an icon passes on the phone and can be refused by the server. The server sends it per option; both phone copies go. Strict: it guards approvals. Older phones keep working while the field is added. After D (it builds on the Android enum check).
- **F. Move stages**: the server sends its labels; the Mac window and Windows page draw them.
- **G. Helper Mac**: the photo limits, config reply and heartbeat are typed once.
- **H. Tidy**: `createStatusReads` takes named dependencies; `LifeSettingsUI` views move into the app; setting names of the two phones agree under a gate; dead paths in `AGENTS.md` and `openspec/`, and the path gate covers `openspec/` and `plan/`.
- **I. Close the known gaps** of the deletion gate, first of this wave: `people-inferred.jsonl` (reachable, by reading the code: delete one message of a chat, or cut words in it, and a guessed person's card on an open matter still carries the quote; deleting the whole conversation drops it), `supersessions.jsonl` (`why`), `verdicts.jsonl`, `unresolved.jsonl`, `mentions`. Each honours a deletion at read; `KNOWN_GAPS` ends empty. Strict. After A.

Later, only when next touched: reminders and plugin chat out of `main-session/`, send routing out of `RootView`, one judge of "what is broken", files of bridged chats as payment evidence.

## Found on the way

- **A plugin edited after approval keeps its approval** (there before this work). `plugins/state.json` remembers an install id, not what was approved, so a changed `capabilities` or `permissions.memoryRead` takes effect at the plugin's next start with no new card. Not started: asking again is a new approval rule, so it is the owner's to choose.
- **`mentions` keeps message text after a deletion** (`memory/people/mentions.ts`, there before this work). Its readers use only who was mentioned and counts, so no deleted words were found to reach a screen or a model; a deleted message can still count as a mention. A3 lists it as a known gap.
- **Two more stores ignore deletions** (review of #6732, there before this work): the topic tags of a deleted conversation (`verdicts.jsonl`) still count in a person's "Often talk about" and on area pages, and a name Life could not place (`unresolved.jsonl`) is read without checking its unit. Listed as known gaps by A3's gate, with `people-inferred.jsonl` and `supersessions.jsonl`; item I closes them.
- Eleven or more capabilities, only reachable with duplicates, show the wrong sentence. Fix when that file is next touched.

- **#6730 and #6731 broke three tests on main** (`tick-budget`, `source-names`, `plugin-actions`), which their builders called unrelated or did not run, and I did not check. Repaired by another thread in #6734. From now on a failure a builder calls unrelated is run on the base before merging.

- **#6732 and #6733 broke two more gates on main**, which the hosted static group does not run: `baselines` (`KNOWN_GAPS` never registered; repaired by #6740 of another thread, which also covered `PluginSource`) and `ios-life-store` (repaired by #6739, `7b93af83db`). From now on run all of `scripts/gates` before each merge and compare with main. `query-plans` failed before this work (`9d8c3b79df`).

## Follow-ups

- The name of a guess whose evidence was all deleted still shows as a speaker (`changes.ts` `readObservation`), a page name (`night-reads.ts`) and a mail recipient (`phone-memory-hits.ts`), as before this work. One place to fix it: `people.names`.

## Dropped

- The Mac release filter: `2026-12-29-mac-follows-production.md` deletes that code.
- One table for reserved roles: the lists differ on purpose; only the power bypass matters.
- Splitting `LifeThread`, `main-session.ts` or the phone folder knots: no change gets cheaper now.
- Moving the `LifeSettingsUI` views into the app (from H): two rarely changed views, used once each; no change gets cheaper.
- The path gate over `plan/` (from H): 317 files of history, whose old paths are true of their day.

## For the owner

Not in this work until he answers: deleting the behaviour baseline (after its unasserted safety values get real tests), deleting `tools/life-naming.py`, deleting `artifacts/`, re-pinning the v0.14.0 host contract, and showing Start on matters again, which hides behind automatic assignment, a feature removed on 15 December.

## Milestones

- [x] Plan review · M0
- [x] Memory survives a gone plugin · A (#6732, merged as `4d14f9eeb0`)
- [x] Plugins declare · B (#6731, merged as `e6e5d79d97`)
- [x] Agent facts · C (#6730, merged as `1377983b24`)
- [x] Phones say what is true · D (#6733, merged as `1be908831c`)
- [ ] Deletion gaps · I (#6737, review clear at `8e47e79a29`; merged main and one gate line at `e00df95e9c`, re-check running)
- [x] Move stages · F (#6736, merged as `0480e1eac4`)
- [x] Helper Mac · G (#6735, merged as `3527e468c0`)
- [x] Proof viewed, per option · E (#6738, merged as `b1b59f8de9`)
- [ ] Tidy · H (building on `refactor/tidy-one-fact`)
