# Contributing to Life

Windows and macOS are first-class hosts. For a shared host change, exercise the common behavior and check each
platform's setup, permissions and restart behavior where affected. Say which checks ran on which platform and what
still needs a real installation. See the [pilot checklist](docs/plans/2026-12-06-pilot-go-live-checklist.md).

[How code moves](docs/workflow.md) maps the whole path and its priorities in diagrams. Use your own editor, agent and review process. Start with [Life’s boundaries](AGENTS.md#boundaries) and the instructions in the area you change. Work outside the running checkout. Use only synthetic fixtures. Never bring personal data, account tokens or signing keys into a development environment.

## Try a change

From a fresh clone with Git and Bun, in an isolated account without Life data or credentials, try a small word clipping change in `apps/server/src/core/clip-words.ts` and check its examples.

```sh
git switch -c word-clipping
bun install --frozen-lockfile --ignore-scripts
git config --local core.hooksPath .githooks
bun test --isolate ./apps/server/src/core/clip-words.test.ts
```

Add a case that would have caught the bug. Run single-file tests locally for fast iteration, and dispatch a hosted group when you want one (`gh workflow run portable.yml --ref <branch> -f group=<group>`). Full suites run on promotion, not per PR. Inspect commands and dependencies before broader checks. [The check](docs/operations.md#the-check) can include live evaluations. For attention changes, run `bun test --isolate ./scripts/evals/matter-eval.test.ts` offline and leave the live evaluation to the maintainer. Never copy owner data or credentials to make a check pass. Say what changed, what you checked and what remains unverified, especially private or Mac-only behavior. Use ordinary Git authorship. Keep historical review findings and reassess affected conclusions when inputs change.

## What you can run

- **Hosted CI on GitHub's runners**, for any branch you push: `gh workflow run portable.yml --ref <branch> -f group=<group>`, where `<group>` is `static`, `voice` or `application` (Linux, about 1 to 5 minutes each), `apple` (GitHub macOS with Xcode 27) or `all`. Add `-f filter=<test file>` for one Bun test file (it runs only in the `voice` and `application` groups; `static` or `apple` with a filter is refused); a filtered run never counts as full proof. An unfiltered, untitled non-`main`/`production`/`promote/*` branch dispatch scopes checks against the merge base with `main` (`Life CI [scoped-branch]`), looks up full or scoped proof caches, and saves only `-scoped-` proof keys (never credited as full proof by local `--unless-passed`); pass `-f title=...` for an unscoped full run without base comparison. Hosted macOS jobs across `portable.yml`, `phone-build.yml` and `release.yml` share 4 bounded `queue: max` concurrency groups so `promote/*` keeps the 5th slot free. A branch dispatch posts `Life CI / <group>` on the checked commit, with ` (filtered)` for a single-file run. It appears on a PR whose head matches that commit. It reports after landing; never wait on it. Follow the status link or read failures with `gh run view <id> --log-failed`. One run per branch and group at a time: a new dispatch of the same group cancels the running one, while other groups keep running, so dispatch only the groups you need.
- **The shared Mac** runs the owner's live services and is often loaded. Single test files are quick here; hosted CI is the easy option for repo-wide gates, Swift builds and suites.
- **Your change's lint, in about a second:** `bun run lint:changed` lints the files changed since the merge base with `origin/main` the way promotion judges them: `bun lint` against `scripts/gates/lint-suppressions.json` (plain `bun lint <file>` ignores those counts, so a file one over passes it) and SwiftLint per file and rule against the merge base. Cite it in the proof of any TypeScript or Swift change. It never runs at the door.
- **Never on runners:** secrets, owner data, private and live checks. Those run locally and on promotion only.
- Billing and minute limits are unknown here: check `gh` if a choice depends on them.

## What blocks

This is what blocks **promotion to production**. On main only invariant gates block; every other failure lands and is repaired ([how code moves](docs/workflow.md)). Style findings never block a merge or a release; real risks block promotion. The classification lives in `scripts/gates/finding-classes.ts` for the Fallow and Swift gates (unknown rules block) and, for `bun lint`, in each rule's level: `error` blocks, `warn` is listed, and the listed or switched-off rules are named in `scripts/gates/lint-allowances.json`. Formatting (`bun fmt`) is listed; a file it cannot parse blocks.

- **Blocks:** build and test failures, privacy and security checks (`scripts/gates/what-leaves.test.ts`, `scripts/gates/scrub-check.ts`), unapproved behaviour changes (`scripts/gates/behaviour-baseline.test.ts`), data and invariant gates, risk-type lint (promise misuse through `bun lint --type-aware`, unsafe concurrency, production `force_try`/`force_unwrapping`, a lint error over `scripts/gates/lint-suppressions.json`), connector tool registration mismatches (`tools/life-naming.py --check-all`), new past-due rows in `scripts/gates/exemptions.json` or `scripts/gates/retiring.json`, and any rise in a baseline or ceiling file (`scripts/gates/baselines.ts`).
- **Listed (`listed:` lines, never failing):** style, formatting, length, complexity, unused-code, dupes, swift format, retired-name and doc/hygiene checks, existing past-due or closed-issue dated rows (expired waivers stay in force), and listed gate tests (`LIFE_LISTED=1`). Daily cleanup works through the `listed:` output, newest first. A PR's reviewer flags the `listed:` lines it adds as nits, and its builder fixes the cheap ones before landing.

## Submit work

Open a PR from a fork if available, or send the maintainer a patch from `git format-patch --stdout <base>..HEAD` through an approved private channel. Keep private source private. Contributors have no main, tag, Actions, signing or release access. Keep write access restricted until [release secrets](docs/releasing.md) are isolated and tag and runner permissions have been tested.

A maintainer inspects the submitted diff, dependencies, scripts and workflows in isolation before running anything privileged. Apply trusted commits with `git am` or `git cherry-pick` to a maintainer topic branch. Compare authors and the complete diff against the submission, reassess any conflicts and open a same-repository PR. The local publisher only accepts this kind of PR. Complete private checks on the accepted revision. Resolve blockers and honor owner holds before publishing.

## Owner publication

Builders branch from `origin/main`, land on main and move on; the owner's own devices follow main. Public releases ship production, which only receives main snapshots the promoter verified in full ([Promotion](docs/releasing.md#promotion)).

If only Life CI is pending after review, land now. When unsure, run `tools/merge-pr.sh NUMBER --check-only` on your PR branch. It can confirm that pending Life CI is optional for the reviewed head. It neither publishes nor clears a failure. The merge command rechecks admission and privacy.

A PR to main lands on its review and its shown outcome, with no blocking landing check or CI wait. After every landing through `scripts/doors/publication.py` (PR squash or direct push), the door starts a detached post-land measurement (`scripts/doors/door-measure.ts`) on the exact landed commit once the publication lock is released, appending one JSON line to `<git common dir>/life-door/measure.jsonl` (disable with `LIFE_DOOR_MEASURE=0` or `<git common dir>/life-door/off`); landings still never wait on it. Its body needs a `## Focused review` of the exact head with `Reviewed head: <sha>`, `Result: clear` and its proof, in any order: a `Proof:` line or a `### Proof` section, as long and rich as it needs (Markdown, screenshots, video, diagrams, rich HTML). A failing check on the reviewed head, new or inherited, does not block `Result: clear` or the landing: name it in the proof and the promoter's repair cycle fixes it. Only an invariant gate (privacy, security, data, sends) blocks a landing on main. Promotion still requires a fully passing run. Prefer a real end-to-end demonstration: the UI journey with synthetic data, or a request's observed response and resulting state. A PR to main touching a `strict` path in `.work-on-code.json` also names its one independent reviewer on a `Reviewer:` line; neither its builder nor the coordinator that directed it reviews it, not even a later change (the door refuses a line like "Opus, coordinator delta check": get a fresh independent recheck instead). A fix carries its regression case. A boundary change shows its rejection too. Say whether the proof was local, simulated or live. Show rich proof to the owner in T3 directly; publish only synthetic or sanitized evidence (no private data, secrets or local paths). The squash references the PR's proof, never copies it. Then `tools/merge-pr.sh NUMBER` from a clean checkout of the PR head or of current main (any branch name; it fetches the PR head itself): it keeps holds, conflicts, the privacy scan of every commit, retirement checks, the lock and lost-response recovery. Stop once your PR is on main; nothing waits for production.

For routine, reversible changes use `tools/push-main.sh` from a clean branch containing current `origin/main`. Use a PR whenever effects are uncertain or involve access, private data, sends, persistence, migrations, runtime prompts, dependencies, gates, signing or release. A harmless-looking filename never authorizes those effects.

An emergency fix that cannot wait for promotion is a PR to `production`. It takes the full landing check (a clean Git merge runs the checks against the proposed squash in a temporary checkout) and folds back into main automatically. If a target moved, refresh the branch, reassess and retry. See [recovery](docs/builders.md#review-and-merge) for uncertain writes. Close an epic with `tools/close-epic.sh` after proving completion and clearing retirement searches.

GitHub restricts main and production updates to the owner. Local tools coordinate one clone and enforce evidence for participating writers; the pre-push hook refuses a production write without the promoter's evidence. The owner never pushes code: every commit comes from an agent, instructed loosely by him or by delegation, and it pushes with his credentials. A write that skips these tools is an agent's bypass, never his, and a bypassed or missing hook cannot stop it. His own Mac, iPhone and relays follow main after ten quiet minutes; production is for public releases. Keep signing, release checks and health probes intact.
