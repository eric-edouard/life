---
paths:
  - "apps/server/src/memory/**"
  - "apps/server/src/personal/**"
  - "apps/server/src/records/**"
  - "apps/server/src/agent-service-reads/**"
  - "apps/server/src/agent-service/store/store-step*.ts"
  - "apps/server/src/host/night/**"
  - "apps/server/src/host/backups/**"
  - "apps/server/src/host/matters/**"
  - "apps/server/src/host/search/**"
  - "apps/server/src/host/acts/asks.ts"
  - "apps/server/src/host/acts/change-todo-item.ts"
  - "apps/server/src/host/acts/deletion-door.ts"
  - "apps/server/src/host/outputs/appointments-calendar.ts"
  - "apps/server/src/host/watcher/style-refresh.ts"
  - "apps/server/src/host/watcher/todo-list-read.ts"
  - "apps/server/src/host/commands/memory-command.ts"
  - "apps/server/src/host/commands/nightly-command.ts"
  - "apps/server/src/host/commands/rebuild-derived.ts"
  - "prompts/**"
---

# Memory: writers, deletions, migrations, reads

## Memory is append-only and expensive

Never hand-edit or wipe `memory/`, except appending his corrections or labels. Every write to it comes from the one
named writer of its file, under the lock (`always`) or as single synchronous append calls; `memory-writers.test.ts` checks
it (G1), and that a module exporting a writer exports no read, nor a read module imports one (G2):

<!-- WRITERS: generated from scripts/gates/memory-writers.test.ts; edit the table there -->
| File | Its named writers | Lock |
|---|---|---|
| `appointment-events.jsonl` | `host/outputs/appointments-calendar.ts:appendEvent` | single synchronous append calls |
| `appointments.json` | `memory/appointments/build-appointments.ts:appointments` | always |
| `closeness.jsonl` | `memory/people/record-closeness.ts:recordCloseness` | always |
| `communication-styles/*` | `memory/communication-styles/communication-styles.ts:writeStyle` | always |
| `corrections.jsonl` | `memory/corrections/record-corrections.ts:recordCorrections` | single synchronous append calls |
| `requests-for-owner.jsonl` | `memory/needs-owner/answer-submitted-request.ts:answerSubmittedRequest`, `memory/needs-owner/answer-submitted-request.ts:recordDoneSeen`, `memory/needs-owner/answer-submitted-request.ts:settleOnAnswer`, `memory/needs-owner/answer-submitted-request.ts:settleRunOnAnswer`, `memory/needs-owner/answer-submitted-request.ts:storeReadTimeVoid`, `memory/owner-requests/purchase-attempts.ts:recordHandOver`, `memory/owner-requests/purchase-attempts.ts:recordPurchaseResult`, `memory/owner-requests/owner-request-after-answer.ts:failMissedScheduledSend`, `memory/owner-requests/owner-request-after-answer.ts:rateSubmittedRequest`, `memory/owner-requests/owner-request-after-answer.ts:recordPartsDeleted`, `memory/owner-requests/owner-request-after-answer.ts:unscheduleSubmittedRequest`, `memory/owner-requests/owner-request-after-answer.ts:withdrawAnswerInTurn`, `memory/needs-owner/submit-owner-request.ts:appendWithdrawals`, `memory/needs-owner/submit-owner-request.ts:submitRequestForOwner`, `memory/needs-owner/submit-owner-request.ts:keepDraft`, `memory/needs-owner/submit-owner-request.ts:markRuntimeApprovalContinued`, `memory/owner-requests/record-delivered.ts:recordDelivered`, `memory/needs-owner/owner-request-revision.ts:askRevision`, `memory/needs-owner/owner-request-revision.ts:stopRevision`, `memory/owner-requests/owner-request-send.ts:appendOutcome`, `memory/owner-requests/owner-request-send.ts:sendInTurn`, `memory/needs-owner/hand-edit.ts:editDraftByHand`, `host/updates/convert-retired-plugin-icons.ts:convertRetiredPluginIcons` | single synchronous append calls |
| `episodes/*` | `memory/episodes/episodes.ts:writeDay` | always |
| `extracted.jsonl` | `memory/observations/record-reading.ts:recordReading` | always |
| `files.jsonl` | `memory/units/record-files.ts:recordFiles` | single synchronous append calls |
| `histories/*` | `personal/histories.ts:write` | always |
| `icon-picks.jsonl` | `memory/ledger/pick-icons.ts:pickIcons` | single synchronous append calls |
| `imported.jsonl` | `memory/intake/record-imported.ts:recordImported` | always |
| `instructions.jsonl` | `memory/matters/apply-instruction.ts:appendOwnerInstruction`, `memory/matters/convert-daily-todo-limit.ts:convertDailyTodoLimit`, `memory/matters/convert-instructions-v2.ts:convertInstructionsToV2` | single synchronous append calls |
| `learned-skills.jsonl` | `memory/observer/change-learned-skill.ts:changeLearnedSkill`, `memory/observer/learn-skills-writer.ts:learnSkills` | single synchronous append calls |
| `ledger.jsonl` | `host/acts/change-todo-item.ts:attempt`, `host/acts/change-todo-item.ts:changeTodoItem`, `host/acts/change-todo-item.ts:setAutoAdd`, `host/acts/asks.ts:ask`, `host/watcher/todo-list-read.ts:readTodoList`, `memory/matters/convert-daily-todo-limit.ts:convertDailyTodoLimit` | single synchronous append calls |
| `matter-log.jsonl` | `memory/matters/matter-writer.ts:appendMatterEvents` | single synchronous append calls |
| `observations/*` | `memory/observations/record-reading.ts:recordReading` | always |
| `pages/rejects.json` | `memory/pages/pages.ts:buildOne` | always |
| `people-contacts.jsonl` | `memory/people/record-contact-people.ts:recordContactPeople` | always |
| `people-inferred.jsonl` | `memory/episodes/record-inferred.ts:recordInferred` | always |
| `personas/*` | `personal/personas.ts:personas` | always |
| `plugin-sources.jsonl` | `memory/units/record-plugin-source.ts:recordPluginSources` | always |
| `project-situations/*` | `memory/pages/project-situations.ts:projectSituations` | always |
| `publications.jsonl` | `memory/units/record-publication.ts:recordPublication` | always |
| `read-replies/*` | `memory/people/store-reply.ts:storeReply` | single synchronous append calls |
| `situations/*` | `memory/pages/situations.ts:situations` | always |
| `state:passages.sqlite` | `memory/units/passage-writer.ts:preparePassages`, `memory/units/passage-writer.ts:publishPassageRows`, `memory/units/passage-writer.ts:preparePassageTexts` | always |
| `state:period-cursors.sqlite` | `memory/units/period-writer.ts:openPeriodCursors`, `memory/units/period-writer.ts:writeChats`, `memory/units/period-writer.ts:writeCursor`, `memory/units/period-writer.ts:refreshDirectory`, `memory/units/period-writer.ts:writeCells`, `memory/units/period-writer.ts:prepareChangedPeriods`, `memory/units/period-writer.ts:forgetPeriodConsumer`, `memory/units/period-writer.ts:dropDryCopy` | always |
| `supersessions.jsonl` | `memory/observations/record-reading.ts:recordReading` | always |
| `told-life.jsonl` | `memory/units/record-told-life.ts:recordToldLife` | single synchronous append calls |
| `unresolved.jsonl` | `memory/observations/record-reading.ts:recordReading` | always |
| `verdicts.jsonl` | `memory/units/record-verdicts.ts:appendVerdicts` | always |
| `zones.jsonl` | `memory/time/note-zones.ts:noteZones` | always |
<!-- /WRITERS -->

