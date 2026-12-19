# Bun lint and fmt replace the old linter [REVIEWING]

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/bun-toolchain-migration

Owner's words: "migrate everything to the Bun toolchain and completely retire [the old linter], replaced by the Bun tools. Full send." Nuke rule: nothing of the old linter left outside git history. Apple's Screen Time store of the same name (`sources/screen/`, `core/file-access.ts`, settings) is a different thing and stays.

Success: `bun lint` and `bun fmt` are the only JS/TS linter and formatter; its package, config, Grit rules, baseline, inline-suppression ratchet, every inline suppression comment and every gate, hook, script, CI step, rule file, skill and doc naming the linter are gone; the lint gate is green on the tree, faster than the old linter's (median 9.2 s, p90 25 s), and no blocking rule class is weakened without saying so in the PR.

## Decisions

1. **Config.** Root `oxlint.config.ts` (its ignore patterns are relative to it) extends Ultracite's `oxlint/core` and `oxlint/react`, ignores what the old config ignored, turns off the 20 rules bun lint lacks (19 `jsdoc/*`, `typescript/no-unsafe-class-instance-assignment`) and re-expresses Life's overrides: `no-restricted-imports` for `node:crypto` `createHash` outside `core/hash.ts` (same file scope), `no-restricted-globals` for `XMLHttpRequest`, `__dirname`, `__filename`. the old linter's 800-line file cap is dropped: fallow health already enforces `--max-file-lines 800`. Rules Life switches off or demotes to listed are not written in the config: it reads them from `permanent-allowances.json` (`lint off` and `lint listed`, rule → reason). That file is already a `baselines.ts` table that may not gain a key without an `exemptions.json` row, so switching off or demoting a rule needs the existing approval (review: an inline reason table is self-approval). the old switched-off-rule guard goes.
2. **Life's 20 GritQL rules** become one local ESLint-API plugin, `rules/lint/life.ts`, one rule each (`life/no-silent-catch`, …), with the same messages and the same per-path include/exclude scopes as config overrides. Verified: bun lint runs `jsPlugins` from a TS file. One rule per invariant keeps each in its own suppression key (one `no-restricted-syntax` would let a silent-catch allowance pay for a tools-in-model-call). the old rule fixtures moves to `rules/lint/fixtures.json`; its test lints each bad/good snippet through `bun lint --stdin --stdin-filename`.
3. **Classes: severity is the class.** `error` blocks, `warn` is listed. `lint listed` holds the style, complexity and performance rules, mirroring the old linter's listed prefixes and `finding-classes.ts`'s per-rule rulings, plus the custom rules ruled listed); every other enabled rule is `error`, so an unknown rule still blocks. The custom rules keep their rulings (`flag` stays blocking). `finding-classes.ts` loses its the old linter table, prefixes and tool.
4. **Baseline: bun lint's own suppressions file.** `scripts/gates/lint-suppressions.json` (`--suppress-all` once) records existing errors per file per rule; a new error fails, exactly the old linter's per-file ratchet, so `ts-static.ts`'s scoped mode, base snapshots (`the base snapshots`) and changed-file rise check are deleted. Warnings are never recorded. No `--pass-on-unpruned-suppressions`: a fixed finding (even a count drop) fails until `bun lint --prune-suppressions` shrinks the file in the same change, so a fix can't free headroom for a new error later (verified; review blocker). `baselines.ts` reads the nested file flattened to `file rule` counts so the file itself can only shrink without an `exemptions.json` row, as `the old baseline` did.
5. **No inline escapes.** All 604 inline suppression comments go; their findings land in the suppressions file. The gate runs `--no-inline-config`, so the ratcheted file is the only escape hatch and `the inline-suppression ratchet test` (an inline-comment ratchet) is deleted, not ported.
6. **Type-aware: on.** `--type-aware` adds `no-floating-promises`, `no-misused-promises`, `await-thenable`, `no-base-to-string`, `no-implied-eval`, `no-misused-spread` and others that the old linter blocked on; without it those blocking classes are lost. Cost measured at load 732: 13 s CPU, 24 s wall, vs 2.6 s without. Kept regardless of speed (review): promise misuse blocks under CONTRIBUTING. Speed is measured, not a condition.
7. **Gate shape.** `check:lint` runs `ts-static.ts lint`, whose the old linter code is replaced by a small step: `bun lint --type-aware --no-inline-config --suppressions-location scripts/gates/lint-suppressions.json` on the whole repo (errors to stderr, blocking; warnings summed per rule as `listed:` lines for `check.ts`), then `bun fmt --list-different` (unformatted files are `listed:`; exit 2, a file that does not parse, blocks: the old linter rejected malformed JSON, bun lint ignores JSON). The check step `the old linter` becomes `lint` in `check-commands.ts`, `check.ts` preflight, `check-scope.ts` (any TS/JSON/config change runs it whole), `hosted-check.ts` (hosted CI "Static checks"), `check-interruption.ts`, the logger fixtures, `.work-on-code.json`, `docs/health/map.json`.
8. **Formatter: Ultracite's oxfmt preset** (`oxfmt.config.ts` re-exports it), not es5-commas-only. The old linter sorted imports too (organizeImports in the pre-commit hook), so the preset keeps today's behavior; es5-only would silently drop import sorting. Scope stays what the old linter formatted: TS, JS, JSON, CSS (Markdown, YAML, HTML, TOML ignored). The one-time reformat (~1,760 files) is its own commit, regenerated at land time rather than rebased, and listed in `.git-blame-ignore-revs`. Format stays listed (gate step above); `.githooks/pre-commit` runs `bun fmt` on its already-filtered fully staged files and re-adds only those (not `--staged`, which would restage partial files); the promoter's autofix runs `bun fmt` and `bun lint --fix` on its files.
9. **Door measurement.** `the door's old lint module` (the old linter JSON parsing, ceilings) is deleted; the door's `lint` check runs `bun run check:lint` at the SHA and its parent like its other checks.
10. **Other callers.** `scripts/gen/fallowrc.ts` and voice-server's `openapi` script format with `bun fmt`; the old package leaves `package.json` and `bun.lock`. No editor folder exists. Docs, `.claude/rules`, skills, AGENTS/CONTRIBUTING/SECURITY lines naming the linter are rewritten or removed; dated plans and research under `docs/plans`, `docs/research` and `plan/` are history but sit in the tree, so the nuke rule edits them too (word swap only).

