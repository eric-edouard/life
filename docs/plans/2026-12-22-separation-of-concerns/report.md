# Separation of concerns audit (22 Dec 2026)

Audit of commit `35f64d0f32`. Nine read-only passes plus an import graph of the server (952 production files, 8,936 imports).
Nothing was built or run. **[checked]** means a second check confirmed the claim. Other findings come from one pass that opened the code.
Server paths are under `apps/server/src/`.

## Verdict

Overall: **B**. The big boundaries are real. No server layer imports a layer above it and no files import each other in a circle **[checked]**.
The disorder is inside the two largest layers, `memory/` and `host/`, and in the iPhone app target.

| Area | Grade | Why |
| --- | --- | --- |
| Data sources | B+ | One contract and one registry. The voice server's client is filed as a source. |
| Messaging bridges | B | Transport, source and chat product depend one way. Two of them share one folder. |
| Memory | B | 1,230 of 1,280 cross-folder imports follow the declared order. Outsiders import 204 of its files. |
| Agents and models | B | T3 is contained. Wake rules are split over two folders. |
| Voice and pendant | B | The REST boundary holds. Omi logic sits inside the shared drain. |
| Outgoing | B− | Sends, to-dos and push have contracts. Cards have no clear entry. |
| Host | B− | Four kinds of work in one layer, with no internal order. |
| iPhone app | B− | Packages are clean. The 47,000-line app target revolves around `LifeStore`. |
| Finding your way around | C+ | Dense, partly stale docs and three places for plans. |

## Small bugs found on the way

1. **Payment files from bridged chats cannot be verified** [checked]. `memory/reads/payment-evidence.ts:107` knows only `whatsapp:` and `gmail:` files. A LINE or Telegram file is always refused, so the agent must cite the message. It fails safe.
2. **A test checks nothing** [checked]. The last test in `scripts/gates/source-names.test.ts` looks for `host/chat-*`. Those files moved to `host/messaging/`, so it passes on zero files.
3. **Chat-sync errors are logged under `memory`** [checked]. `core/log-line.ts` lacks `chat-sync` in its process list; `host/messaging/chat-sync.ts:454` logs that step.
4. **Bridge sign-in differs between Mac and phone** [checked]. The phone reads `URLSearchParams` bodies and skips empty cookies. `apps/mac/Sources/LifeAppCore/SignInCapture.swift` does neither. Whether a real site fails is unproven.

## Structure: moves with no change in behaviour

1. **Memory's three cross-stage files.** Move `corrections/delete-from-memory.ts`, `corrections/deletion-targets.ts` and `store/derived-stores.ts` to the `memory/` root. The circle of folders shrinks from 19 to 4 (simulated on the graph) [checked]. Removing one import in `ledger/instructions.ts` leaves 3 [checked].
2. **Bridges out of `host/messaging/`.** Seven files form `host/bridges/`. One import links them to the chat product [checked].
3. **Two products out of `host/owner-requests/`.** Website sign-in and 1Password (7 files, 2,735 lines) to `host/site-sign-in/`. The Life thread and `asks.ts` to `host/life-thread/`.
4. **The voice server's client out of `sources/`.** All 17 files are imported by 92 outside files [checked]. Give it a top-level folder, keep only the source descriptor in `sources/`, and separate phone push (`voice-server-push.ts`, `hey-life-state.ts`).
5. **An order inside `host/`.** Each host zone may import 20 to 22 host zones, so the rule restricts almost nothing [checked]. About 17 file moves and 8 edits would remove the circle (one pass's simulation). Then narrow `.fallowrc.json` through its generator.
6. **Shared iPhone views out of feature folders.** About 8 files (`NoticeBlock`, `ItemDisc`, `ReadAlong`, ...) to `DesignSystem/`.

## Structure: real refactors

1. **Matters, owner requests and reads are one module in three folders.** The rules for what needs the owner are spread over all three (`reads/your-move.ts`, `owner-requests/owner-request-model.ts`, `matters/matter-list.ts`). 12 to 20 files. The dated exemptions expire on 31 Dec 2026 (#3005).
2. **`LifeStore` is the phone's hub.** 100 files name it. Views should read its existing sub-stores (`messaging`, `cards`, `thread`). 40 to 60 files, one sub-store at a time.
3. **Omi inside the shared drain.** 46 device checks in five Capture files. Group about 20 `omi*` fields into one value. An unknown device id currently becomes a Limitless (`DeviceKind.swift`) [checked].
4. **SQL on the voice store from outside.** `event-channels.ts`, `hear-press.ts`, `marked-wake-ends.ts`, `conversation-summaries.ts` and `find-refs.ts` query its tables [checked]. Move the queries beside the store.
5. **Card actions.** A new action touches about 12 files through four optional flags. One table keyed by action would cover them.
6. **Supervised process names** are repeated in six lists. One table would serve four of them.
7. **Transcription policy** sits in provider files, and local transcripts are parsed by `mai.ts`.

## A gate before plugins

Outsiders import 204 of about 304 memory files, and nothing marks a file as internal. List the current outside imports in a gate that can only shrink. Do not build a facade.

## Cost of adding one more

Approximate files edited, traced by reading. Counts include tests and docs where the pass listed them.

| Add | Files |
| --- | --- |
| Scheduled job | 3 |
| Setting | 4 |
| To-do backend | 9 |
| Data source (archive export) | 10 |
| Notification kind | 10 |
| Card action | 12 |
| Answer block | 13 |
| Pendant (with live audio) | 16 |
| Chat network | 25 |
| Cloud transcription provider | 28 |

Removing a source or a model provider also needs a data migration, because stored records validate against the live list of names.

## Finding your way around

- `docs/architecture.md:252` puts the two deletion files at the `memory/` root. Its `patches/` row describes a folder that does not exist.
- `docs/helpers.md` is 599 KB, of which about 53 KB is content [checked]. The rest is table padding.
- Plans live in `plan/`, `docs/plans/` and `openspec/`.
- In the iPhone app, 95 comment blocks document nothing because their code moved.
- `wire/` is not the whole client contract. The tested contract is `fixtures/wire/life`.
- `wire/`, `core/outputs.ts` and `host/connector/` have names that promise more than they hold.

## Leave alone

- The agent tool registry, `agent-service-reads/`, `core/`, the `SendPath`, to-do and push contracts, and the 45 optional members of the source contract.
- Draft sending inside `memory/`: it shares the card's lock and version check.
- Calendar has one provider, so it needs no contract.
- Linux: `core/platform.ts` says it is not a target.

## Not checked

Builds, tests, runtime behaviour, most of Android, the Watch app, and the internals of `agent-service/main-session/`.
