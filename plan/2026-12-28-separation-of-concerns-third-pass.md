# Separation of concerns: third pass, 28 December 2026

Audit of `78b7d5000`. Follows the [first](../docs/plans/2026-12-22-separation-of-concerns/report.md) and [second](../docs/plans/2026-12-22-separation-of-concerns/report-2.md) passes. Eight read-only reviewers, one area each. **[checked]** means the coordinator confirmed it in the code or by running it. Other findings come from one reviewer. Nothing in the repo was changed except this file. Server paths are under `apps/server/src/`.

## Grades

| Area | 23 Dec | 28 Dec |
| --- | --- | --- |
| Host, core, wire | B | B |
| Memory | B | B |
| Agents and models (first look inside `main-session/`) | B | B- |
| Sources, messaging, plugins | B+ | B |
| iPhone and Mac apps | B | B- |
| Android (first audit) | none | B- |
| Voice and contracts between apps | B | B |
| Scripts, gates, docs (first audit) | none | C- |

Different readers grade differently: half a grade is noise.

## Bug

**A plugin source that is gone breaks memory** [checked, reproduced]. `memory/units/sources.ts` `sourceOf` casts a missing descriptor to `Descriptor`. With one stored unit of a source that is not loaded, `kindOf` and `publishUnits` throw `TypeError`; with it loaded both succeed. The nightly, episodes and `delete-from-memory.ts` all call `publishUnits`. Removing, disabling or failing to load a source plugin should reach it, since plugins register in memory at start; that end-to-end path was not run. Fix: keep the plugin's declared kind when it is gone and treat it as stored-only, with a regression case.

## Do next, by value for cost

1. **Release filter** [checked]. `touches mac` in `tools/release-targets.zsh` says yes for `plan/*.json`, `openspec/`, `artifacts/`, `floorplan/`, `fixtures/`, `scripts/gates/` and `scripts/doors/`. Most are already excluded in `scripts/release/release-platforms.ts`. Use one list. 2 files and a test.
2. **Deletion coverage gate** [checked]. A new kind of stored text must join one of two deletion mechanisms, and only prose in `.claude/rules/memory.md` says so. `DerivedStore` has no field for it. This class of miss already happened (#4815). Make each store declare its mechanism. About 2 files.
3. **Android enum gate** [checked]. `FixturesTest.kt` lists 14 of the 64 server enums by hand; Swift has a gate for all it decodes. A script paired 15 more Android enums with the server's and found none missing a server value today. Push kinds have the same gap. About 2 files.
4. **iPhone pages that fail silently** [checked]. `RoutePageContent.swift` ends in `default: EmptyView()`, and `OutsideThread`'s `tab`, `isPushed` and `isFieldPage` have defaults. List the cases so the compiler asks. 3 files.
5. **One table for AI provider names** [checked for three copies]. Codex, Claude and OpenRouter are mapped to and from drivers in `agent-service-reads/agent-choices.ts`, `wire/main-session-wire.ts`, `agent-service/runtimes/run-provider-diagnostic.ts` and about four more. About 7 files.
6. **Plugin access out of the CLI entry**. `host/cli.ts:713-912` decides what a plugin may read. Move it to its own file. 3 files.
7. **Mac sheet stores** [checked]. `Root/Mac/SheetEnvironment.swift` repeats the store list of `LifeApp.stores(of:)`. They match today. 2 files.

## Larger, when the area is next touched

1. **Rules the server should answer once.** "What is broken" is built in `host/health/broken-setup.ts`, in Swift and in Kotlin, with different words [checked for server and Swift]. "Which option needs its proof viewed" exists only on the phones, twice, identical today [checked]. Setting names are kept in Swift and Kotlin and two already differ [checked].
2. **`agent-service/main-session/`** holds seven jobs in 10,300 lines. Reminders (about 1,700) need no agent turn and can leave first; then split `main-session.ts` into steering, running a turn and the front door. The front-door split has race-ordering risk.
3. **`memory/`**: the extraction contract sits in `units/quote-check.ts`; the automatic-assignment gate sits in `needs-owner/matter-list.ts`; `lookups/words.ts` is three jobs.
4. **`RootView.swift`** (146 commits in 30 days) decides send routing and voice refusals where nothing can unit test them. Move those decisions to Kit, not the file into extensions.
5. **`LifeSettingsUI`** has one consumer left. Keep `LifeSettingsCore`, move its three views into the app. About 7 files.
6. **Android voice naming** matches a typed name in two composables; iOS has one function.
7. **Helper Mac protocol** is declared on both sides. Share its shapes in `wire/`.
8. **Payment files from bridged chats** are still refused, as on 22 December [checked]. It fails safe.

## For the owner

1. **Delete the behaviour baseline?** [checked] It pins Life to 10 December's rebuild. Test, baseline, drift and renames are 7,294 lines, and 136 of 2,249 commit subjects since 20 December touched the drift file. It freezes constants, prompts, tool help and refusals. Recommended: delete it, after listing any send or privacy constant nothing else tests.
2. **Drop the v0.14.0 host contract?** `host/http/mcp-compat-gate.test.ts` holds each new phone call to it. Recommended: re-pin to the oldest version a pilot runs. That version was not looked up.
3. **Delete `artifacts/`?** Eight landing and manifesto drafts from 25 and 26 December. Recommended: yes, git keeps them.

## Cost of adding one more

| Add | Files |
| --- | --- |
| Source as a plugin | 0 |
| Connector read tool | 2, plus 3 to 5 tests |
| Setting | 3 |
| Supervised process | 5, plus 1 test |
| Built-in source | about 7 |
| Phone tab | about 9 |
| Agent driver | about 10 |
| Answer block | about 11, of which Android 2 |
| Chat network | 13 by hand, up to 16 more |
| Pendant | 20 to 25 |
| Cloud transcription provider | about 30 |

## Leave alone

- **The phone folder knots** [checked]: 25 of 28 iPhone folders and 26 of 34 Android folders reach each other. The gates record this. Untangling them wholesale costs more than it returns.
- **Flat folders with one job each**: `core/`, `host/http/`, voice `store/`, `Settings/Areas`.
- **Big files with one job**: `format-message.ts`, `chat-page.ts`, `hey-life-verified.ts`, `ThreadModel.kt`.
- **One Android `:app` module**, the 106 open files of `memory/`, and `Phone/` beside `Mac/`.

## Not checked

No app build, suite, phone or pendant. The Watch and Wear apps were only skimmed. Reviewers read large files in part.
