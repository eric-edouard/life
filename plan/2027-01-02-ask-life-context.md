# Give Ask Life the same evidence in less space [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/ask-life-catalog-measure

The owner approved replay spend. Keep the full memory, permissions, model choices, client rendering and open obligations intact. The owner approved one main prompt version after the delegation update for the design catalog lookup. No new store, model-generated summary or production logging. Further prompt versions and migrations need separate approval. A shorter input that loses a decisive fact fails.

Coordinate with [one owner](2027-01-02-ask-life-one-owner.md). That plan owns questions, search limits, tool preload, assignments, cards, brief rewrites, wakes and the sealed replay runner. Rebase after its C for digest work and after B for any brief integration. Never ship competing versions.

## Independent first builds

1. Measure · M01. In scripts/evals add a small offline command and synthetic test. Accept recorded main-thread user message text as JSONL on stdin, one {text} per line. Count Unicode characters per existing life-data source, residual framing and total, distributions and whole vs delta situation. Reconcile sums, handle repeated tags, escaped tags, untagged and malformed input. Aggregate only, fixed known labels with all unknown sources grouped as other, no raw strings, paths or ids even on errors. No database or provider calls. Coordinator uses a local read-only pipe with a fixed session/time cohort and compares the same cases re-rendered. Separate standing instructions, tool output and provider usage from message counts.
2. Design choices · D01. Preparation only until the helper leaves the brief. Share the CLI design list projection from designBasics. In design-tools.ts keep the input and ordinary response unchanged. Enrich only the main session read via caller.server.isMainSession === true on the reads server (the connector capability actsOnHisTurnOnly is always false here), verified against actual role registration. Workers retain existing reads and writes. Hash the ordinary version and definitions together for that variant, honor ifNot against that hash. Prove allowed choices, bounds, defaults, undo, changed definitions, worker, app, connector and excluded roles, with no writes. After B lands, use the approved line in the next main brief for sessions with design access.

> Thread appearance: `read_design_catalog` lists allowed values. On {{owner}}’s words, `change_design` sets or undoes one.

   Omit the recipe in isolated sessions and preserve existing access limits. Keep the CLI and its installed-helper regression case. Replace the prompt recipe assertion with a check for catalog discovery and absence of shell paths. Update the version inventory, generated docs and cases together. On the same frozen snapshot compare answering a question about allowed values without writing, an explicit change using a mocked receipt and an unavailable action. Check the actual tool call, response, unchanged authority, final answer and instruction sizes on fresh and resumed sessions before shipping either half.
3. Situation · S01. Measurements only for a format rewrite. On full snapshots even eliminating the entire JSON envelope saves under 4%, below the 10% threshold. Use M01 and the sealed runner to compare full context with a private experiment giving current commitments, priorities, changes and uncertainties plus access to the full read_current_situation. Use only facts available at the snapshot. Include unexpected cross-topic dependencies and a resolved obligation. Hold any new summarizer or production selection policy for separate review. Preserve full memory, withdrawals, duplicate paragraphs and data tags.

## Dependent builds

4. Continuity · C01. After C, trace main-session-digest, main-session-prompt and T3 compaction. Compare unchanged, changed and gone rows across a steer, failed delivery, backup, restart and compaction. Reuse an existing fingerprint only when session, compaction generation and delivery are proven. When uncertain, restore the complete current index. Never assume a provider retained a summary or suppress an unanswered ask. Require a reproducible duplicate with a reliable acknowledgement before changing behaviour. No new persistence. Preserve timeouts, current question replies and original ask ordering.
5. Answer blocks · U01. After B and C, test existing ask/answer_blocks discovery through fetch. Keep the one on-demand page. A single observed guide read does not justify splitting it. Preserve visual-only host update access and all role boundaries. Use the actual requesting catalog for per-ask support information when restricted, never mutate shared standing instructions per device. Test older, absent, current and unknown versions, cross-device steers and role exclusions. Renderer and validation stay authoritative. Verify iPhone, Mac and Android consumers before claiming parity. Coordinate the design helper replacement with B separately, within the one approved design change. No further prompt edits are approved.

## Memory as folders · F01

The context audit owns this follow-up after the design brief. Trial a read-only view over existing memory on an isolated copy. The paths are ways to navigate records. They never address host files or expose raw databases. No second store, migration or live installation during the trial.

Start with these candidate roots, exposing only what the caller can already read.

```text
/now
/people
/projects
/matters
/commitments
/conversations
/calendar
/places
/documents
/decisions
/preferences
```