## Risks

- Rule coverage changes: the old linter-only rules without an oxlint twin are listed in the PR. Zero-finding style rules not in `LISTED` block on first violation (stricter than today); move them to `LISTED` when hit.
- The reformat conflicts with sibling branches once; they rebase and run `bun fmt`.
- Hosted CI needs Bun 1.5 (set by the base commit).

## Proof

Lint gate green on the tree; timings before (the old linter, `derived/check/timings.jsonl`) and after; each custom rule's fixture bad/good through `bun lint`; a synthetic new error in a suppressed file fails the gate, a fix passes; `baselines.ts` refuses a raised suppression and a new `lint off`/`lint listed` key; an inline disable comment on a blocking fixture still fails; malformed JSON fails; a partially staged file keeps its unstaged edits through the hook; focused gate tests (`ts-static`, `finding-classes`, `baselines`, `check-scope`, `check-logger-*`, `door-measure`, `pre-commit`); `git grep -i the old linter` shows only Apple's the old linter.

Plan review (Astra, 19 Dec): PASS WITH CHANGES; all eight findings taken as above.

## Outcome (19 Dec)

- Built as planned on main 4d379df86e. Severity carries the class; `lint-allowances.json` (its own table, so the old linter's block left `permanent-allowances.json` and a new key still needs approval) holds `listed` (273 rules, 4 of them Life's own) and `off` (empty: the 20 rules bun lint lacks are dropped from the preset in `oxlint.config.ts`, not switched off by Life). `oxc/no-barrel-file` stays blocking (layer-homes' barrel check relied on it). `no-restricted-imports` (createHash) blocks; it was listed before.
- `lint-suppressions.json`: 8,208 errors in today's code, per file and rule. Against main's code under the same config, no file/rule rose except one from main moving under us.
- Gate: `check:lint` 2.9 s wall with types at load ~230 (whole repo, then `bun fmt --list-different`). Proved: a floating promise added to a suppressed file fails; malformed JSON fails; a fixed finding fails until pruned; an inline disable on a blocking fixture still fails; the pre-commit hook formats a fully staged file and leaves a partially staged one alone.
- `typescript` devDependency removed: only fallow-type-aware needs it and pulls it itself. heavy.sh's tsc routes became `bun lint`.
- PR review (Fable, 19 Dec): PASS WITH CHANGES, all taken. The gate ignores nested config files (`--disable-nested-config`); a rule id is never a "moved path" in `baselines.ts`, so a fix can't pay for a new rule key; the old linter's blocking rules the preset leaves out are back as errors (`strict-boolean-expressions`, `prefer-nullish-coalescing`, `no-unnecessary-condition`, `no-console`, the `bun:test` focused/disabled/conditional-expect/expect-expect rules), so suppressions hold 13,112; `import/no-unresolved` stays off (15,551 false hits; `bun check` catches unresolved imports); the promoter's autofix prunes after `--fix`; failure output shows only error lines.
- Regression cases: the old permanent-offs case is now `lint-permanent-allowances`; the scoped-mode case goes with the scoped mode (owner's nuke).

## Milestones

- [x] Plan · Independent review
- [x] Lint · Config, plugin, suppressions, gate
- [x] Callers · Gates, hooks, door, CI, docs nuke
- [ ] Format · Preset and reformat commit
- [ ] Land · PR review and merge
