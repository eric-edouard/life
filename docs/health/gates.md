# Deterministic health checks

Run commands from the repository root. Gates exit zero on pass and nonzero on failure, with
`<repo-relative path>:<line>: <message>` diagnostics. Probes emit `<path>:<line>:<text>` and exit zero
with or without hits; only tool errors fail. Criterion ids below are the harvest's original ids; a remap keeps them in `from`.

## Swift gates and probes

SwiftLint 0.65.1, ast-grep 0.51.3 (`sg` is its deprecated alias), and Periphery 3.8.0 must be installed.
SwiftLint owns semantic lint; `swift format` owns formatting; ast-grep owns custom Swift syntax rules.
All three baselines require exact current counts and cannot rise above their merge-base inventory.
Remove stale entries as findings disappear. Production `force_try` and `force_unwrapping` allowances are always zero.
Unchecked Sendable allowances name each source declaration; Periphery allowances name each file, symbol, kind and hint.

`bun run check` selects fast Swift gates and fixtures for Swift changes, their own inputs, or `--full`.
Periphery runs after the parallel checks on Swift changes, its own inputs, or `--full`, using the heavy lane for builds.
Plain TypeScript pushes skip all three. No gate starts Life or reads its live data.

## Unified gate and probe map

| command                                               | kind (gate/probe/slow) | criterion id                        | clause id                    | what it proves                                                                                                                                      |
| ----------------------------------------------------- | ---------------------- | ----------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run check:swiftlint`                             | gate                   | mac.structure.target-jobs           | files                        | Exact per-rule semantic lint baseline: file/type/function/closure length, complexity, nesting and naming.                                           |
| `bun run check:swiftlint`                             | gate                   | kit.native.concurrency              | whole criterion              | Zero production force try/unwrap; all applicable non-formatting opt-ins ratchet. Swift 6 builds separately prove compiler concurrency checks.       |
| `bun run check:sg`                                    | gate                   | kit.native.concurrency              | whole criterion              | Detached tasks and main queue references never increase; unchecked Sendable declarations stay individually listed.                                  |
| `bun run check:sg`                                    | gate                   | mac.native.failure-visible          | try                          | Production `try?` counts never increase, including iOS. A comment does not exempt a swallowed error.                                                |
| `bun run check:sg`                                    | gate                   | mac.frontend.setup-state            | no-logic                     | Setup view throwing expressions and direct I/O constructors ratchet.                                                                                |
| `bun run check:sg`                                    | gate                   | mac.modularity.helper-verbs         | one-decode                   | JSONDecoder construction outside Wire targets ratchets.                                                                                             |
| `bun run check:sg`                                    | gate                   | mac.structure.target-jobs           | no-bag                       | Utils, Utilities, Helpers and Common filenames are rejected in Mac source targets.                                                                  |
| `bun run check:sg`                                    | gate                   | kit.frontend.navigation-owner       | whole criterion              | NavigationStack construction outside Router files ratchets.                                                                                         |
| `bun run check:sg`                                    | gate                   | kit.frontend.store-fetching         | whole criterion              | URLSession references inside View declarations ratchet.                                                                                             |
| `bun run check:sg`                                    | gate                   | kit.modularity.paired-context       | whole criterion              | Optional PairingTarget types ratchet.                                                                                                               |
| `bun run check:sg`                                    | gate                   | kit.structure.glossary-names        | whole criterion              | Retired AskRow, AskList, AskFullScreenView, Asks and ThreadAsk type identifiers ratchet.                                                            |
| `bun run check:sg`                                    | gate                   | phone.frontend.atomic-tokens        | whole criterion              | Raw Color, system fonts, numeric spacing/padding/radius, fixed heights and single-line limits ratchet, including nested expressions.                |
| `bun run check:sg`                                    | gate                   | phone.gating.visual-reuse           | screens, primitives, rejects | Token owners and documented drawing fixtures are scoped out; AST rejection fixtures exercise literals inside ternaries and modifiers.               |
| `bun run check:sg`                                    | gate                   | phone.frontend.render-cost          | bodies                       | Detector and formatter construction in body properties ratchets.                                                                                    |
| `bun run check:sg`                                    | gate                   | phone.frontend.view-state           | outside, intents             | Task/group construction in body properties ratchets, including closures.                                                                            |
| `bun run check:sg`                                    | gate                   | repo.gating.check-coverage          | apps                         | Every production Preview macro must be unreachable without DEBUG, across nested and compound conditional branches.                                  |
| `sg test`                                             | gate                   | phone.gating.visual-reuse           | rejects                      | Positive and rejection fixtures for every Swift AST rule.                                                                                           |
| `bun run check:periphery`                             | slow                   | kit.simplicity.earned-machinery     | whole criterion              | Build-backed exact unused-symbol, import and assign-only property inventory for Kit and LifeWire.                                                   |
| `bun run check:periphery`                             | slow                   | phone.simplicity.earned-machinery   | whole criterion              | Same inventory for Mac app and helper. Public declarations are retained for external callers; Xcode-only app sources are outside this SwiftPM scan. |
| `bun run check:swiftlint`                             | gate                   | repo.gating.baselines-shrink        | all-shrink, exact            | Current lint counts match exactly; allowances cannot rise against the merge base.                                                                   |
| `bun run check:sg`                                    | gate                   | repo.gating.baselines-shrink        | all-shrink, exact            | Current AST counts and unchecked Sendable list match exactly; allowances cannot rise.                                                               |
| `bun run check:periphery`                             | slow                   | repo.gating.baselines-shrink        | all-shrink, exact            | Current unused-symbol inventory matches exactly; allowances cannot rise.                                                                            |
| `bun scripts/gates/swift-probes.ts catches`           | probe                  | mac.native.failure-visible          | all                          | Every Mac catch body, for failure-handling judgment.                                                                                                |
| `bun scripts/gates/swift-probes.ts failure-tests`     | probe                  | mac.native.failure-visible          | tested                       | Swift Testing and XCTest test declarations in Mac test targets.                                                                                     |
| `bun scripts/gates/swift-probes.ts supervision-tests` | probe                  | mac.native.supervision              | tested                       | Crash, sleep, update and rollback test candidates.                                                                                                  |
| `bun scripts/gates/swift-probes.ts kit-data`          | probe                  | kit.modularity.kit-responsibilities | whole criterion              | Async throwing Data-returning Kit functions with bodies.                                                                                            |
| `bun scripts/gates/swift-probes.ts background-budget` | probe                  | kit.native.background-budget        | whole criterion              | Background scheduler, published timer and task sleep candidates.                                                                                    |
| `bun scripts/gates/swift-probes.ts client-state`      | probe                  | kit.scale.bounded-client-state      | whole criterion              | Dictionary and cache declaration candidates.                                                                                                        |
| `bun run check:fallow` | gate | repo.modularity.layer-order | holds, contracts, none | Fallow graph boundaries, cycles, unused exports and dependencies. |
| `bun run check:fallow` | gate | host.gating.host-boundaries | edges-any, edges | Every resolved module edge stays in the configured zones. |
| `bun run check:fallow` | gate | memory.modularity.pure-domain | whole criterion | Catalogue effects and filesystem imports in core, records, wire and memory-time ratchet; existing I/O debt remains visible. |
| `bun run check:fallow` | gate | host.modularity.cli-io-policy | calls, pure | Commander imports remain in CLI adapters; pure-zone effects ratchet. |
| `bun run check:fallow` | gate | decisions.modularity.send-door | import-pinned | Only the answer handler imports the send operation; other imports are restricted to named pure state helpers. |
| `bun run check:fallow` | gate | memory.structure.file-jobs | whole criterion | Physical files over 800 lines and shallow public interfaces ratchet; file scores are emitted by Fallow. |
| `bun run check:dupes` | gate | foundations.reuse.one-helper | whole criterion | Semantic near-miss clone instances spanning directories match the exact fingerprint inventory. |
| `bun run check:dupes` | gate | capture.reuse.normalization | one-each | Clone candidates ratchet; whether two normalizers have the same meaning still needs review. |
| `bun run check:biome` | gate | repo.structure.size-cap | whole criterion | All applicable built-in and nursery rules, including logical file/function length and complexity, use exact rule counts. |
| `bun run check:biome` | gate | memory.structure.glossary-names | whole criterion | Naming conventions and async function declarations ending Of ratchet. |
| `bun run check:biome` | gate | host.server.job-supervision | status, recover | Empty catches (built-in) and empty/undefined promise catch handlers (Grit) ratchet. |
| `bun run check:biome` | gate | decisions.modularity.send-door | answered, shown-draft | Exported async send declarations require an AnsweredSend parameter syntactically; semantic send tests own authorization. |
| `bun run check:biome` | gate | decisions.reuse.card-state | fold, one-change | A repeated CardState type declaration in decisions is rejected; built-in exhaustive switch rules own switch syntax. |
| `bun run check:biome` | gate | decisions.scale.poll-projections | cached | setTimeout in decisions and reads ratchets; no inferred TTL exemptions. |
| `bun run check:biome` | gate | host.modularity.cli-io-policy | separate, no-flags | Command-typed helper function parameters ratchet outside command adapters. |
| `bun run check:biome` | gate | host.modularity.platform-seam | confined, no-branch | Direct process.platform reads outside core platform/bootstrap ratchet. |
| `bun run check:biome` | gate | host.reuse.phase-inventory | shared | Direct runProcessingStep calls in CLI/night adapters ratchet. |
| `bun run check:biome` | gate | host.reuse.release-mechanism | only | Literal pragma user_version queries outside the desk step runner ratchet. |
| `bun run check:biome` | gate | capture.reuse.normalization | archive-tx, no-branch | Literal write SQL via exec in source adapters and adapter-name branches in shared normalization ratchet. |
| `bun run check:biome` | gate | connector.reuse.registration-path | whole criterion | Direct registerTool outside mcp-tool ratchets. |
| `bun run check:biome` | gate | connector.server.input-validation | whole criterion | Object-literal inputSchema fields ratchet; full schema correctness remains semantic. |
| `bun run check:biome` | gate | connector.modularity.surface-wording | whole criterion | Phone/agent caller equality branches in connector files ratchet. |
| `bun run check:biome` | gate | desk.agent.content-is-data | whole criterion | Recorded/source content variables used as literal system-message content are rejected. |
| `bun run check:biome` | gate | desk.modularity.turn-context | whole criterion | Literal main-ask cause equality branches ratchet. |
| `bun run check:biome` | gate | models.agent.calls-see-no-tools | whole criterion | Tools object properties inside the model layer ratchet. |
| `bun run check:biome` | gate | tooling.scripts.shared-helpers | whole criterion | Direct parseArgs calls outside the script CLI helper ratchet. |
| `bun run check:gates` | gate | repo.gating.baselines-shrink | all-shrink, exact, dated | Shared ratchet/exemption/retirement fixtures and every Grit rejecting/passing fixture pass. The main check runs these once with the semantic suite. |
| `bun run check:gates` | gate | repo.structure.instructions-accurate | paths, generated, same-pr | Instruction paths resolve; separate generated prompt-doc check remains in the main check. |
| `bun run check:gates` | gate | repo.gating.privacy-scrub | hosts | Security host declarations match the code. The main check separately runs privacy scrub on repository text. |
| `bun scripts/gates/ts-probes.ts 1` | probe | decisions.reuse.card-state | readers | Harvest candidate list 1; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 2` | probe | decisions.scale.poll-projections | scoped | Harvest candidate list 2; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 3` | probe | decisions.scale.poll-projections | affected | Harvest candidate list 3; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 4` | probe | decisions.server.answer-validation | stale | Harvest candidate list 4; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 5` | probe | decisions.server.send-once | main | Harvest candidate list 5; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 6` | probe | decisions.server.send-once | started | Harvest candidate list 6; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 7` | probe | decisions.simplicity.earned-variants | producer | Harvest candidate list 7; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 8` | probe | decisions.simplicity.earned-variants | consumer | Harvest candidate list 8; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 9` | probe | host.gating.release-safety | lock | Harvest candidate list 9; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 10` | probe | host.modularity.job-shape | replace | Harvest candidate list 10; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 11` | probe | host.modularity.job-shape | phases | Harvest candidate list 11; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 12` | probe | host.modularity.platform-seam | interface | Harvest candidate list 12; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 13` | probe | host.reuse.phase-inventory | derived | Harvest candidate list 13; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 14` | probe | host.reuse.phase-inventory | derived | Harvest candidate list 14; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 15` | probe | host.reuse.release-mechanism | lock-marker | Harvest candidate list 15; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 16` | probe | host.reuse.release-mechanism | lock-marker | Harvest candidate list 16; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 17` | probe | host.scale.release-work | markers-any | Harvest candidate list 17; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 18` | probe | host.scale.release-work | markers | Harvest candidate list 18; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 19` | probe | host.scale.release-work | resume | Harvest candidate list 19; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 20` | probe | host.scale.release-work | no-reads | Harvest candidate list 20; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 21` | probe | host.server.backup-restore | encrypted, verified | Harvest candidate list 21; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 22` | probe | host.server.backup-restore | status | Harvest candidate list 22; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 23` | probe | host.server.job-supervision | all | Harvest candidate list 23; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 24` | probe | host.server.job-supervision | timeout, stuck | Harvest candidate list 24; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 25` | probe | host.server.job-supervision | recover | Harvest candidate list 25; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 26` | probe | repo.gating.baselines-shrink | entries | Harvest candidate list 26; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 27` | probe | repo.gating.e2e-key-flows | release | Harvest candidate list 27; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 28` | probe | repo.simplicity.compatibility-inventory | list | Harvest candidate list 28; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 29` | probe | repo.simplicity.compatibility-inventory | conditions | Harvest candidate list 29; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 30` | probe | repo.simplicity.compatibility-inventory | complete | Harvest candidate list 30; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 31` | probe | capture.modularity.source-contract | one-edit | Harvest candidate list 31; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 32` | probe | capture.scale.incremental-copies | watermark-all | Harvest candidate list 32; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 33` | probe | capture.scale.incremental-copies | recovery | Harvest candidate list 33; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 34` | probe | capture.scale.windowed-queries | cursor | Harvest candidate list 34; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 35` | probe | capture.simplicity.earned-contracts | single-reasoned | Harvest candidate list 35; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 36` | probe | mac.native.failure-visible | all | Harvest candidate list 36; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 37` | probe | mac.native.failure-visible | tested | Harvest candidate list 37; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 38` | probe | mac.native.supervision | tested | Harvest candidate list 38; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 39` | probe | addons.pipeline.off-means-off | whole criterion | Harvest candidate list 39; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 40` | probe | addons.scale.changed-periods | whole criterion | Harvest candidate list 40; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 41` | probe | connector.reuse.capability-policy | whole criterion | Harvest candidate list 41; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 42` | probe | connector.scale.connector-budgets | whole criterion | Harvest candidate list 42; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 43` | probe | connector.scale.server-lifetime | whole criterion | Harvest candidate list 43; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 44` | probe | connector.simplicity.earned-surface | whole criterion | Harvest candidate list 44; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 45` | probe | desk.agent.spending-stops | whole criterion | Harvest candidate list 45; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 46` | probe | desk.scale.card-work | whole criterion | Harvest candidate list 46; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 47` | probe | desk.server.store-steps | whole criterion | Harvest candidate list 47; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 48` | probe | foundations.reuse.truth-status-parsers | whole criterion | Harvest candidate list 48; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 49` | probe | kit.modularity.kit-responsibilities | whole criterion | Harvest candidate list 49; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 50` | probe | kit.native.background-budget | whole criterion | Harvest candidate list 50; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 51` | probe | kit.scale.bounded-client-state | whole criterion | Harvest candidate list 51; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 52` | probe | matters.pipeline.idempotent-passes | whole criterion | Harvest candidate list 52; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 53` | probe | matters.reuse.subject-effects | whole criterion | Harvest candidate list 53; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 54` | probe | memory.pipeline.cached-reruns | whole criterion | Harvest candidate list 54; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 55` | probe | memory.pipeline.derived-rebuildable | whole criterion | Harvest candidate list 55; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 56` | probe | memory.scale.incremental-index | whole criterion | Harvest candidate list 56; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 57` | probe | models.agent.quota-budgets | whole criterion | Harvest candidate list 57; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 58` | probe | voice.pipeline.paid-work-once | whole criterion | Harvest candidate list 58; evidence for human judgment, never a compliance verdict. |
| `bun scripts/gates/ts-probes.ts 59` | probe | voice.scale.streamed-backup | whole criterion | Harvest candidate list 59; evidence for human judgment, never a compliance verdict. |

