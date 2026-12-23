# Separation of concerns: one-way folders, and locks that keep them [DONE]

Created: 2026-12-22
Updated: 2026-12-23
Branch: t3/separation-of-concerns-audit
Evidence: [the audit](../docs/plans/2026-12-22-separation-of-concerns/report.md)
PRs: #4681 #4683 #4684 #4693 #4706 #4716 #4718 #4710 #4721 #4732 #4736 #4739 #4742 (server and map), #4686 #4687
#4694 #4763 (iPhone), and the repairs #4756 #4758 #4761 #4771.
Open at closing: the first hosted Swift compile of #4763 (run 51207631181) was still queued

## Goal

The owner asked for a plan covering everything the audit found, "proper locking / cementing of modularization", an
independent Opus 5.6 review, and full delivery. A plugin system is the later goal and is not designed here.

Done means:

1. Every folder under `memory/` and `host/` imports only folders below it. No exceptions, no allowance zones.
2. A new wrong-way import, a new reach into a module's internals or a gate that matches nothing fails a check.
3. A person opening a big folder finds a short page naming its parts, in order, and where to start.
4. Three of the four bugs are fixed, each with a regression case. The fourth is left as it is, on purpose (Left out).
5. The owner's data, sends, privacy and what he sees are unchanged, except those fixes.

## Facts the plan rests on

Measured on main at `7b348c56d9` from the import graph (production files, type imports included).

- No file imports itself through others. So any folder circle can be removed by drawing the folder lines elsewhere.
- `memory/`: 17 wrong-way imports once three root files move. The four-way split in M2 leaves **1** (simulated).
- `host/`: 38 wrong-way imports in the best order today. The moves in M3 leave the **8** listed there (simulated).
- `memory/` already has a tested order (`MEMORY_FOLDERS` and `memoryZoneProblemsOf`, `scripts/gates/layer-homes.test.ts`).
  `host/` has only a folder list, and each of its zones may import 20 to 22 host zones.
- `scripts/gates/source-names.test.ts` checks zero files because its path went stale. Moving files can silence more gates.
- Boundary checks block promotion, not a landing on main. That is the owner's standing rule and stays. A rise in a
  shrink-only list is different: the door already refuses it.
- The door also refuses a new zone name in the boundary config unless an old one disappears. M3 would raise 202 such
  findings and M4 121, although no file could reach anything new (the reviewer ran the real check on both).

## Decisions

- **D1. Move files before writing abstractions.** No facade, barrel, plugin interface or dependency injection framework.
- **D2. A move PR changes no behaviour.** Outside import lines, path strings and folder docs, its diff is empty. The only
  exceptions are the named splits, which move whole declarations unchanged.
- **D3. Gates move with the files, one for one.** Pinned lists in `imports.test.ts` keep the same number of entries.
  Paths in `.work-on-code.json`'s `strict` list stay strict at their new place. `send-door` in `rules/fallow/life.json`
  matches relative import text, so it gets a failing example from the new folder.
- **D4. One source for each order.** The folder order lives once per layer and generates the zones in `scripts/gen/fallowrc.ts`.
- **D5. Three kinds of lock.** *Strict*: the order, the compiler, the source doors. *Shrink-only*, through
  `scripts/gates/baselines.ts`: only where a builder always has another way to do the work (platform checks, sub-stores read
  through `LifeStore`). *Declared*: an exact list a builder may extend, visibly in the diff (the public surface, references
  between iPhone features).
- **D6. Ordinary work never needs the owner.** The boundary checks join `bun run lint:changed`, which builders already
  cite, and keep blocking promotion. Only a rise in a shrink-only list is refused at the door, as today.
- **D8. A move may not lose a rule.** Zone names, globs and regexes in gate config are compared per moved file, before and
  after. Every rule or hosted-check pattern a file stops matching is restored or explained in the proof.
- **D7. Stored data does not move.** No path, file name, schema or enum value on disk changes. No migration.

## Work

### M1. Bugs, and gates that cannot go silent

1. `core/log-line.ts`: `chat-sync` errors are filed under their own process. M5.3 later puts the name in one table.
2. `source-names.test.ts`: point it at `host/messaging/` and fail on an empty file list.
3. **Lock: dead config.** One gate covers live configuration only: the JSON files and rules of the gates, `.fallowrc.json`,
   `.work-on-code.json`, and the named path constants in gate code. Each path or glob must match a file, and each zone name in
   `rules/fallow/life.json` must be a real zone. Example paths inside tests are out of scope. Dead entries found are fixed here.
