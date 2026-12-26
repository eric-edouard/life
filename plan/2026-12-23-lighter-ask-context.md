# Lighter, fresher Ask Life context [IMPLEMENTING]

Created: 2026-12-23
Branch: `life/lighter-ask-context` (P1), `life/owner-page-keeps-lines` (P2)
PRs: none yet

## Goal

Ask Life is told what changed about the owner, not the same page reworded, and stops
carrying tools it has no use for. The owner asked for all three fixes on 23 Dec 2026.

## What was measured (one live main session, 23 Dec)

- The owner's page went out 29 times in a day, about 15,000 characters each. Between two builds nearly every line was
  worded anew (67 of 67 lines between two asks two hours apart), so nothing could be told as a change.
- Two hours can bring one new fact and rewrite 75 parts: the writer never sees what it wrote before.
- A line said a release was blocked two days after it shipped. Nothing on the line said its evidence was two days old.
- Right after a compaction the session holds about 66,000 tokens. Tool descriptions are about 42,000 of them (estimated
  from characters). Claude Code's `Artifact` alone is 60,000 characters; `Workflow`, `ScheduleWakeup` and
  `ReportFindings` 20,000 more.
- `read_life_status` answered 31,000 characters and added about 18,000 tokens: 16,000 characters list 63 jobs, nearly
  all healthy, and 4,600 are the steps of two nights.

## Decisions

### P1. Unused tools and the status read

1. **`Artifact`, `Workflow`, `ScheduleWakeup` and `ReportFindings` leave the main session**, and it alone (what the owner
   approved; a worker keeps its own). Life's T3 patch 0006 gives Claude `disallowedTools` on threads a setting names by
   prefix, as it already does for Codex's web search (`hostedWebSearchOffThreads`). Passed on a new and on a resumed session.
   - `ScheduleWakeup` dies with the turn; `change_reminder` and a Matter's waits do that job.
   - The owner gives up claude.ai pages even by name: the brief's sentence, `LIFE_WEB_PAGES`' last sentence and the
     guard's main-session exception for `PROVIDER_PAGES` go. The guard refuses those names everywhere, for a session
     resumed with an older tool list. Life's own web pages stay.
2. **`read_life_status` names only what needs a look.** `jobs`: those running, stuck or failing; the rest as counts,
   `off` apart from healthy, never counting a job with no record as healthy. Runs without their `children`
   (`read_processing_runs` has every step). `full: true` returns today's answer. Code that calls `lifeStatus()` itself
   keeps the whole.

### P2. The owner's page keeps its lines

Only `person:me`: it is the page sent with asks. Everyone else's stays rebuilt whole.

1. **The writer is shown its last page as numbered lines (`last`)** and answers each part as `{"keep": n}` or as a new
   part. Code copies a kept part word for word. The model judges every line against the evidence; copying is code's.
2. **`last` is never evidence.** It is left out of what cites, quotes and numbers are checked against, and a kept part
   passes `situationPartsOf` like a new one, on this build's evidence. Only parts that pass it already are offered, so
   "keep" never loses a true line in silence.
3. **When `last` is shown.** Only when all hold, else the page is built from nothing:
   - it was built earlier the same local day, so a wrong line lives a day at most;
   - `readSituation` still shows it (no deletion reached it) and its prompt variant is the one in force
     (`promptNameNow`: an add-on switched off, or v6, seeds nothing);
   - no correction of the owner's is newer than it;
   - every ref in its `shown` is in this build's `shown`: a fact hidden, superseded or read again takes the wording told
     from it. `shown` also always holds `may-keep:<digest or none>`, so changed words on what Life may keep do too.

   So carried words rest only on refs the new page also lists, and a later deletion reaches it as today.
4. **`last` is not in the `inputs` digest** (like the story): it would make every build cause the next.
5. **Each line names its own subject**, not only the first of a group: kept, moved and changed lines arrive alone. And a
   state that may have moved since says the day it was last known. No day is stamped by code: a fact in no episode is
   cited as the page, so the day would be wrong for a fifth of them.
6. **The main session is told changes.** `GET /owner-situation` gives `lines`, one a part, each with a short id (a digest
   of its words), beside `text` (the first message reads it). Whole on a fresh session, after a compaction, and when the
   changes would be longer than the page; else the new lines, and the gone ones **by id alone**, never by their words:
   they may be deleted. An empty page tells nothing and keeps what was told. Same waiting and forgetting as the matters.
7. New prompt version `memory-situation.v7`. The name is also an input of the other people's pages and of `person-now`: if redoing
   them costs more than a dollar, the owner's page gets its own prompt file instead.

Not built: a length limit, a day stamped by code, dropping lines by age, sending no page, matters shown to the page's writer, keeping
what was told across a restart of Life (it costs one whole page).

## Checks

- P1: a real Claude session on a main thread, new and resumed, lists none of the four and still has the others; a worker
  thread has them; the guard refuses each provider page name on the main thread; the status tool on made-up healthy,
  off, never-run, failing, stuck and running jobs, and `full`. Live after landing: characters of a status read, tokens right after a
  compaction.
- P2 unit: a kept part comes back word for word; a number found only in `last` backs nothing; no `last` in each case of
  decision 3, one test each (`not-important`, superseded, outdated, identity correction, deletion, `mayKeep` words changed,
  add-on off, new day, older prompt); a cancelled plan; the digest whole, changed, gone, unchanged, empty; a deletion between
  two asks sends none of its words.
- P2 on a private copy of the live data, through the real code and model: one real day as a chain of half-hourly builds,
  then its last page against one built from nothing on the same evidence, both ways (a live thing missing, a line
  contradicted). Report counts and cost only, never the words: how many builds got a `last`, and why the others did
  not; parts kept per build; characters an ask would have been told against today's.
- Stop and report, without tuning the prompt to a case, if the chain's page holds a contradicted line or misses a live thing the fresh
  one has, if under half the parts are kept, or if under half the builds get a `last`.

## Failure and recovery

- A reply with an unknown `keep` number loses that part alone; a reply with no valid part throws, as now: the last page stays.
- Reverting P2 returns to v6; pages rebuild on the next pass. No stored shape changes.

## Milestones

- [x] Plan reviewed · R1 (reshape on six points, all adopted; the PR reviews cover them)
- [x] Unused tools gone, short status read · P1
- [x] Dropped (#5296 closed): owner's page keeps its lines, told as changes · P2
- [x] Measured live · L1 (26 Dec after #5690: across 52 main-session asks and 12 Mac app swaps, owner_situation 4 whole / 14 delta / 34 absent, running_matters 4 whole / 2 delta / 46 absent, latest_messages 4 whole / 9 delta / 39 absent; all 4 whole sends matched real compactions, 0 swap-induced resends, 0 main.told log errors; main-told.json holds ids and fingerprints only)