The syntax gates prove their stated pattern inventories, not full architectural or UX compliance.
For example, the single-line limit gate lists every literal `lineLimit(1)` rather than guessing whether truncation is justified.
The existing design-system semantic tests still check component ownership, exceptions and reuse beyond these patterns.



## TypeScript ownership and exceptions

Biome owns formatting and local syntax. Fallow owns the graph, clone detection and effect catalogue. Fallow cognitive, cyclomatic and CRAP gates are off because Biome owns function complexity; Fallow health retains physical line counts, directory shape and scores. Biome logical line counts exclude trivia and measure a different bound. No type-aware sidecar is installed. Fallow graph diagnostics fail analysis except `glob-matched-no-package-json`: native app directories are not npm workspaces, and explicit TS hook entries remain analyzed. Existing semantic cycle tests additionally trace type-only and workspace edges, rather than duplicating Fallow's runtime graph.

Fallow storage effects include pure path.join calls; filesystem imports instead enforce the storage seam, while database/network/shell effects are scoped to the four pure zones (no global query-name database ban). pdfunite is supplied by Poppler and xcodegen by the native build toolchain, not npm packages.

Biome enables every built-in and nursery rule explicitly over Ultracite 8.3.2. Import fixes and formatting are mechanical; regex Unicode flags and capture groups are baselined, never auto-rewritten. Exact inventories fail both new counts and stale allowances; all JSON inventories are registered in baselines.ts and compared with the merge base. Built-ins use per-rule counts; local patterns and Fallow findings use file/rule or clone-fingerprint keys. As with any count baseline, a same-rule replacement at an unchanged count is not an identity proof.