4. **The door understands a folder split.** `scripts/gates/baselines.ts` accepts a new zone for `from` only when it holds at
   least one file and every file in it came from `from` itself or from zones `from` could already reach at the base. Rejection
   cases: an empty new zone, a new zone holding one file from an unreachable zone, a new file, and an existing zone gaining an
   allowance. What a new zone may itself import is held by the order tests, not by this check. This changes a verifier, so it is its
   own PR (M1b) with its own reviewer.
5. **Script for D8.** It lists, per moved file, the fallow rules, strict globs and hosted-check patterns that match before and
   after. It is used by every move PR.

The Mac sign-in bug is fixed in I3, where its duplicate goes away.

### M2. `memory/`: four concepts, one order

- Root: `delete-from-memory`, `deletion-targets` and `derived-stores` join `historical-collection`.
- `matters/`, `owner-requests/` and `reads/` hold five jobs today. They become:

| Folder | One sentence | Files |
| --- | --- | --- |
| `matters/` | The matter record: its log, index, steps and rules. | 25. `replies/` stays its own folder: inside `matters/` it would lose its purity rule |
| `owner-requests/` | The request record: its log, state, drafts and send. | 33 |
| `lookups/` | Find one thing by its reference. | `find-refs`, `words`, `payment-evidence`, `open-items`, `read-open-items`, `read-appointments`, `draft-shown`, `chat-events` |
| `needs-owner/` | What needs the owner now: his moves, asking him, showing it, taking his answer. | `your-move`, `matter-list` and 17 files from `owner-requests/` |
| `reads/` | Pages and feeds for the app and agents. | 16 |
| `observer/` | Reads what arrives and changes matters. | `matter-arrival`, `matter-observer*`, `matter-reread`, `matter-sweep` |

- The 17: `answer-owner-request`, `answer-submitted-request`, `answered-himself`, `checked-background-writes`, `hand-edit`,
  `owner-request-context`, `-model`, `-poll-slices`, `-quotes`, `-revision`, `-sentences`, `-views`, `person-asks`,
  `submit-owner-request`, `submitted-request-summary`, `submitted-request-version-reads`, `voice-owner-requests`.
- `opening-part` moves to `asks/`. `sentDraftsOf` moves from `communication-styles/` to `owner-requests/`. The nightly
  mail's HTML (`units/email.ts`) moves beside `host/outputs/report.ts`; `LIFE_MAIL`, which `units.ts` uses, stays in `units/`.
- Last wrong-way import: `instructions`, `apply-instruction`, `convert-instructions-v2` and `rule-matches` move from `ledger/`
  into `matters/`, which leaves zero with no signature change (simulated by the reviewer). `rollback-shape.ts` and
  `data-migration-gate.test.ts` name their paths and follow.
- `memory-reads` carries two rules by zone name (`read-effects`, `pure-bun-shell`). Both also name `memory-lookups`, and
  `your-move.ts` by file. `matter-list.ts` leaves the `whole-reads` exemption of `matters/`: fix its one call, or give it a dated row.
- Order: `store corrections time identity asks refs runs units index people episodes observations ledger pages intake
  communication-styles appointments search replies matters owner-requests lookups needs-owner reads observer`, then the root.
- **Lock:** the `memory-allow-*` zones, their nine exemption rows and the code that permits them are deleted. The
  `memory-entry` zone holds root files only. A made-up allowance fails, and so does any `memory-*` or `host-*` zone the order
  did not generate.

### M3. `host/`: real folders, in one order

New or changed folders:

| Folder | One sentence | From |
| --- | --- | --- |
| `bridges/` | Installs, configures, runs and signs in the chat bridges. | 7 files of `messaging/`: `bridges`, `network-sign-in`, `bridge-check`, `bridge-homeserver-token`, `app-keys`, `portal-joins`, `sign-in-browser` |
| `site-sign-in/` | Signs him in to a website, 1Password included. | 7 files of `owner-requests/` |
| `life-thread/` | His conversation with Life. | `life-thread*` |
| `inbox/` | The open requests, as host code reads them. | `inbox`, `owner-request-chat-files` |
| `updates/` | Updating and starting the host safely. | `status/host-update-*`, `startup-admission`, `recovery-handshake` |
| `health/` | Job, watcher and spending health. | `job-status`, `watcher-health`, `card`, `crash-card`, `safe-read`, `spending`, `update-checks-policy`, `owner-changes` |
| `artifacts/` | Web pages he asked to publish. | `outputs/artifact-*` |