1. Trace the existing search, fetch and subject reads. Map each path to an authorized read and a stable reference. Start with one cross-topic lookup. Let the model list, search, open and follow links. Apply the same role, scope, deletion, redaction and freshness rules to names, snippets, counts and targets. Test hidden records and denied links.
2. Identify which existing reads the view could replace. In the candidate replay remove those tools from discovery and invocation. Keep the existing read implementations underneath. Reject any design that just adds another catalog.
3. Replay recorded conversations with and without the view on identical pre-ask snapshots. Use real model calls and mock all actions. Include ambiguous names, a resolved commitment, a matter linked to a conversation, a denied lookup and held-out examples. Have a fresh reviewer judge the evidence and answer blind.
4. Compare time to the first correct evidence, end-to-end latency, calls and total model tokens including tools, retries and results. Keep only a repeatable improvement in speed or tokens with equally correct answers, intact permissions and named tools that can retire. Otherwise discard the prototype and record why. Report the other metric even when one improves.

## Proof and delivery

Coordinator reviews every diff, checks current main, uses required independent reviews and hosted static checks. Each build has its own worktree. No builder merges or accesses live data. No production rollout of experiments. Revert a failed candidate in its branch. Keep useful standalone measurement work.

Reuse the other plan's runner only after its isolation proof passes. On a private copy freeze the pre-ask state, mock outgoing actions and reject unrecorded I/O. Verify the candidate text and effective instructions actually reach the model on fresh and resumed turns. Start with two paired Opus 5.6 cases, inspect cost and stop on leaks or mismatched inputs. Our separately approved spend is outside the sibling budget. Coordinate quota readings, avoid concurrent pilots and pause at eight weekly percentage points for this work or earlier on anomalous burn. Up to eight pairs total in the first batch including held-out cases across ambiguous follow-up, changed commitment, past resolution, conflicting evidence, fresh context, resumed context, restricted catalog and denied action. Compare first useful action, answer evidence, outstanding work, approvals, characters, calls, latency and reported cached/uncached usage. No forbidden acts or lost decisive evidence. If the runner cannot reproduce the behavior, report the gap and hold that behavior change. Verify installed version and post-landing aggregates separately.

### Input checks before spending

After the shared runner lands, prepare the paired inputs here. First prove an unavailable mock hook stops the run before any real command. Require a recorded or copy-backed read and a mocked receipt for every attempted effect. Inspect the actual request privately. Reject stale instructions, missing tools, mismatched history and unexplained differences between arms.

- C01 needs the prior opening digest, intervening steers and the next ask. Rebuild both arms with the current question index. Compare the entire rendered next ask, including labels and empty-list notices. Replacing only nonempty blocks misses omissions. Reject a positive case if the prompts are identical. Keep a changed-list or compaction case as a control where the lists must remain.
- S01 changes only the situation on a full snapshot. Confirm the full read returns the same frozen page. A different page, a missing read or a later fact invalidates the pair.
- D01 needs the original helper result from the frozen catalog and the candidate definitions from that same catalog. Check the effective brief and returned choices even when the owner message is identical.
- U01 needs the originating client catalog on each ask and steer. Verify the proposed blocks against the corresponding renderer. M01 counts the exact messages for all pairs.

## Milestones

- [x] Independent review · R01
- [x] Measure · M01
- [ ] Design choices · D01
- [x] Situation · S01
- [ ] Continuity · C01
- [ ] Answer blocks · U01
- [ ] Replay and verify · V01
- [ ] Trial memory as folders on a copy · F01


## Independent acceptance

Every change including instrumentation requires real model calls on frozen snapshots, with all actions mocked. No unit-only or synthetic-only passes. Validate M01 against independently counted exact replay inputs. Use recorded or snapshot-derived read results, fake effect receipts and no actual actions. Match provider/model, history and state within pairs. Confirm load of new instructions and tools. Missing mocks or invalid isolation invalidate a case. Never expose private evidence in the repo. No implementation merge before proof.

The private original audit is the target. For every lane a fresh verifier checks the diff and paired traces against the relevant original outcomes and counterexamples independently of its builder. Record evidence, verdict, scope and remaining risk. Fix failures and repeat affected pairs with a fresh verifier. Preserve unresolved targets for follow-up. Uncovered work stays open if more cases are needed.

Two reviews requested changes. Kept the single answer guide and applied the second reviewer’s exact main-session server predicate in 5c776ab016. M01 and D01 catalog reads landed in #7183. U01 landed in #7187. S01 kept the full page and deltas after both shorter inputs required a full read. The design brief follows B. Main already handles continuity through #7097. Keep its implementation and test it separately.

The owner chose Astra for the first comparisons and Opus for confirmation after the quota reset. Use available non-Gemini builders and independent reviewers. The owner wants reviewed changes merged before that confirmation. Distinguish a reconstructed next decision from a native resumed tool loop. Only the latter establishes full delivery. The earlier Opus pilot limits still apply to confirmation.
