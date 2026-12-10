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

| command | kind (gate/probe/slow) | criterion id | clause id | what it proves |
|---|---|---|---|---|
| `bun run check:swiftlint` | gate | mac.structure.target-jobs | files | Exact per-rule semantic lint baseline: file/type/function/closure length, complexity, nesting and naming. |
| `bun run check:swiftlint` | gate | kit.native.concurrency | whole criterion | Zero production force try/unwrap; all applicable non-formatting opt-ins ratchet. Swift 6 builds separately prove compiler concurrency checks. |
| `bun run check:sg` | gate | kit.native.concurrency | whole criterion | Detached tasks and main queue references never increase; unchecked Sendable declarations stay individually listed. |
| `bun run check:sg` | gate | mac.native.failure-visible | try | Production `try?` counts never increase, including iOS. A comment does not exempt a swallowed error. |
| `bun run check:sg` | gate | mac.frontend.setup-state | no-logic | Setup view throwing expressions and direct I/O constructors ratchet. |
| `bun run check:sg` | gate | mac.modularity.helper-verbs | one-decode | JSONDecoder construction outside Wire targets ratchets. |
| `bun run check:sg` | gate | mac.structure.target-jobs | no-bag | Utils, Utilities, Helpers and Common filenames are rejected in Mac source targets. |
| `bun run check:sg` | gate | kit.frontend.navigation-owner | whole criterion | NavigationStack construction outside Router files ratchets. |
| `bun run check:sg` | gate | kit.frontend.store-fetching | whole criterion | URLSession references inside View declarations ratchet. |
| `bun run check:sg` | gate | kit.modularity.paired-context | whole criterion | Optional PairingTarget types ratchet. |
| `bun run check:sg` | gate | kit.structure.glossary-names | whole criterion | Retired AskRow, AskList, AskFullScreenView, Asks and ThreadAsk type identifiers ratchet. |
| `bun run check:sg` | gate | phone.frontend.atomic-tokens | whole criterion | Raw Color, system fonts, numeric spacing/padding/radius, fixed heights and single-line limits ratchet, including nested expressions. |
| `bun run check:sg` | gate | phone.gating.visual-reuse | screens, primitives, rejects | Token owners and documented drawing fixtures are scoped out; AST rejection fixtures exercise literals inside ternaries and modifiers. |
| `bun run check:sg` | gate | phone.frontend.render-cost | bodies | Detector and formatter construction in body properties ratchets. |
| `bun run check:sg` | gate | phone.frontend.view-state | outside, intents | Task/group construction in body properties ratchets, including closures. |
| `bun run check:sg` | gate | repo.gating.check-coverage | apps | Every production Preview macro must be unreachable without DEBUG, across nested and compound conditional branches. |
| `sg test` | gate | phone.gating.visual-reuse | rejects | Positive and rejection fixtures for every Swift AST rule. |
| `bun run check:periphery` | slow | kit.simplicity.earned-machinery | whole criterion | Build-backed exact unused-symbol, import and assign-only property inventory for Kit and LifeWire. |
| `bun run check:periphery` | slow | phone.simplicity.earned-machinery | whole criterion | Same inventory for Mac app and helper. Public declarations are retained for external callers; Xcode-only app sources are outside this SwiftPM scan. |
| `bun run check:swiftlint` | gate | repo.gating.baselines-shrink | all-shrink, exact | Current lint counts match exactly; allowances cannot rise against the merge base. |
| `bun run check:sg` | gate | repo.gating.baselines-shrink | all-shrink, exact | Current AST counts and unchecked Sendable list match exactly; allowances cannot rise. |
| `bun run check:periphery` | slow | repo.gating.baselines-shrink | all-shrink, exact | Current unused-symbol inventory matches exactly; allowances cannot rise. |
| `bun scripts/gates/swift-probes.ts catches` | probe | mac.native.failure-visible | all | Every Mac catch body, for failure-handling judgment. |
| `bun scripts/gates/swift-probes.ts failure-tests` | probe | mac.native.failure-visible | tested | Swift Testing and XCTest test declarations in Mac test targets. |
| `bun scripts/gates/swift-probes.ts supervision-tests` | probe | mac.native.supervision | tested | Crash, sleep, update and rollback test candidates. |
| `bun scripts/gates/swift-probes.ts kit-data` | probe | kit.modularity.kit-responsibilities | whole criterion | Async throwing Data-returning Kit functions with bodies. |
| `bun scripts/gates/swift-probes.ts background-budget` | probe | kit.native.background-budget | whole criterion | Background scheduler, published timer and task sleep candidates. |
| `bun scripts/gates/swift-probes.ts client-state` | probe | kit.scale.bounded-client-state | whole criterion | Dictionary and cache declaration candidates. |

The syntax gates prove their stated pattern inventories, not full architectural or UX compliance.
For example, the single-line limit gate lists every literal `lineLimit(1)` rather than guessing whether truncation is justified.
The existing design-system semantic tests still check component ownership, exceptions and reuse beyond these patterns.

## TypeScript & Server Gates

Phase 2A owns this section.
