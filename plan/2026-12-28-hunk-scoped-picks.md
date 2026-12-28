# Hunk-scoped picks for bundled main commits [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: feat/hunk-scoped-picks

## Objective

Extend promotion's frozen-batch cherry-pick mechanism (`#5809` path-scoped picks) to support **hunk-scoped picks** when a post-pin `main` commit fixes a pre-pin bug inside the same file where it also adds a post-pin feature (e.g., `4c459bbc7` fixing `SetupLineTests.swift:55` alongside adding `SettingsMap.nightlyReport` 5 lines earlier).

## Observable success

1. A repair cause can declare `"hunks": {"<repo-relative path>": [2]}` (1-indexed positive safe integers against pinned `--unified=0` diff) alone or alongside disjoint whole-file `"paths"`.
2. `pickedCandidateOf` / `pickOnto` builds a synthetic tree by directly splicing the exact selected parent/fix blob line ranges (plus any declared `paths`) from the reviewed `main` commit, merges cleanly onto `pinned`, and records canonical `Picked-hunks: <path>#<h1+h2+...>` alongside `Picked-from-main: <sha>` (and optional `Picked-paths`).
3. Both `scripts/doors/publication.py` (`is_verified_pick`) and `scripts/gates/outgoing.ts` (`isVerifiedPick`) independently reconstruct the exact same synthetic tree using the same pinned diff flags, byte-exact line splicing, and UTF-8 byte path ordering, and verify `merge-tree` output matches `commit^{tree}` bit-for-bit (preserving the D4b tamper-proof invariant).
4. Tests prove: same-file bundled commit (two edits 5 lines apart, one post-batch) fails whole-file pick, succeeds with hunk-scoped pick, promotes, and folds cleanly; skipped insertions/deletions, repeated lines, nonconsecutive selections, CRLF, missing final newline, Unicode paths, and conflicting local Git diff config all produce exact expected bytes; tamper/invalid inputs fail verification in both Python and TypeScript (including fold rejection where ordinary merge cannot mask broken verification).

## Affected files

- `scripts/doors/promotion-state.ts` — add optional `hunks?: Record<string, number[]>` on `RepairCause`.
- `scripts/doors/promotion-repair.ts` — validate `hunks` in `REPORTED_CAUSES` (non-empty map, valid pick paths without `#`, non-empty unique positive safe ints, disjoint from `paths` on the same cause), document in `coordinatorBriefOf` and `pick-conflict.md`.
- `scripts/doors/promotion-candidate.ts` — canonicalize `Picked-hunks` (UTF-8 byte order for paths, ascending unique ints for hunks), merge `paths`/`hunks` across causes for the same SHA (whole-commit > whole-file `paths` > unioned `hunks`), guard `parent === onto` fast path so scoped `hunks` never bypasses scoping, extend `scopedTreeOf` with direct blob range splicing, emit `Picked-hunks` trailer.
- `scripts/doors/publication.py` & `scripts/gates/outgoing.ts` — parse/validate `Picked-hunks` trailer (UTF-8 byte path order, disjoint from `Picked-paths`, reject malformed/continued/duplicate trailers), reconstruct exact synthetic tree via the same pinned diff + blob line splicing, verify `merge-tree` matches `commit^{tree}`.
- `docs/releasing.md` — document `Picked-hunks` alongside `Picked-paths`.
- Tests: `scripts/doors/promotion-picked.test.ts`, `scripts/doors/publication_test.py`, `scripts/gates/outgoing-fold.test.ts`, `scripts/doors/promotion-repair.test.ts`.

## Design & input classes

### Deterministic hunk extraction & direct byte-exact blob splicing (resolves R1 blockers #1, #2, #3; R2 #1, #2)
- Deterministic binary detection: inspect raw `parentBytes` and `fixBytes` (`git cat-file blob`) directly and reject if either contains a NUL byte (`0x00`), independent of `core.bigFileThreshold` or `.gitattributes`.
- Pinned diff command (identical in TS and Python, immune to local `.gitconfig` and `.gitattributes` overrides):
  `git -c diff.algorithm=myers -c diff.interHunkContext=0 -c diff.indentHeuristic=true -c diff.noprefix=false -c core.quotePath=false --literal-pathspecs diff --text --diff-algorithm=myers --inter-hunk-context=0 --indent-heuristic --unified=0 --no-ext-diff --no-textconv --no-renames --no-color --src-prefix=a/ --dst-prefix=b/ --output=<diffFile> <parent> <fix> -- <path>`
  (Passing `--text` ensures `core.bigFileThreshold` or `*.ext -diff` attributes never suppress textual hunks for verified non-NUL blobs.)