Also: `asks` to `acts/`; `computer`, `mac-access`, `computer-handoffs` to `platform/`; `event-poll`, `event-stream` to
`http/`; `connect-whatsapp` to `windows/`.

The eight imports left, each a small split with no behaviour change:

1. `acts/deletion-door` → `life-thread`: its three callers pass the thread reads (`DeletionThreadReads` exists).
2. `acts/change-directory-entry` → `setup/init`: `listRow` moves to where `truth/` is written.
3. `integrations` → `night/backfill`: the estimate, progress and state readers become `integrations/backfill-estimate.ts`.
4. `platform/host-platform` → `windows`: the Windows adapter, its eight leaf files, `whatsapp-link-health` and `open-page.ps1`
   move to `platform/`, beside the Mac's. `embedded.d.ts` widens.
5. and 6. `processes/voice` and `setup/mac-steps` → `backups/backup`: `readBackupTarget` moves below both.
7. `settings-gate` → `setup/mac-steps`: the settings screen's read (`readSettingsView`) leaves the writer's file for
   `setup/`, which sits above `settings/`. The writer stays alone in `settings-gate.ts`.
8. `settings-gate` → `setup/init`: `EngineChoice` moves to `core/engine.ts`.

- Order, lowest first: `platform health inbox connector updates processes outputs artifacts bridges integrations
  messaging acts settings setup matters search site-sign-in agents owner-requests life-thread watcher design backups
  status night commands http windows`, then `cli.ts` and `gateway.ts`. The builder may swap neighbours the graph leaves free.
- **Lock:** `host/` gets the same generated order and test as `memory/`. `HOST_FULL` and `HOST_BASE` are deleted.
  `windows` is not allowed `commands`: it does not need it today. Test
  files keep their own zone, as in `memory/`.
- `scripts/gates/hosted-plan.ts` picks the packaged Mac and Windows proofs by folder name. Its patterns gain `bridges/`,
  `updates/` and the files now in `platform/`.

### M4. Voice client, phone push and source doors

- `sources/voice-server/` becomes the layer `voice-server/`, below `sources/`. The descriptor (`voiceSource`) stays in `sources/voice/`.
- `voice-server-push` and `hey-life-state` become `phone-push/`, above `voice-server/`. Phone notifications then have a home.
- **SQL lock:** the queries on the voice store in `event-channels`, `hear-press`, `marked-wake-ends`, `conversation-summaries`
  and `find-refs` move into the moved `voice-store.ts`, `voice-turns.ts`
  and their siblings, not into new files. The store handle stops exposing `db`, so the compiler refuses the next one.
  Transactions spanning the caller's writes keep their scope through one method, and the store gains its own close. Tests use
  one test-only opener. A check keeps SQL on the voice tables inside `voice-server/`; backup and restore are named exceptions.
- **Source doors lock:** each source family names the files outsiders may import. Today that is one file for 12 families.
  A second one fails.
- The chat half of `sources/shared/contract.ts` moves to `chat-contract.ts`. Text helpers leave the contract. WhatsApp's
  arrival rule leaves `archive/archived.ts` for its descriptor.
- `memory/owner-requests/fix-owner-requests.ts` stops calling bridges: the watcher passes in host's check results.
- **Public surface lock:** `scripts/gates/public-surface.json` lists every file imported from outside its layer, for `memory/`,
  `host/` and `voice-server/`. An import of an unlisted file fails, and so does a listed file nobody imports. A builder may add
  a line, so opening an internal file becomes a visible choice. In 81 recent server commits, five would have added one.

### M5. Outgoing, cards and platform

1. Card actions: one `Record<Act, …>` holds limit, steps and outcome field. A missing entry does not compile. The strict
   send path keeps its order, lock and version check.
2. To-do backends state `readAccess`, `isAvailable` and their caption. The "has alarms means Apple Reminders" and name branches go.
3. Supervised processes: one typed table gives name, activity layer and log group to `lock`, `resource-sample`,
   `host-activity` and `log-line`. A process missing one does not compile.