Custom syntax gates prove only the patterns in their rejection fixtures, including their passing neighbours and path scopes. Aliased functions, computed SQL, differently named content variables and whole-program type provenance require semantic tests or review.

### Disabled built-in rules (one reason each)

- `correctness/noNextAsyncClientComponent`: The named framework is not used in this workspace.
- `correctness/noNodejsModules`: Life is a Bun host application using Node-compatible modules.
- `correctness/noProcessGlobal`: Bun exposes the process global used by host and development code.
- `correctness/noQwikUseVisibleTask`: The named framework is not used in this workspace.
- `correctness/noReactNativeRawText`: The named framework is not used in this workspace.
- `correctness/noSolidDestructuredProps`: The named framework is not used in this workspace.
- `correctness/noVueDataObjectDeclaration`: The named framework is not used in this workspace.
- `correctness/noVueDuplicateKeys`: The named framework is not used in this workspace.
- `correctness/noVueImportCompilerMacros`: The named framework is not used in this workspace.
- `correctness/noVueRefAsOperand`: The named framework is not used in this workspace.
- `correctness/noVueReservedKeys`: The named framework is not used in this workspace.
- `correctness/noVueReservedProps`: The named framework is not used in this workspace.
- `correctness/noVueSetupPropsReactivityLoss`: The named framework is not used in this workspace.
- `correctness/noVueVIfWithVFor`: The named framework is not used in this workspace.
- `correctness/noVueVOnNumberValues`: The named framework is not used in this workspace.
- `correctness/useImportExtensions`: Bun resolves extensionless TypeScript imports; Node .js suffixes do not name the source files.
- `correctness/useQwikClasslist`: The named framework is not used in this workspace.
- `correctness/useQwikLoaderLocation`: The named framework is not used in this workspace.
- `correctness/useQwikMethodUsage`: The named framework is not used in this workspace.
- `correctness/useQwikValidLexicalScope`: The named framework is not used in this workspace.
- `correctness/useReactNativePlatformComponents`: The named framework is not used in this workspace.
- `correctness/useVueVForKey`: The named framework is not used in this workspace.
- `correctness/useVueValidTemplateRoot`: The named framework is not used in this workspace.
- `correctness/useVueValidVBind`: The named framework is not used in this workspace.
- `correctness/useVueValidVCloak`: The named framework is not used in this workspace.
- `correctness/useVueValidVElse`: The named framework is not used in this workspace.
- `correctness/useVueValidVElseIf`: The named framework is not used in this workspace.
- `correctness/useVueValidVFor`: The named framework is not used in this workspace.
- `correctness/useVueValidVHtml`: The named framework is not used in this workspace.
- `correctness/useVueValidVIf`: The named framework is not used in this workspace.
- `correctness/useVueValidVOn`: The named framework is not used in this workspace.
- `correctness/useVueValidVOnce`: The named framework is not used in this workspace.
- `correctness/useVueValidVPre`: The named framework is not used in this workspace.
- `correctness/useVueValidVText`: The named framework is not used in this workspace.
- `nursery/noAstroComponentDefaultExport`: The named framework is not used in this workspace.
- `nursery/noAstroConflictingSetDirectives`: The named framework is not used in this workspace.
- `nursery/noAstroSetHtmlDirective`: The named framework is not used in this workspace.
- `nursery/noBunModules`: Life runs on Bun and deliberately uses bun: modules.
- `nursery/noConvexCollectInQuery`: The named framework is not used in this workspace.
- `nursery/noConvexDuplicateIndexes`: The named framework is not used in this workspace.
- `nursery/noConvexOldRegisteredFunctionSyntax`: The named framework is not used in this workspace.
- `nursery/noConvexProcessEnv`: The named framework is not used in this workspace.
- `nursery/noConvexQueryFilter`: The named framework is not used in this workspace.
- `nursery/noConvexTimeOrRandomInQueries`: The named framework is not used in this workspace.
- `nursery/noConvexTopOfHourCrons`: The named framework is not used in this workspace.
- `nursery/noConvexWrongRuntimeImports`: The named framework is not used in this workspace.
- `nursery/noSvelteAddEventListener`: The named framework is not used in this workspace.
- `nursery/noSvelteAsyncStore`: The named framework is not used in this workspace.
- `nursery/noSvelteAtDebugTags`: The named framework is not used in this workspace.
- `nursery/noSvelteAtHtmlTags`: The named framework is not used in this workspace.
- `nursery/noSvelteBindValueOnCheckableInputs`: The named framework is not used in this workspace.
- `nursery/noSvelteClassDirective`: The named framework is not used in this workspace.
- `nursery/noSvelteExportLet`: The named framework is not used in this workspace.
- `nursery/noSvelteIgnoredUnsubscribe`: The named framework is not used in this workspace.
- `nursery/noSvelteInspect`: The named framework is not used in this workspace.
- `nursery/noSvelteInternal`: The named framework is not used in this workspace.
- `nursery/noSvelteLegacyConst`: The named framework is not used in this workspace.
- `nursery/noSvelteObjectInTextMustaches`: The named framework is not used in this workspace.
- `nursery/noSvelteUnnecessaryStateWrap`: The named framework is not used in this workspace.
- `nursery/noSvelteUselessDerivedBy`: The named framework is not used in this workspace.
- `nursery/noVueAsyncComputed`: The named framework is not used in this workspace.
- `nursery/noVueBooleanDefault`: The named framework is not used in this workspace.
- `nursery/noVueChildContent`: The named framework is not used in this workspace.
- `nursery/noVueComputedPropertiesInData`: The named framework is not used in this workspace.
- `nursery/noVueComputedPropertyCall`: The named framework is not used in this workspace.
- `nursery/noVueContentOutsideBlock`: The named framework is not used in this workspace.
- `nursery/noVueDefineModelDefault`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedConfigKeyCodes`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedDeleteSet`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedDestroyedLifecycle`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedEventsApi`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedFilter`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedFunctionalTemplate`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedHtmlElementIs`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedInlineTemplate`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedListeners`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedModelDefinition`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedPropsDefaultThis`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedRouterLinkTagProp`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedScopeAttribute`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedScopedSlots`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedSlotAttribute`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedSlotScope`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedVBindSync`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedVIs`: The named framework is not used in this workspace.
- `nursery/noVueDeprecatedVOnNativeModifier`: The named framework is not used in this workspace.
- `nursery/noVueDuplicateVElseIf`: The named framework is not used in this workspace.
- `nursery/noVueExcessiveProps`: The named framework is not used in this workspace.
- `nursery/noVueExportInScriptSetup`: The named framework is not used in this workspace.
- `nursery/noVueExposeAfterAwait`: The named framework is not used in this workspace.
- `nursery/noVueLifecycleAfterAwait`: The named framework is not used in this workspace.
- `nursery/noVueLoneTemplate`: The named framework is not used in this workspace.
- `nursery/noVueMixin`: The named framework is not used in this workspace.
- `nursery/noVueMultipleObjectsInClass`: The named framework is not used in this workspace.
- `nursery/noVueMultipleSlotArgs`: The named framework is not used in this workspace.
- `nursery/noVueMutatingProps`: The named framework is not used in this workspace.
- `nursery/noVueNegationElse`: The named framework is not used in this workspace.
- `nursery/noVueRefObjectReactivityLoss`: The named framework is not used in this workspace.
- `nursery/noVueRequiredPropWithDefault`: The named framework is not used in this workspace.
- `nursery/noVueRestrictedCallAfterAwait`: The named framework is not used in this workspace.
- `nursery/noVueRestrictedComponentOptions`: The named framework is not used in this workspace.
- `nursery/noVueRestrictedVOn`: The named framework is not used in this workspace.
- `nursery/noVueRootVIf`: The named framework is not used in this workspace.
- `nursery/noVueShadowNativeEvents`: The named framework is not used in this workspace.
- `nursery/noVueSideEffectsInComputed`: The named framework is not used in this workspace.
- `nursery/noVueTemplateKey`: The named framework is not used in this workspace.
- `nursery/noVueTemplateShadow`: The named framework is not used in this workspace.
- `nursery/noVueTextareaMustache`: The named framework is not used in this workspace.
- `nursery/noVueThisInBeforeRouteEnter`: The named framework is not used in this workspace.
- `nursery/noVueThisInTemplate`: The named framework is not used in this workspace.
- `nursery/noVueUndeclaredDirectives`: The named framework is not used in this workspace.
- `nursery/noVueUndeclaredEmits`: The named framework is not used in this workspace.
- `nursery/noVueUndeclaredProperties`: The named framework is not used in this workspace.
- `nursery/noVueUndeclaredSlots`: The named framework is not used in this workspace.
- `nursery/noVueUnusedEmitDeclarations`: The named framework is not used in this workspace.
- `nursery/noVueUnusedRefs`: The named framework is not used in this workspace.
- `nursery/noVueUselessTemplateAttributes`: The named framework is not used in this workspace.
- `nursery/noVueUselessVBind`: The named framework is not used in this workspace.
- `nursery/noVueVForTemplateKeyOnChild`: The named framework is not used in this workspace.
- `nursery/noVueVHtml`: The named framework is not used in this workspace.
- `nursery/noVueVText`: The named framework is not used in this workspace.
- `nursery/noVueVTextVHtmlOnComponent`: The named framework is not used in this workspace.
- `nursery/noVueWatchAfterAwait`: The named framework is not used in this workspace.
- `nursery/useAstroClientOnlyDirectiveValue`: The named framework is not used in this workspace.
- `nursery/useConvexAccessControl`: The named framework is not used in this workspace.
- `nursery/useConvexArgsValidator`: The named framework is not used in this workspace.
- `nursery/useConvexExplicitTableIds`: The named framework is not used in this workspace.
- `nursery/useNextScriptForGoogleAnalytics`: The named framework is not used in this workspace.
- `nursery/useReactNativeValidPlatformColors`: The named framework is not used in this workspace.
- `nursery/useSvelteEventDispatcherTypes`: The named framework is not used in this workspace.
- `nursery/useSvelteKitResolve`: The named framework is not used in this workspace.
- `nursery/useSvelteKitRuneImports`: The named framework is not used in this workspace.
- `nursery/useSvelteReactiveClasses`: The named framework is not used in this workspace.
- `nursery/useSvelteRequireEachKey`: The named framework is not used in this workspace.
- `nursery/useSvelteShorthandDirective`: The named framework is not used in this workspace.
- `nursery/useSvelteStoreInitialValue`: The named framework is not used in this workspace.
- `nursery/useVueBaseImport`: The named framework is not used in this workspace.
- `nursery/useVueBlockOrder`: The named framework is not used in this workspace.
- `nursery/useVueBooleanPropTypeFirst`: The named framework is not used in this workspace.
- `nursery/useVueComponentIs`: The named framework is not used in this workspace.
- `nursery/useVueComputedPropertyReturn`: The named framework is not used in this workspace.
- `nursery/useVueConsistentBooleanPropStyle`: The named framework is not used in this workspace.
- `nursery/useVueConsistentDefineEmitsDeclaration`: The named framework is not used in this workspace.
- `nursery/useVueConsistentEventHyphenation`: The named framework is not used in this workspace.
- `nursery/useVueConsistentPropNameCasing`: The named framework is not used in this workspace.
- `nursery/useVueConsistentVForDelimiter`: The named framework is not used in this workspace.
- `nursery/useVueConsistentVOnHandlerStyle`: The named framework is not used in this workspace.
- `nursery/useVueConsistentVSlotStyle`: The named framework is not used in this workspace.
- `nursery/useVueDefaultExport`: The named framework is not used in this workspace.
- `nursery/useVueDefaultProp`: The named framework is not used in this workspace.
- `nursery/useVueDefineOptions`: The named framework is not used in this workspace.
- `nursery/useVueDefinePropsDestructuring`: The named framework is not used in this workspace.
- `nursery/useVueEmitValidator`: The named framework is not used in this workspace.
- `nursery/useVueEmitsValidatorReturn`: The named framework is not used in this workspace.
- `nursery/useVueMacroVariableName`: The named framework is not used in this workspace.
- `nursery/useVueMatchingComponentFileName`: The named framework is not used in this workspace.
- `nursery/useVueOneComponentPerFile`: The named framework is not used in this workspace.
- `nursery/useVuePropTypeConstructor`: The named framework is not used in this workspace.
- `nursery/useVueRegisteredComponentNameCasing`: The named framework is not used in this workspace.
- `nursery/useVueRenderReturn`: The named framework is not used in this workspace.
- `nursery/useVueSeparateStaticClass`: The named framework is not used in this workspace.
- `nursery/useVueSingleEventPayload`: The named framework is not used in this workspace.
- `nursery/useVueSlotNameCasing`: The named framework is not used in this workspace.
- `nursery/useVueSlotsAsFunctions`: The named framework is not used in this workspace.
- `nursery/useVueTemplateRef`: The named framework is not used in this workspace.
- `nursery/useVueToggleInsideTransition`: The named framework is not used in this workspace.
- `nursery/useVueTypedObjectProps`: The named framework is not used in this workspace.
- `nursery/useVueTypedProps`: The named framework is not used in this workspace.
- `nursery/useVueTypedRef`: The named framework is not used in this workspace.
- `nursery/useVueVModel`: The named framework is not used in this workspace.
- `nursery/useVueVOnExact`: The named framework is not used in this workspace.
- `nursery/useVueValidAttributeName`: The named framework is not used in this workspace.
- `nursery/useVueValidDefaultProp`: The named framework is not used in this workspace.
- `nursery/useVueValidDefineEmits`: The named framework is not used in this workspace.
- `nursery/useVueValidDefineOptions`: The named framework is not used in this workspace.
- `nursery/useVueValidDefineProps`: The named framework is not used in this workspace.
- `nursery/useVueValidNextTick`: The named framework is not used in this workspace.
- `nursery/useVueValidVIs`: The named framework is not used in this workspace.
- `nursery/useVueValidVMemo`: The named framework is not used in this workspace.
- `nursery/useVueValidVModel`: The named framework is not used in this workspace.
- `nursery/useVueValidVShow`: The named framework is not used in this workspace.
- `nursery/useVueValidVSlot`: The named framework is not used in this workspace.
- `performance/useSolidForComponent`: The named framework is not used in this workspace.
- `performance/useVueVapor`: The named framework is not used in this workspace.
- `style/noReactNativeLiteralColors`: The named framework is not used in this workspace.
- `style/noTernary`: Conflicts with the stricter noNestedTernary rule; simple conditional expressions remain valid.
- `style/noVueOptionsApi`: The named framework is not used in this workspace.
- `style/useVueConsistentDefinePropsDeclaration`: The named framework is not used in this workspace.
- `style/useVueConsistentVBindStyle`: The named framework is not used in this workspace.
- `style/useVueConsistentVOnStyle`: The named framework is not used in this workspace.
- `style/useVueDefineMacrosOrder`: The named framework is not used in this workspace.
- `style/useVueHyphenatedAttributes`: The named framework is not used in this workspace.
- `style/useVueMultiWordComponentNames`: The named framework is not used in this workspace.
- `style/useVueNextTickPromise`: The named framework is not used in this workspace.
- `suspicious/noReactNativeDeepImports`: The named framework is not used in this workspace.
- `suspicious/noVueArrowFuncInWatch`: The named framework is not used in this workspace.