- Why direct blob splicing instead of `git apply --unidiff-zero`:
  Skipping an earlier insertion/deletion shifts `+start` coordinates in later hunks, which can let `git apply --unidiff-zero` land a zero-context edit on the wrong repeated line. Instead, we read raw bytes of `parent:<path>` and `fix:<path>` (`git cat-file blob`, no UTF-8 round-trip), split into byte-exact `\n`-terminated lines (matching Git's own line definition: preserving `\r\n`, `\n`, bare `\r`, and missing final newline identically in both TS and Python), and splice exact 0-based line ranges directly from `@@ -oldStart[,oldCount] +newStart[,newCount] @@`:
  - `oldCount == 0`: `[oldStart, oldStart)`; `oldCount > 0`: `[oldStart - 1, oldStart - 1 + oldCount)`.
  - `newCount == 0`: `[newStart, newStart)`; `newCount > 0`: `[newStart - 1, newStart - 1 + newCount)`.
  - Validate bounds (`0 <= oldFrom <= oldTo <= parentLines.length`, `0 <= newFrom <= newTo <= fixLines.length`, `oldFrom >= cursor`).
  - Concatenate `parentLines[cursor..oldFrom]` + `fixLines[newFrom..newTo]` for each selected hunk in ascending order, then `parentLines[cursor..]`.
  - Write the exact resulting bytes to a temp file, hash with `git hash-object -w <blobFile>`, and stage with `git update-index --add --cacheinfo <mode>,<oid>,<path>` into the temp `GIT_INDEX_FILE`. Clean up all temp files in `finally`.
- File eligibility: verify both `inParent` and `inFix` are regular file blobs (`100644` or `100755`) with identical mode, neither blob contains `0x00`, and the pinned `--text` diff contains at least one `@@` hunk.
- Raw trailer preservation in Python (`publication.py`): read trailer output without `.strip()` (which in Python strips ASCII `\x1f` Unit Separator); strip only the trailing `\n` from `git log` output before validating `Picked-paths` and `Picked-hunks` (and test both verifiers against trailing `\x1f` / control characters).
- Path sorting: canonical UTF-8 byte order (`Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))` in TS; `key=lambda s: s.encode("utf-8")` in Python) for identical ordering across both languages on all Unicode paths.

### Trailer format & guard input classes (resolves R1 #3, #4, #5)
- Trailer: `Picked-hunks: <path>#<h1+h2+...>, ...` (paths strictly sorted in UTF-8 byte order, hunk indices strictly increasing positive safe integers `< 2^53` with no leading zeros).
- Input classes checked and allowed/rejected:
  - **Allowed:** existing regular text file (`100644` or `100755`, same mode in `parent` and `fix`), valid non-empty unified diff with in-range 1-indexed hunk numbers; disjoint combination with `Picked-paths`; multi-SHA causes; multiple causes unioning hunks of the same file; whole-commit (`paths` & `hunks` omitted) taking precedence over scoped causes for the same SHA; whole-file `paths` subsuming `hunks` for the same path when merging causes; scoped `hunks` when `parent === onto` (never bypassed by fast path); CRLF, missing final newline, and non-ASCII Unicode paths.
  - **Rejected (as `PickConflictError` / verification `false`, never misclassified as `infra`):** empty `hunks: {}` map; empty/missing path or hunk list; `#` in path or invalid pick path (`..`, leading/trailing `/`, `,`, whitespace/control chars); duplicate/unsorted paths or hunk numbers; non-positive, non-integer, unsafe integer (`>= 2^53`), leading-zero (`01`), or out-of-range hunk index; duplicate/continued `Picked-hunks` trailer (`\x1f`, `\n`, `\r`); path present in both `Picked-paths` and `Picked-hunks`; added, deleted, missing, binary, symlink (`120000`), or mode-changed file; edited content outside selected hunks; fold commits whose tree differs from ordinary merge AND fails pick verification (proving `outgoing.ts` fallback does not mask broken verification).

## Milestones

- [x] Plan review · Independent `plan-review` passes on this plan
- [x] Core implementation · Implement `hunks` / `Picked-hunks` in `promotion-{state,repair,candidate}.ts`, `publication.py`, `outgoing.ts`, and `docs/releasing.md`
- [x] Verification tests · Add end-to-end rehearsal, byte-exact edge cases, config-independence, and tamper/fold-rejection tests across TS and Python
- [ ] Strict PR review · Pass independent `review-strict` and fast static checks, then merge via `tools/merge-pr.sh`