4. Platform: `windows: boolean` uses that mean "is Mac" become named capabilities. Claude sign-in moves behind the platform
   contract. **Lock:** a shrink-only count of files that test the platform outside `core/platform.ts`, `host/platform/` and
   `host/windows/`.

### M6. Agents and models

1. Wake policy: one table keyed by event name, in `agent-service-reads/` beside `requested-work.ts`, which both sides may
   import. Its columns are at once, his words, his own, cause and action time. "His words" and "his own" stay apart: the second
   also covers his card answers and revision requests. A new event without a row does not compile. Current answers are recorded as a table test first and must not change.
2. `agent-tool-server.ts` serves agent tools only. T3's claim, pairing and setup handlers move to `runtimes/t3/`;
   `mainSessionFetch` moves to `main-session/`. Each moved handler keeps its own admission check,
   tested per route: the claim route refuses any `Origin`; pairing, setup and main-session need the local key.
3. The three copies of the provider label become one. The 13 `codex*` files move to `models/providers/codex/`, with `windows-codex.yml`,
   `portable.yml` and the hosted-plan patterns that name them. The four
   turn constants used only by agents leave `host/http/tools/shared-write.ts`.
4. **Lock:** only `agent-service/runtimes/`, plus the named entry files, may import `runtimes/t3`.

### M7. Voice server app

- Transcription policy moves from provider files to `transcribe/config.ts`; the shared parser leaves `mai.ts`.
- Pricing is exhaustive by provider. A new one that is missing is a compile error, not Scribe's price. Stored
  voice notes carry free-text and empty routes: they stay readable, and an unrecognised one is marked as incomplete cost.
- `scripts/voice/retrain-wake-model.py` moves into `apps/voice-server/`, with `flywheel.ts`, `check-windows-wake.ts`, its test,
  `release-platforms.test.ts` and both packaging lists.

### I1 to I4. The iPhone app

- **I1. Homes.** Shared views leave `Thread/`, `Messaging/` and `Onboarding/` for `DesignSystem/` (`ChatLinkRow` for `Items/`).
  Orphan comments go. The two settings page switches become one. **Locks:** `DesignSystem/` names no feature type
  outside its gallery (strict). Which feature folder refers to which is a declared list.
- **I2. `LifeStore`.** Views read the sub-store they use (`messaging`, `cards`, `thread`, the read stores) from the
  environment. Navigation leaves the store for `RootView`. One sub-store per commit. Actions and reachability stay on `LifeStore`. **Lock:** views
  reading a sub-store through it (`life.messaging`, `life.cards`, ...), shrink-only, to zero. Observation must not widen: a view may not redraw for state it did not read before.
- **I3. One bridge sign-in.** Step types, capture and the page script live once in LifeWire; phone and Mac both use them.
  The Mac gains `URLSearchParams` bodies and ignores empty cookies. `app_keys` stays a Mac case. `special` sources and the
  narrower request filter follow the phone.
- **I4. Pendants.** The `omi*` fields of the drain become one value owned by `+OmiLive`. Simple kind checks become traits.
  A device id is looked up in the traits. An unknown one is not scanned, and stored pages with an unknown id are kept,
  never decoded as Limitless and never acknowledged for erasing. Its audio job stays pending. Regrouped fields are never
  copied and written back across an `await`. Ids already on phones are `limitless-pendant` and
  `omi-pendant`; the builder checks every historical id in code and fixtures first. `HeyLifeShadowDetector` gets its real name.
  Swift tests read server enums from one emitted fixture instead of matching server source text.

### M8. The map

- `apps/server/src/README.md`, `memory/README.md`, `host/README.md`, `sources/README.md` and `apps/ios/Life/README.md`: the
  order, one sentence per folder, where to start. At most one screen each. The existing gate that ties `architecture.md`'s
  row to the folder order reads these instead, and `architecture.md` links to them.
- Each README lands with its folder's PR. M8 fixes the rest: stale rows and links, what `wire/` really holds, and
  `helpers.md` as lists (599 KB today, 53 KB of it content). `docs/README.md` says which plan folder is current.

## Left out, with reasons

