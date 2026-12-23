# Lighter, fresher Ask Life context [REVIEWING]

Created: 2026-12-23
Branch: `life/lighter-ask-context` (P1), `life/owner-page-keeps-lines` (P2)
PRs: none yet

## Goal

Ask Life is told what changed about the owner, not the same page reworded, can see how old each line is, and stops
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

1. **Life's T3 patch 0006 (`personalConfig: false`) also sets `disallowedTools`** on Claude: `Artifact`, `Workflow`,
   `ScheduleWakeup`, `ReportFindings`. One list, merged with any the thread already has. All of Life's Claude agents get
   it. A bare name takes the tool out of the request; prove it on the real CLI.
   - `ScheduleWakeup` dies with the turn, as the brief says; `change_reminder` and a Matter's waits do that job.
   - `Artifact`: the owner gives up claude.ai pages even by name. The brief's sentence, `LIFE_WEB_PAGES`' last sentence
     and the send guard's main-session exception for `PROVIDER_PAGES` go; the guard refuses those names everywhere, so
     a session resumed with an older tool list is still held. Life's own web pages stay.
2. **`read_life_status` names only what needs a look.** `jobs`: those running, stuck, off with a failure, or failing;
   the rest as one count. Runs without their `children` (`read_processing_runs` has every step). `full: true` returns
   today's answer. `bun life status` and code that calls `lifeStatus()` itself keep the whole; a script reading the tool
   for a healthy job passes `full`.

### P2. The owner's page keeps its lines

Only `person:me`: it is the page sent with asks. Everyone else's stays rebuilt whole.

1. **The writer is shown its last page as numbered lines (`last`)** and answers each part either as `{"keep": n}` or as
   a new part. Code copies a kept part word for word. The model still judges every line against the evidence; copying
   is code's.
2. **`last` is never evidence.** It is left out of what cites, quotes and numbers are checked against, and a kept part
   passes the same `situationPartsOf` check as a new one, on today's evidence. A part whose cite is no longer shown is
   not offered.
3. **It starts from nothing once a day:** the first build of each local day is shown no `last`. A wrong line lives a day
   at most, as nothing else would remove a line the model keeps keeping.
4. **Deletions.** `last` comes through `readSituation`, which hides a page a deletion reached. `shown` of a build that
   was given `last` also holds that page's `shown`, so words carried over are reached by a later deletion of what they
   came from. The daily fresh start keeps `shown` from growing. A deletion during a build still refuses the write.
   When the owner's words on what Life may keep (`mayKeep`) changed since the last build, no `last` is shown.
5. **`last` is not in the `inputs` digest** (like the story): it would make every build cause the next.
6. **Each line says how old its evidence is.** The gateway puts the newest day among a part's cited episodes in front of
   it, for the main session only: `[2026-12-21] …`. A part resting on the directory page alone has none. The digest's
   header says what the day means. Code knows the day; the model judges what it is worth. No rule drops an old line.
7. **The main session is told changes.** `GET /owner-situation` gives lines, one a part. Whole on a fresh session, after
   a compaction, and when the changes would be longer than the page; else the new lines, and those gone by their first
   words. Same waiting and forgetting rules as the matters.
8. New prompt version `memory-situation.v7`. The other pages' text is unchanged, but they rebuild once: one name serves
   all. If that costs more than a dollar, give the owner's page its own prompt file instead.

Not built: a length limit, dropping lines by age, sending no page at all, matters shown to the page's writer, keeping what
was told across a restart of Life (it costs one whole page).

## Checks

- P1: a real Claude session under `personalConfig: false` lists none of the four tools and still has the others; the
  guard refuses each provider page name on the main thread; the status tool on made-up healthy, failing, stuck and
  running jobs, and `full`. Live after landing: characters of a status read, tokens right after a compaction.
- P2 unit: a kept part comes back word for word; one whose number or cite no longer stands is dropped; a number found
  only in `last` backs nothing; no `last` on the day's first build, after a deletion that reached the page, or when
  `mayKeep` changed; deleting a unit shown only to the earlier build hides the later page; the day in front is the newest cited
  one; the digest whole, changed, gone, unchanged.
- P2 on a private copy of the live data, through the real code and model: build, then build again after a half hour's
  and after half a day's new evidence. At least 70% of parts kept over the half hour. For each kept part, look for later
  evidence against it: none may be contradicted. Compare with a page built from nothing on the same evidence: no live
  thing missing that the fresh one has. Report counts and cost only, never the words.
- If the model keeps contradicted lines, or keeps under half: stop and report, don't tune the prompt to one case.

## Failure and recovery

- A reply with an unknown `keep` number loses that part alone; a reply with no valid part throws, as now: the last page stays.
- Reverting P2 returns to v6; pages rebuild on the next pass. No stored shape changes.

## Milestones

- [ ] Plan reviewed · R1
- [ ] Unused tools gone, short status read · P1
- [ ] Owner's page keeps its lines, dated, told as changes · P2
- [ ] Measured live · L1