What each writer is for, and a line is never rewritten:

- `corrections.jsonl`: `recordCorrection`, `recordCorrections` (`memory/corrections/record-corrections.ts`), and
  `deleteFromMemory`, the only builder of a `deleted` line.

- `ledger.jsonl`: `changeTodoItem`, `setAutoAdd`, `ask`, the sync pass (`inbound`). The `read_memory_changes` cursor
  counts its lines: a line never moves.
- Check preference revisions and append under `withInstructionLock`. Recheck under that lock after matching and honor Undo across every predecessor before dismissing open work.
- `instructions.jsonl`: `appendOwnerInstruction` (`memory/matters/apply-instruction.ts`; amendments use `replaces` and consolidations add `alsoReplaces`), called only by
  `applyInstruction` (`memory/matters/apply-instruction.ts`, every door's one way in), read by the code effects'
  readers (`instructionsFor`, `instructionsNow`), as words by every deciding model (`standingInstructionsFor`), and
  whole by the action log (`readActionLog`, each line with his words). Its v1 → v2 conversion
  (`convertInstructionsToV2`, his yes of 17 Dec 2026) runs once at Life's start (`convertInstructionsAtStart`, before the watcher, the night and the agent service), whole, under the lock with a backup, then is deleted.
  `convertDailyTodoLimit` (his yes of 22 Dec 2026) appends one line at Life's start, before the settings drop `autoAddDaily`: his recorded words, else Life's own line marked `via: "converted"`; a limit of 0 is one `auto_add` off line in `ledger.jsonl` instead.
- `publications.jsonl`: `recordPublication`, from `publishUnits`.
- `plugin-sources.jsonl`: `recordPluginSources`, from `writeUnits`, before writing a plugin source's units when its kind or label differs from its last line.
- `icon-picks.jsonl`: `pickIcons` (`memory/ledger/pick-icons.ts`; matters' and asks' icons, steps' lines).
- `matter-versions.jsonl`: retired history, never read or written; `init` makes none. Old corrections' version keys
  and `keptMatterVersions` remain parseable but have no matter reader.
- `matter-log.jsonl` (#2443), matters' one live store: `appendMatterEvents` (`memory/matters/matter-writer.ts`: validated on the touched index rows under the index lock, a busy index refuses `busy`; Life's `revised`/`watch` that change nothing are refused), his
  controls (`recordMatterControl`), and the step endings of ended records (`endStepsOnRecords`, from the to-do ledger's
  writers and `recordHisCorrection`); single-line synchronous appends of narrow `MatterEvent`s, read through the SQLite
  matter index (`matter-index-reads.ts`, backed by `projectMatterEvents`: his event on a field beats Life's later ones
  on it; Life never closes on the raising line alone; after his reopen, a close of Life's needs a raw ref newer than
  it). The writer alone, never the fold, refuses Life's drop of a protected matter without his word or proof, and lowering its `followedFor` (`isLettingGoProtected`); on a matter not judged yet, an arrival or an episode may only say one of the four, or `instruction` on a line of his own it cites (`isLiftingProtection`); what he asked for (`isAskedForMatter`: its `origin`, or an `owner-step:` key with no reason, a key no revision replaces) is never judged `instruction` or `none`, and `instruction` newly stored needs a reply owed or the id of an instruction shown in that run (`isInstructionUnfounded`). The night's look alone may judge an inferred one `none`, written with its mark (`lookedAt`, `lookMarkOf`). His tick or removal of a to-do item is his act and closes its matter, a closing one too, once no step is left (`closeOnTickOf`); an item a list only lost ends nothing, in the log or on screen (`isTickedOrRemoved`). A model's event rests on its run's reads (`evidence`: a raw read, no made-up long number). Delivery marks live
  outside memory in `LIFE_STATE_DIR/memory/matter-deliveries.json` (`recordMatterDelivered`, `matter-delivery.ts`; missing file
  baselines open matters as delivered now). The gate reads
  indexed `MatterNow` (`readGateMatters`: arrivals, open requests, assignments and automatic assignment), adding the hidden closure's
  mark at read (`HiddenClosure`: channels, people and close instant, never words) so a new matter echoing a deleted
  closure within 30 days reads `private`, unless strong, high impact and with a deadline. Life's reading (title,
  evidence, impact, delivery, deadline, areas, next step, unknowns, sources with quotes, key, policy, next look) is the
  `opened` and `revised` events'; his feedback, rejected closures and dismissals are `control` events
  (`feedback`, `reject_close`, `dismissed`; retired `notified`, `legacy` and `pin` kinds are removed). A matter is admitted
  only when Life owes a result (his ask, an agent on his words, or an obligation inferred from raw evidence with an
  identifiable ending); an owed observation
  alone stays his step. Every open matter carries a watch, a step he owes, or a live lease (`uncarriedOpenMattersOf`).
  Readers read the matter index (`matter-index.ts`), never the whole log: one rebuildable derived SQLite store (`LIFE_STATE_DIR/memory/matter-index.sqlite`, WAL, never exported, keyed on `PRAGMA user_version`) with one row per matter (`id`, `position`, `status` `open`/`closing`/`closed`/`merged`, `merged_into`, `primary_ref`, nullable integer `latest_ref_at`, integer `changed_at` (the sweep reads open, closing and recently closed rows by it, never the closed history), folded `MatterNow` JSON including revision, holds, accepted event ids), the projection engine's cursor and `deletions` stamp (`memory/store/projection.ts`), and `log_refs` (so unrelated deletions never rebuild). By-id and by-key reads distinguish an absent matter (`undefined`) from an unavailable log or an index holding no matters (`null`); the agent service closes no assignments on the latter. Grow and full rebuild each run in one `BEGIN IMMEDIATE` transaction (re-reading `user_version` and the cursor inside it); a kept non-`opened` event naming an absent matter triggers a full rebuild in that transaction.
  A read of an index that already covers the log and the deletions (`readCovered`: version, cursor and stamp checked in the snapshot it reads) takes no lock and writes nothing, on a kept read-only connection (opened per read on Windows, where a kept one would block another process's rebuild). Each connection that writes, and corrupt-file recovery, holds the sibling `.lock` through close (`withSyncLock`); lock timeout or SQLite busy answers a read from the last committed snapshot and refuses a write as `busy`, never reading the log whole. Custom logs default to `<log>.sqlite` inside the index readers. Extraction's read uses the partial `latest_ref_at` index: null for merged/dropped matters, else the newest source or first step-ref instant, compared numerically with its earliest input unit/message instant.
  Remaining whole-log readers are counted by `scripts/gates/retiring.json` (#2881); controls and Undo read the index, with Undo authorized by its accepted end event id and restoration events citing it (`undoes`).
- `read-replies/`: only through `storeReply` (`memory/people/store-reply.ts`), by the night's reads and, by day, voice naming
  on arrival and appointment extraction.
- `observations-restored` corrections lift outdated facts after Reopen/Undo; historical `matter-reopened` lines stay readable for observations but WritableCorrection refuses them at correction writes.
- `requests-for-owner.jsonl`: `recordHandOver` and `recordPurchaseResult` (`memory/owner-requests/purchase-attempts.ts`), `answerSubmittedRequest` and `recordDoneSeen` (`memory/needs-owner/answer-submitted-request.ts`; sends: `sendOnAnswer`, `memory/owner-requests/owner-request-send.ts`, its `send-started` and outcome lines, and a remainder card's `asked` and `delivered` lines),
  `withdrawDraftsAnsweredInChat` (`memory/needs-owner/answered-himself.ts`), `editDraftByHand` (`memory/needs-owner/hand-edit.ts`), `askRevision` and `stopRevision` (`memory/needs-owner/owner-request-revision.ts`), `withdrawRequestsForDeletedSources`, the gate's `recordDelivered`,
  `convertRetiredPluginIcons` (his yes of 2 Jan 2027: whole, at Life's start, under both locks with a backup),
  `withdrawAnswer`, `rateSubmittedRequest` and `recordPartsDeleted` (`memory/owner-requests/owner-request-after-answer.ts`), `submitOwnerRequest` and the withdrawals (`memory/needs-owner/submit-owner-request.ts`). Every line
  is the current schema. His typed card's `asked` line carries `origin: typed` (written only from the
  connector's flag, never from a request's body) with its silent `delivered` line in the same append; a remainder card's
  `asked` line its `remainderOf` and `since`, in the same append as its silent `delivered`; his hand edit a `draft-edited`
  line on the same card, with a silent `delivered` when the gate had not delivered it;
  a send blocked by a message its `SendFailed.wrote.id` and `sameSecond`. His Send's
  preemption keeps the `withdrawn` reason "he sent a newer draft into its chat instead", for new-message drafts only; a
  card that gives way to one he asked the main session for has its own (`ASKED_LIFE_INSTEAD`, 22 Dec 2026), so its asker hears it. No `sends.jsonl`.

Code rewrites only `units/`, `episodes/<day>.jsonl`, `situations/`, `project-situations/`,
`personas/`, `communication-styles/`, `histories/` (a month or story only by its re-read), `appointments.json` (whole),
and a migration's backfill (`communication-styles/` also holds chat styles and mail styles: written only by `memory/communication-styles/communication-styles.ts` under
`locked`, from the night and from `host/watcher/style-refresh.ts`, the one maker of a style want; a read never writes a style, it appends
a want to `LIFE_STATE_DIR/style-wants.jsonl` under `oneAtATimeAcross` (the want-leaving reads live in `memory/communication-styles/record-style-wants.ts`), which the maker's rewrite takes too). The three situation folders and `personas/` prune stale files; `communication-styles/`
and `histories/` never remove a file.

## What he deletes is one correction, applied at read

- `unit_quotes` inside `LIFE_STATE_DIR/memory/index.sqlite` is the cursor-maintained ref-to-day index (`readUnitQuoteDaysIndexed`, `memory/index/memory-store.ts`; replaces `unit-quotes.sqlite`). Deletion seeks quoted ids and rebuilds only reached days, grouped into consecutive runs.
- `LIFE_STATE_DIR/memory/index.sqlite` ([schema version](../../apps/server/src/memory/index/memory-store.ts)) holds raw JSONL mirrors (`episode_lines`, `observation_lines`, `extracted_lines`, `supersession_lines`, `unit_lines`, `unit_quotes`, `ledger_lines`, `owner_request_lines` / `owner_request_cards` / `owner_request_refs` / `owner_request_acts`; a card's `is_settled` and acts are the one card fold's, `CARD_FOLD`) maintained by the projection engine's cursors (`memory/store/projection.ts`, the one JSONL→SQLite mirror) alongside projected search tables maintained by one incremental `reindex()`. Deletions and corrections stay applied at read time.
- Deleting a message also reads again the later-day units whose `quotes` name it (`planDeletion`).
- A deletion is one `deleted` line in `corrections.jsonl`, never a rewrite of `memory/`.
- A deleted unit keeps its stored row (`writeUnits` carries it over raw): it alone says which conversation a deleted chapter was. Every read of units leaves it out (`undeleted`).
- A source still has the words of a unit he deleted whole, and the deletion names the unit alone: `gather` and `voiceUnits` never build it again, and a model reads spoken conversations through `readSpokenConversations`, which leaves its turns out.
- A conversation summary with no voice store to ask (voice off, rebuilding) hides when made before a deletion on a day it covers, or one that recorded no day (`isMadeBeforeDeletionOn`), and always on a day a whole unit was deleted (`hasDeletedUnitOn`).
- Every read of words goes through `deletedWordsOf`, of a source's messages through `deletedReadOf`. What was read
  from deleted words is gone, never replaced (`isDeleted`).
- A send path reads the source raw, as he approved it (`draft-send.ts`).
- A deletion's matter layers read the SQLite matter index; `matterEventsReachedOf` matches the log's individual
  events by bare or channel-qualified evidence refs, rejected closures, quoted and written words, and `said`.
  The door records reached event ids among its refs; taking an opening hides its matter, another event alone does not.
  A rejected-closure pin keeps its other refs when one is deleted; the index tracks every ref for invalidation.
  Old version keys and `keptMatterVersions` stay parseable only; a deletion never reads version history.
- Its one door is `deleteFromMemory` (his token, the main session on his words, `bun life memory delete`, one of `OWNER_WRITES`: never a registered agent): a preview,
  then the write only on its digest.
- A saved line (`msg:told-life|told-life:<at>`) goes alone and whole, with its question and what cites it, on his
  phone's word only (`DeletionHostReads.mayRemoveSavedLine`, never a request's field). Its day's unit stays, so no other
  line's facts go. A matter event citing the unit goes only when its quote is in no remaining line.
- The cards' lock covers the "already deleted?" check, the record and the withdrawal, never the reread or the to-dos.
  Once a deletion stands nothing makes the call throw: a to-do left on the list is `todoError` and one report.
- One of his instructions he deletes (`ins_…`, a bare ref like `obs_`) is one `deleted` correction naming its id, hidden
  at read (`isGone`, `instructionsNow`), its line never rewritten and nothing cut from other layers; it reads no day
  again and rebuilds no index.
- Copies outside `memory/` are hidden at read: his instructions (`instructionsFor`) and the Life thread's entries
  (bound to the preview digest; `readLifeConversation`, blanked by `agent-service/main-session/thread-deletions.ts`; an answer never writes back onto one), and an agent's quiet line quoting them (`quiet:<assignment>@<rev>`: that line only, found with the agent service off too;
  hidden by `quietLineOf` and the thread, deleted by the agent service's tick).
- A reminder goes with the ask that set it, or when it holds the words he deletes (`rem_…`, shown in the preview): hidden at read (`reminder-reads.ts`), then stopped and blanked with its ring by the agent service's tick (`blankDeletedReminders`), so it never rings again, and what it waits for is closed with it.
- For cuts, word-only matches remain visible unless selected by ID. Only matching quiet lines and matter events are selectable this way.
- Text a model wrote from his words and kept (a situation, a persona, a history, a communication style, a day's record)
  has a key in `shownKeyOf`; the door records it and its one reader hides it until it is made again (`isHiddenUntilRedone`).
  Text kept in Life's state from several such layers may instead store when its inputs were read, and be hidden by any
  deletion since (`hasDeletedSince`) until they are read again: a person's portrait (`readPersonPortrait`) and,
  once its texts moved on, the top of their page (`readPersonNow`), no key. The note Life hands a worker beside his words
  (`context`, `readForwardedOwnerAsk`) is hidden so for good, and the action log and the change feed never show it.
  A new kind of stored text joins one of the two, with a case in `personal/deletion-hides-derived.test.ts`. A stored unit's people are
  unresolved: map them with `unitNow` before matching a page.
- An appointment read from them is left out at read (`readStoredAppointments`, `readArrivalAppointments`); its calendar
  event follows `acts-and-sends.md`, "His calendar".
- The words stay in their sources, backups and git history; no code purges them (`docs/SECURITY.md`).

## Hidden sources: read doors only

His "hide it from memory everywhere, keep the raw archive, reversible" (21 Dec 2026) is one setting,
`memory.hiddenSources`, changed by `changeSetting` alone; no correction, no `memory/` write. Filtering happens at memory's
read doors only (`isSourceHidden`, `memory/corrections/hidden-sources.ts`): units, `unit_lines` and passages by their
`source`, episodes through their units, observations by `source.channel`, matter steps by their source (a matter left
with no step goes, `visibleMatterBookOf`), voice turns and conversation summaries with `voice`. The matter rows' cache
key carries the hidden list. Builders, writers and every `inputs` digest are raw, so summaries (situations, pages,
personas, histories, matter bodies) may mention a hidden source while it stays hidden. Never inside `Deletions`,
`deletedReadOf`, `deletedEventsOf` or `deletionsNow()` (capture's own readers), never in a writer's read (`writeUnits`,
`gather`, `publishTodayUnits`, `heldDaysOf`). `scripts/gates/hidden-sources.test.ts` lists the doors and files every
other reader as raw.

## The voice server's chapter units stay as stored

Facts, his fact-check answers and corrections cite them (his decision). Never wipe or rebuild them; one
goes only with its conversation (`frozenUnits`, `units.ts`).

## Changing stored data? (Unified 5-category flow)

Owner ruling (22 Dec 2026, `plan/2026-12-22-continuous-updates-and-migrations.md`): Life upgrades continuously across users and backups. Runtime code reads only the current schema (zero runtime shims); fresh installs and upgraded installs run the exact same code. Keep all supported forward migration steps across releases; retire a generation only once a tested upgrade and restore path exists.

Pick the category that matches your change, then follow its exact path:

| Category | What changed | What to do | Gate / proof |
|---|---|---|---|
| **A. Additive** | New `.optional()` field on a strict record, new `BLOCKS` kind (`CATALOG` bump + plain `fallback`), additive `ARCHIVE_INDEXES` | **Zero migration.** Absent on old records must be truthful. Assess forward readability and downgrade safety independently (an optional field still breaks an older strict reader once emitted). | `scripts/gates/data-migration-gate.test.ts` passes automatically against frozen fixtures. |
| **B. Derived / projection** | `index.sqlite`, `matter-index.sqlite`, `period-cursors.sqlite`, `chat-search.sqlite`, `watch/voice.sqlite`, `chat-filter-readings.json` | **Bump `PRAGMA user_version`** (`openProjection`) or `STORE_VERSION` (`voice-store.ts`, preserving Life-owned `seen_at`/`marks`/`button_presses` and `requireCaughtUp`). Deterministic rebuild, $0. | `data-migration-gate.test.ts` + `derived-stores.test.ts`. |
| **C. Breaking durable store** | Rename, removal, or tightening on `settings.json`, `memory/*.jsonl`, `agent-service.sqlite`, `packages/voice-db`, or iOS `SQLite.swift` | 1. Inventory affected records & open obligations; get owner approval.<br>2. Add an idempotent forward step in the **store's own owner module**: `STORE_STEPS` + `STORE_VERSION` (`agent-service/store/store-step.ts`), Drizzle SQL (`packages/voice-db/src/migrations/`), iOS `SQLite.migrate()`, or the designated `memory/` / `settings` converter.<br>3. Take a pre-migration backup (`backUpDb` / dated copy), write atomically (`writeWhole`), commit `memory/` (`commitMemory`), guard against checkouts (`isAppState`), and validate the final schema.<br>4. Confirm `scripts/packaging/rollback-shape.ts` covers the touched schema & converter. | `data-migration-gate.test.ts` + `store-step.test.ts` (converted fixture === fresh install parity + idempotency). |
| **D. Retiring a field or wire block** | Deleting an old `BLOCKS` kind or removing a field from a strict disk schema | **Two-step sunset:** (1) stop producing in prompts/tools while `CATALOG` / `Life-Protocol` degrades gracefully on wire; (2) run a Category C step preserving readable history (flatten retired ```` ```life:<old> ```` fences to plain `fallback`; strip dead keys), then delete dead parsers/renderers. | Same as Category C + `mcp-compat-gate.test.ts`. |
| **E. Semantic / LLM reprocessing** | Better prompts, new model fields (`Ask.visual`), richer summaries | **Never inside app-update startup migrations.** Startup migrations stay deterministic, offline-safe, and $0. Historical reprocessing is opt-in and budget-capped (`host/night/backfill.ts`). | Apply prospectively to new data. |

Store-specific invariants that always hold:
- A helper Mac keeps files of its own (`satellite-store.ts`, `APP_MACHINE_DIR/satellite/`). Its Files switch (`files.json`) is off when absent and belongs to one pairing. Pairing (`config.json`, `token.json`) and unsent captures (the spool, the pending batch) take a Category C step, run by `satellite install-agent` between the old collector's end and the new one's start; synced photo hashes re-send by themselves. `data-migration-gate.test.ts` holds them to v1.5's shape. Host data parked there converts only if that Mac becomes the host again.
- A new memory has nothing to migrate: `init` builds it whole in a folder beside it and moves it in at the end, so no other `life` process ever sees it half-made.
- A `memory/*.jsonl` conversion keeps each file's line count and order (except explicitly approved drops), writes it whole (`writeWhole`, never in place), and commits in the data repo; then code reads only the new name, no alias. `truth/` and `archive/` are never auto-migrated (`ARCHIVE_INDEXES` is additive index-only DDL; new archive tables need owner approval).
- A renamed value the models return keeps its prompt's version; cached outputs are backfilled.
- The agent service's store (`agent-service.sqlite`) starts from the current `SCHEMA` and `STORE_VERSION`. `openAgentServiceStore` refuses a mismatched store. Pre-v8 stores are never auto-migrated. For subsequent store changes, update `SCHEMA`, `STORE_VERSION`, and `STORE_STEPS` (`agent-service/store/store-step.ts`) together. `runStoreSteps` runs each step with a dated `VACUUM INTO` backup and a transaction that stamps `pragma user_version`. Never run against live app state from a checkout. Validate final `STORE_VERSION` parity after running steps. The handle is query-only: every write goes through `writing` (`agent-service/store/agent-service-writes.ts`). A failed step parks the helper and turns the Agents card red.
- A store step that spreads old state over turns writes nothing on an open turn (it may still end, fail or be cut); its test's fixture has an open turn and asserts it got only its own rows.

## One lock

Everything that writes `memory/` holds `locked` (`memory-lock.ts`), except single synchronous append calls: his
corrections, `told-life.jsonl`, `instructions.jsonl`,
`requests-for-owner.jsonl`, `matter-log.jsonl`, `files.jsonl`, the by-day `read-replies/` lines, `ledger.jsonl`'s writers, the
watcher's `icon-picks.jsonl` lines (skipped while the lock is held) and `appointment-events.jsonl` (one chain across
processes: `inTurn`, `oneAtATimeAcross`). One Life per Mac: the archive, the watcher and the agent service each hold a lock in
`MACHINE_DIR` (`docs/operations.md`); the agent service never takes the memory lock.

`requests-for-owner.jsonl`'s writers read, check and append inside `owner-requests.lock` (`inOwnerRequestsTurn`,
`memory/owner-requests/owner-requests-lock.ts`: one chain across processes, a 10 s wait then `OWNER_REQUESTS_BUSY`,
released in `finally`, re-entrant within a turn): his answer, his hand edit, his Undo, a send's `send-started` and the
outcomes of a send whose answer still stands, every withdrawal (an outer locked writer over the unlocked
`appendWithdrawals`), an agent's submit tail (refused when a card it replaces changed since its first read, taken before any await),
`askRevision`, the gate's `recordDeliveredIfPending` and the watcher's `recordDoneSeenIfOpen` (both write only on a
card still open then). Slow reads (matters, chats, mail, models) come before it; nothing is
awaited on the network under it. Order: `deletion-confirm.lock` → `owner-requests.lock` → the agent-service db;
nothing holding the db waits on `owner-requests.lock`. An `answered` line stores the `cardVersion` and `draftVersion` it
named: its send goes only while that answer stands and the stored draft still has that digest.

## Decisions and what blocks him

- What the memory holds, in words, is `memoryLinesNow` (`doubts.ts`); a line is doubtful only by `guessedOf`, never
  stored. What he is asked comes only from `readRequestsForOwner` (`requests-for-owner.ts`), never stored: one request per guess, no limit.
- An unplaced name is asked only while the person matters, never a description (`nameGroupsOf`, life#724). His "I
  don't care", tapped or said, is one `owner-request-dismissed` on that question's ref, never on a name. A sure guess (`INFERRED_SURE_AT`) or an organization (`isSettledGuess`) is never asked;
  another guessed person only while an open matter rides on it (his choice), else Life goes by its guess.
- What waits on him is `isWaitingOnOwner` (`memory/asks/what-waits.ts`): an agent's question or broken setup, the
  badge's only count (`waitingCountOf`). Every open ask is in one read, in `requestOrderOf`'s order, whole, so nothing he
  has waiting is unreachable; only a your move card the matter gate hides (his snooze or Later) is on its matter alone
  (`isListedRequest`). A quiet one (private, uncertain, below his `minInterruptImpact`: `matterGateOf`) comes last. No
  screen lists them (the owner, 23 Dec 2026). A step of his no matter holds (`ownerStepsOf`) raises no card and counts
  nowhere; `read_day`'s section `open` lists them (his ruling of 22 Dec 2026).
- An agent's card pushes once, when the gate delivers it (`gateVerdictOf`, `memory/owner-requests/gate-verdict.ts`, run by `agent-service/owner-requests/gate.ts`: one pure rule over its `push`, his `minInterruptImpact`, the ask of his it answers (`answersAsk`, true only as `hisAskOf` finds it on the work that asked the card, never on the agent's word), his words and his moment); a hold delays that push, never the card (the owner's plan of 22 Dec 2026); Life's own requests push nothing, except a broken setup's one push (`lookForBrokenSetup`, `host/status/look-for-broken-setup.ts`). Time-sensitive only within 3 hours of its deadline, else per his `interrupt` instruction; his `quiet` makes it passive, near its deadline too
  (`pushLevelOf`, by the one precedence `effectOf`: by time, a later narrower line replacing a broader one, a
  refusal beating a grant), never for a sensitive subject. A card into a chat whose notifications are `off` (`chatNotifyOf`: chat over person over network, a
  Life mute counting as off) never pushes and one into a `quiet` chat is passive, both decided in `pushNew`, which both
  card paths reach (the whole look and, while a run holds the lock, the requests' own lines). None of his words go
  through Apple.
- His answer is the only thing written, with the check as shown (`fact-checks.jsonl`).

## Reading

- A name Life gave a voice (glossary, "named by Life") is looked up where someone reads (`memory/search/named-by-life.ts`, doors in `scripts/gates/imports.test.ts`), never written into `memory/` or shown to a model whose prose is stored, so his answer and a newer guess take it back everywhere. Known limits: it arrives with the next index pass; pages, matters and to-dos don't get it.

- `passages.ts`, `changed-periods.ts` and memory `read-*.ts` modules never write, take no value from a writer module (a named writer's above, or one taking a value from it), and hand back no write (`memory-read-purity.test.ts`). `passage-writer.ts` publishes passages; `period-writer.ts` prepares or refreshes the directory before `readChangedPeriods` or `readChatDirectory`, which return data only: the consumer advances its cursor with its prepared directory's `commit(periods.top, state)`, after its output is stored. A night step that writes beside a read lives in its own `*-writer.ts` (`closeness-writer.ts`, `mentions-writer.ts`, `exchange-counts-writer.ts`, `conversation-summaries-writer.ts`, `contact-people-writer.ts`, `recorded-days-writer.ts`), and `message-files.ts` (the describer) beside `read-files.ts`. `state:` rows above name rebuildable stores in the state folder, never the append-only memory repo.

- Facts are read by episode (`episodes.ts`, then `extract.ts` over its unread units); a grown chat for its new lines
  (`Extracted.lines`), earlier facts a reading to correct, never evidence.
- A matter's quote is someone's own words (a message, a voice turn, a unit's lines). A quote its cited turn does not hold is stored under the turns beside it that do, each with its own words (`citeTurnsNear`). Life's summaries (an episode's, an
  observation's text) may prove a source was read now, never stand as a quote: a quote found only there is dropped and
  the source rests on its record by id (`withoutLifeQuotes`, `matter-reread.ts`). Life's readings (an episode, an
  appointment, a fact's text, a page) never stand alone: every matter write rests on at least one raw source, someone's
  quoted words or his own record (a payment, a to-do item), and states no long number (three digits or more) its
  matter didn't already state and its sources don't hold, or it is refused (`unsupportedOf`, `matter-support.ts`).
- Only extraction retires an observation, besides his word (a fact-check answer or an `outdated` correction).
- Historical collection and zones are model-free (`docs/operations.md`); stored zones change only by appended lines.
  Imports and model backfills require `backfillEngine`, no fallback, none scheduled until prompts are frozen (his OK:
  one conversation-summaries run on `engine`).
- A passage has one owner: its first message's unit (`docs/architecture.md`).
- A summary is redone only on new evidence for its subject: its `inputs` digest holds only that evidence, up to its
  newest (the story: to the last closed year), never today's date, page text or other summaries. Also in it: a history
  month's in-person conversations; a situation's page digest and persona.
- What was never read is screened before what a change of his instructions reopens (`runMatterArrival`), and every open
  matter is read against each new or changed episode (`showEpisodesToMatters`, day pass and night): a pointer to its words, never proof (22 Dec 2026).
- A situation is rebuilt whole by the day pass and the night (`dayPass`), never edited, with no length limit. Its `shown`
  includes a digest of the owner’s retention instructions on the owner’s page. Earlier same-day lines may be kept by number (`withKeptParts`) only while no correction intervened, the call included, and everything the line cites or links reads as it did then, its facts too (`lastPartsOf`): one source told anew takes its own lines, never the rest, and a line only added to his page takes none, like a new episode: the writer judges what it changes. A kept line comes back whole, with its own cites, checked again like any part. They never back another line's citation, quote or number. The list also holds the units and facts behind its episodes; what it reads leaves out anything told from deleted words, and a
  deletion since the read refuses the write (`refuseIfDeletedSince`), as for episodes.
- The owner step look (`lookAtOwnerSteps`) settles a step only after a usable answer and, for a matter it opens, a write that holds the step; a step tried without one keeps a mark with no digest, due again after the steps not tried yet; its digest holds the step's words, note, dates and his standing instructions, never today's date. A step whose line opens no more is judged on its kept quote, never one he deleted, one kept from before any deletion (the quote may run on into the deleted line), or one from a source he hid; an answer is dropped when he deleted anything since its lines were read.
- Messages of many months are read a month at a time (`visitPeriodEvents`, `readPeriodEventsForChats`), keeping only what is counted: his whole history at once took 4 to 10 GB (2 Jan 2027).
- A night reads only what is new: its window since its cursor or digest, and closed periods' summaries.
  Only an explicit backfill reads the whole history. A digest holds refs, never names.
  One exception (27 Dec 2026): `learnSkills`, run only by new feedback, shows beside a new draft's outcome those of the two
  weeks before (`recentDrafts`), so a preference can be seen to recur; they alone never write a skill.
- `callCharsOf` bounds one call; it is not a budget. A summary growing with the years is built from closed periods'
  summaries or its last version plus what is new.
- A `readAppended` fold reads only its own file: its cache keys on that file alone, so anything from another file (a
  fold's `readMergedInto`) is applied after it, never inside.
- Readers (a connector call, the status snapshot, the watcher's tick, the agent service's poll, the withdrawal step) read an
  index, a cursor or a window, never a whole `memory/` folder or every recorded turn.
- A reader never assumes an append log's file order is its `at` order unless every writer stamps at the append (`hear-wake-words.ts`
  and `todo-list-read.ts` stamp before awaits, and other processes append concurrently): buffer a slack window or fold.
- Model output is cached by unit hash and prompt version (`docs/architecture.md`). Bump a version only when its meaning
  changes; ask before re-running the archive. An add-on's prompt variant shares the base's cache (`isPromptVersion`,
  `models/prompt-parts.ts`).
- `readRequestsForOwner` and `fixesNow` only read, in every process that calls them: an act a fix ask needs (LINE's sign-back-in,
  `signBackIn`) runs in the watcher alone and leaves its state in a file the readers read. Memory asks no bridge: host
  passes what it checked (`HostChecks`).