- **Payment files from bridged chats.** A bridged file's id is its media address, not its message, and one address can sit in
  several messages. Accepting the first live one could accept a file whose cited copy was deleted. Today's refusal is safe and
  tells the agent to cite the message.

- **A plugin interface, facades, barrels.** No second user yet. The locks make one possible later.
- **Renaming `core/outputs.ts` and `host/connector/`, a subfolder for `core/` words.** About 25 importers for a nicer name.
- **Storing model provenance as free text, bridge clean-up on removal, splitting 1:1 network icons and colours.** Each
  helps only when something is deleted, or is the client's own data.
- **Merging `plan/` and `docs/plans/`.** 322 files and their links for no behaviour. One sentence says which is current.
- **One retry helper for pushes.** Two callers with different rules.
- **LifeWire's phone-only files.** The Mac compiles a little extra; nothing breaks.
- **A landing gate on main.** It would reverse the owner's rule of 19 Dec.

## Order and conflicts

```
Server:  M1 → M1b → M2 → M3 → M4 → M5, M6 (parallel) → M8
Voice:   M7 (any time after M1)
iPhone:  I1 → I2 → I3 → I4
```

- Three lanes, one builder each, in their own worktrees. M2, M3 and M4 rewrite import lines across the server, so nothing
  else of this plan touches the server while one is open.
- Open PRs overlap: #4670 (92 files), #4673, #4674, #4675. Git follows renames, so their edits merge. Before M2, M3 and I2
  land, their threads get one message naming the moved folders. A move PR is made fresh from main by script, reviewed and
  landed the same hour. If main moved, the script runs again.
- Git does not fix imports in files another PR adds. Whoever lands second runs the workspace type check. #4674 and #4675 go
  before M3 if they are ready.
- M2, M3 and M4 change the hash `rollbackShape` takes of paths and code. No stored format changes; each PR says so.
- Each PR leaves main working. Stopping after any of them loses nothing.

## Checks

| Risk | Check |
| --- | --- |
| A move changes behaviour | For every moved file, its text without import lines and paths equals the old one. Script output goes in the proof. |
| A path used at run time breaks | Search moved files for `import.meta`, `new URL`, worker and script paths. Build both hosts' bundles on hosted CI. |
| A gate goes silent | The dead-config gate, the before and after comparison (D8), and one failing example per rule whose path changed. |
| A send or privacy door loosens | Pinned lists keep their size. `what-leaves` and `send-door` pass. An independent reviewer compares them. |
| A lock does nothing | Each lock's test holds a made-up violation that fails, and one real violation is tried by hand and shown. |
| Shared code breaks the voice server or scripts | Type check of the whole workspace, not only the server. |
| The iPhone loses a page or redraws more | Kit tests, the E2E flows for the screens touched, and the drain's existing crash tests for I4. |
| Windows | Hosted Windows build. A real Windows sign-in stays unproven and is reported as such. |

Reviews: each PR gets one independent Opus 5.6 reviewer in a fresh session, because each touches a strict path, a gate or
several modules. A failure that main already had is named, not fixed.

## Permissions

The owner's "full send" of 22 Dec covers building, reviewing and merging this plan. It covers no new spend, no stored-data
change, no looser gate and no public release.

## Milestones

- [x] Bugs and dead-config gate · M1
- [x] Door understands a folder split · M1b
- [x] Memory order · M2
- [x] Host order · M3
- [x] Voice client, push, source doors · M4
- [x] Outgoing, cards, platform · M5
- [x] Agents and models · M6
- [x] Voice server app · M7
- [x] iPhone homes · I1
- [x] LifeStore split · I2
- [x] One bridge sign-in · I3
- [x] Pendants · I4
- [x] The map · M8

## Review record

- Round 1, `6446e81fe8`, independent Opus 5.6: `Plan: reshape`. Simulations of M2 and M3 confirmed. Six blockers, all adopted:
  the door's zone rule, shrink-only against ordinary work, silent zone names and regexes, the last memory import, the
  payment fix (dropped) and the home of the wake table.
- Round 2, `306163e25e`, a second independent Opus 5.6: `Plan: reshape`, one blocker. Counting files that name `LifeStore`, and
  references between features, would refuse ordinary iPhone work at the door. Corrected as the reviewer specified, with its
  optional points on M1b, the order tests, M3, M4, M7, I3 and I4. No further round: nothing else in the plan changed.
