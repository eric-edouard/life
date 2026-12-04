---
name: score-borrowed
description: Re-score how well Life implements the features it borrowed from Nod (n8n-io/nod) and Cindy (makecindy/cindy), out of 10 per feature, with the main gaps. Use on /score-borrowed or "rerun the borrowed-features scoring".
---

# Score the borrowed features

Seven read-only reviewers, one per area in [areas.md](areas.md), each compare Life's code with the reference's code and
score every item out of 10. Last results: `docs/research/*-borrowed-features/report.md` (newest wins).

## Run

1. Check out the references at the pinned commits (safe to rerun; bump a pin only on purpose, and say so in the
   report):
   ```sh
   R=~/Library/Caches/life-references
   # Shallow, and LFS skipped: a full fetch of Cindy (2.5 GB) took over 10 minutes.
   pin() { [ -d "$R/$1" ] || git init -q "$R/$1"; git -C "$R/$1" fetch -q --depth 1 "$2" "$3" &&
     GIT_LFS_SKIP_SMUDGE=1 git -C "$R/$1" -c filter.lfs.process= -c filter.lfs.required=false checkout -q -f "$3"; }
   pin nod https://github.com/n8n-io/nod d651cfb0bdc8f219a3acb5f7be9a312d95290226
   pin cindy https://github.com/makecindy/cindy 664534a3c58524c2280757537c46b14909f316f0
   ```
2. Start the seven areas as parallel background subagents. Each prompt is: the **Shared brief** below, then that area's
   section of `areas.md`, with `$LIFE` = this checkout and `$NOD`, `$CINDY` = the clones.
3. When all are back, check any finding marked live or dangerous yourself before reporting it.
4. Write `docs/research/<today>-borrowed-features/report.md`: one table per area (item, score, one-line reason), the
   area mean (n/a excluded), the delta from the previous report, and the main gaps ranked by harm to the owner.

## Shared brief

You audit how well Life implements features borrowed from another open-source agent. Read-only: never edit, commit,
or call a model. You may run single test files (`bun test <file>`) and read log *counts* (never content) under
`~/Library/Application Support/Life/state/log/`. Skim `$LIFE/AGENTS.md` and the rule file for your area for
vocabulary.

For each item: read the reference's real code and Life's real code. Judge parity of **feature and logic**, not 1:1
code: same behaviour, the same important edge cases and invariants, adapted soundly to Life. Check it is wired into
the live path (called in production, not just defined or tested), on **every runtime it applies to** (pi, Claude
SDK, Codex app-server), and tested.

Scale:
- **10:** the same behaviour and edge cases, live everywhere it applies, tested.
- **9:** the same, one minor edge missing.
- **7:** the core works; notable edge cases, or one runtime, missing.
- **5:** the main path works; important cases wrong or unwired.
- **3:** it exists but is mostly wrong or unused.
- **0 or 1:** absent.
- **n/a:** listed under "Not taken" in `areas.md`. Say if that ruling still looks right.

Return, under 700 words:
- A table: item | reference source (file:line) | Life location (file:line) | score | one-line reason.
- The main gaps, ranked by harm to the owner.
- Bugs, each with file:line and a concrete failure scenario.
- Anything the reference does in this area that the list misses.

Mark what you could not verify.
