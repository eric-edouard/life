# Live thread basics — handoff (1 Dec 2026)

Branch: `live-basics`, based on `a151e7e08` (fresh chat screen). Stop feature work at owner's request; another builder takes over. No PR or review in this session. The source brief and plan check contain owner quotes and local paths, so their technical requirements are summarized here rather than copied.

## Brief checklist

- [x] One shared catalog of named, described, bounded basics. `LifeConnector/Resources/design-basics.json` is consumed by Swift and the server's Zod schema (`records/design-basics.ts`); style size, weight, line spacing and dedicated thread gaps are served. Brand tests check initial defaults.
- [x] Heading change: greeting and H1 share the same 64/600 step, H2 is 32/600, H3+ is 24/600, body is 17/450. The parser already retains heading depth; the renderer now chooses three distinct steps. Updated brand and life-design documents.
- [x] Local `life design list|show|set|undo`: validated changes to state, append-only logical history, atomic publication, cross-process locking, exact previous value kept even if bundled fallback changes. Backup/restore test passes.
- [x] Read-only `read_design_catalog` with conditional `ifNot` version (no connector write). Tool registration and contract tests included.
- [~] Phone implementation: loads/validates the catalog through existing `ReadFlights` and `ReadCache`; re-reads on foreground and answer completion; resets on pairing; invalid/unavailable reads keep last good values. Live behavior not yet visually proven.
- [x] Owner bubble: separate size, weight, line spacing, allowed named backgrounds or light/dark hex pair, none removes padding, right/center whole-bubble alignment, foreground calculated for contrast. UI rendering on both appearances still needs visual proof.
- [x] Ask Life's `MAIN_BRIEF` includes the actual helper command (state and code directory and `selfCommandOf`). Made-up request test exercises the real checkout CLI through the desk's fake runtime; separately compiled helper's `design show` succeeded. Real model/installed-app Ask Life request is not proven.
- [x] Docs: immediate publication without PR, refresh bundled fallback on Swift building-block PR/release, read-only connector, glossary, renamed dated index to Picked scenes. No changes to prompts or SECURITY.md.
- [~] Tests/build: server and design targeted tests pass; full branch gate initially failed for two test assumptions now fixed. Simulator build returned 0 and produced app, but visual proof incomplete. New Swift test not yet run.
- [ ] Complete simulator before/after screenshots in the brief's scratchpad/fresh folder using synthetic data and a CLI set. No real phone or live checkout.
- [ ] After takeover: finish verification, then open PR titled “Serve the thread's text and spacing from Life” with debt plan once authorized. This session opens no PR.

## Plan review: all ten findings

1. Shared defaults: JSON shared across server and Swift, heading scale and Dynamic Type preserved; brand/design checks updated.
2. Kept existing Markdown parser; renderer explicitly selects H1, H2, H3+.
3. Revisions serialized with existing cross-process lock, atomically written through `writeWhole`; undo after backup restoration tested. Exact previous value persisted so future fallback refresh cannot erase undo.
4. CLI sole catalog writer; connector conditional read; app renders.
5. Catalog read goes through `ReadFlights`; foreground and answer-completion trigger it. Existing flight coordination reused; simulator observation pending.
6. Validated last good catalog kept in existing read cache; pairing reset clears it; late pairing's read guarded by existing generation. Visual/offline proof pending.
7. Answer styling explicit, not font equality. Owner bubble centers through both outer insets; none removes inner padding; black/white text selected by individual appearance's luminance. Light/dark visual confirmation pending.
8. Dated scene index named Picked scenes; design catalog reserved for served values.
9. Documented immediate live publication and fallback refresh; added packaged command route to MAIN_BRIEF. Fake runtime test and compiled command separately pass, full actual Ask Life using packaged command through simulator still pending.
10. Removed superseded named Swift thread constants, reused existing cache/read/store machinery. No gallery/library/role/component changes, scope independent of future slices.

## Verification and known results

- Targeted Bun suite (design catalog, restore, MCP, brand, design decisions): 67 pass, 0 fail before later exact-undo extension.
- Ask Life synthetic request and checkout command: 1 pass, 0 fail. The fake runtime executes the command exposed in MAIN_BRIEF against test state.
- Initial `bun run check` (via heavy.sh): types, biome, fallow, scrub, cases, openapi, identity, design types, voice eval, lifelog test passed. Server/scripts test 2517 pass, 2 fail: duplicate server filename (renamed records schema to design-basics.ts); thread cover assertion pinned old stack literal (updated assertion to still check same children). Targeted imports/thread-covers/catalog tests then passed.
- After extension: design catalog test 2 pass, 0 fail incl. exact former-value undo after changed bundled default. Backup/restore and fake Ask Life targeted tests passed before final non-null assertion cleanup.
- First simulator Xcode build failed on UIFont.TextStyle.title (fixed to title1). Second simulator build through tools/heavy.sh returned exit 0 and produced lifelog.app and debug dylib. Output contained existing concurrency/cache warnings and an anomalous cache diagnostic (“command failed with exit code 0”), so actual launch remains important; check logs /tmp/life-basics-build2.log.
- Compiled helper via same Bun compile recipe as packaged helper: built successfully in isolated temp folder, `design show answer.body.size` returned 17. Isolated simulator booted, first proof stopped on invalid simctl batteryState flag; retry was terminated before launch, no before/after screenshots. No physical phone touched. Temporary proof script /tmp/life-basics-proof.sh can be resumed with isolated paths only; correct batteryState is discharging. The separate simulator created for proof is “Live Basics Isolated Proof”; it was shut down by the first attempt's trap.
- Swift changed test `DesignCatalogTests.swift` not run; run targeted Kit test through heavy.sh. Final branch-wide gate requested via normal pre-push hook; results will be reported.

## Next steps for takeover

1. Read this tracker and the original technical brief/check if available. Verify final hook result and any remaining failures, without bypassing hooks.
2. Run changed Swift test and successful simulator launch; prove CLI set changes the answer body and owner bubble from synthetic data, capture before/after; test both appearance contrast and last-good behavior if practical. No actual owner data or phone. If the fixture-based fake connector cannot prove real Ask Life/runtime path, explicitly test it on isolated made-up state.
3. Finish any scoped fixes and re-run affected tests. Then standard branch PR/review workflow only at owner's authorization; do not merge in this handoff.

## Debt plan

Tier: hard (connector and stored state). Foundation sound: one authoritative shared catalog and append-only history; use existing lock, atomic file writer, backup/restore, versioned reads, pairing generation, ReadFlights and ReadCache rather than parallel infrastructure. Only thread-specific Swift values are replaced. No new role, push, block renderer, connector write, archive table, or migration. Net additions include shared definitions and regression tests; no future gallery deletion is counted against this slice. No debt verdict run (explicit stop/no review).
