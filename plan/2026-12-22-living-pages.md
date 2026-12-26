# Pages that say what is true now [DONE]

Created: 2026-12-22
Updated: 2026-12-22
Branch: life/living-pages
PRs: to come

## Goal

Asked anything, Life already knows what is true around the owner: where they are, what is coming, who is involved. The
pages that say so follow the day instead of waiting for the next night. The owner chose this on 22 Dec 2026: living
pages replace the nightly situation, split by subject, with no length limit ("go, no char limit plan + opus 5.6 review
+ full send"; earlier the same day: "many of these things could actually be on the go").

The first version of this plan had a model edit each page in place as messages settled. Its review found six blockers,
most of them from editing itself, and suggested rebuilding pages whole. That was tested and is now the plan.

## What was measured

25 questions about one real week, answers frozen beforehand, one answerer, answers shuffled and graded blind by the
plan's author. DeepSeek V4.1 Flash writes every page below. The last three rows got only the owner's page and the running
matters, what a session would have; the first two got everything there was.

| Memory | 19 Dec 12:00 (8) | 21 Dec 23:59 (10) | 22 Dec 11:30 (7) | All | Wrong outright |
|---|---|---|---|---|---|
| Today's: every situation, running matter and three days of episodes | 7.5 | 4.5 | 7 | 19 | 3 |
| One page edited in place, message by message (graded twice) | 6.5, 7.5 | 9.5, 9.5 | 6.5, 6.5 | 22.5, 23.5 | 0 |
| Rebuilt whole from the last night's episodes and the raw words since (two runs) | 8, 7 | 7.5, 7 | 6, 5.5 | 21.5, 19.5 | 1, 2 |
| Rebuilt whole from 30 days of episodes and 10 days of facts, up to that minute (two runs) | 7.5, 8 | 8.5, 8 | 7, 6 | 23, 22 | 1, 1 |

- The built version, asked the same way: the first wording of the prompt scored 20.5, under the bar of 22, so the owner's
  page got its own section in the prompt; that scored 22.5 and 22 (one wrong each, from the old title of a running
  matter). The real step then ran on a private copy: 36 pages, no failed call, 6 minutes, the owner's page 72 bullets
  and 20,700 characters. Its cost, about $0.02 a rebuild, is measured live.
- Rebuilding from episodes and facts scores within noise of editing in place. Its page is 8,000 to 14,000 characters
  where the edited one reached 196,000, and one build costs $0.004 to $0.018.
- Raw words are the wrong input: two days of them are about a million characters, and the page drops details.
- The one answer it got wrong in both runs (a debt) was right in the stored facts: the page was silent and a running
  matter's old title spoke. The block given to a session says which wins.
- So the page was never the bottleneck: episodes and facts are made once a day. Today has none until the night, a choice
  of 11 Nov 2026 made for quota (three midday runs were about 11% of the tokens). The owner's words of 22 Dec replace it.
- Limits: one week, one grader. The facts used were read by the night over whole days; read in pieces through the day they
  may be a little different. The live check covers that.

## Decisions

1. **The day pass.** On each half-hourly tick when no night is due, `runNightly` runs the existing steps `units`,
   `episodes`, `extract`, `index`, `project-situations` and `situations` over the night's own seven days, no file described (`files: false`). No new step, store, record,
   seen file or job: every step already does nothing when its inputs did not move. The night keeps its hour (05:00, so
   a night out is read whole), its report and its commit.
   - It runs before the backfill's turn, only when the last night succeeded, only online and within the reserve
     (`spareQuota`), and never fails the tick: a failure is logged and the next tick resumes.
   - It holds the night's lock throughout and memory's lock only between model calls (`unlockedFor` around each `ask`,
     its batches one at a time), so arrivals, corrections and deletions never wait for a model.
   - The night's report keeps counting from the last good night, so facts read by day are still reported.
2. **A situation reads everything that happened.** `KEEP_AT` goes from its episodes: any importance counts. Each episode
   carries the facts read from it over its last 10 days, nested in it, so a part still cites episodes only and
   every reader, check and deletion rule keeps working. Superseded and deleted facts are left out by the reader that
   already does so. The input is ordered oldest first, so successive builds share a cached prefix.
3. **Rebuilt whole, never edited.** This stays the rule. It is what makes a deletion safe, keeps the owner's word, their
   `mayKeep` and the directory page as inputs, and lets a wrong line disappear by itself.
4. **No length limit.** `withinWords` and the word counts leave both prompts and the code. The prompts ask for detail in
   proportion to how near and live a thing is, and one group of facts per part. New prompt versions, so every page is
   rebuilt on the first pass after landing; until then readers show none, for up to an hour (one call at a time). The owner's page has its own section in the prompt: complete, one bullet a thing.
5. **Project pages keep their writer.** Matters are already live; running the step through the day is the whole change.
6. **The main session is told.** The owner's page goes with an ask as data, whole when the session is fresh, after a
   compaction, and when the page changed since it was last told; otherwise nothing. The gateway reads it and serves it
   beside the running matters (the agent service never reads memory itself), under the digest's own waiting and
   forgetting rules. The block says when the page was built, that it holds other people's claims, that where it
   disagrees with a running matter the later-dated statement wins, and that other people's and projects' pages are one
   read away.
7. **Model.** Memory's own provider and tiers, as now. Nothing new leaves the Mac to a new party; the page newly goes to
   the main session's provider with each ask, so `SECURITY.md` says so in the same PR.

Not built: editing in place, a nightly check (a rebuild has nothing to contradict), a page of the owner's exact place
by the minute (the episodes carry places), names guessed by voice naming,
a setting.

Changed on the live check of 23 Dec 2026: facts of units in no episode were left out (16% of them, 20% live). A page still
said a request was pending five days after a mail told it was granted, with two more since, none of them in an episode. They now come under
the page's text, 30 days of them, cited as the page.

## Deletions

Today a person's page is matched to a deletion through the people of the deleted unit, which misses the owner's own page
when they only received the message. Fixed here: a situation's `shown` also holds the unit ids behind its episodes and
facts, and `readShownSituations` reads `situations/` like `project-situations/`; the guess through `unit.people` stays beside it, and the owner's own page is always reached. A deletion during a build refuses the write. A hidden page is rebuilt by
the next pass, not the next night.

Also from the second review: an episode told from deleted words (`episode:<id>`) loses its own words and stands on the facts still held of it (the PR review: hiding it whole lost them for good, since its day may never be read again);
the directory page is given without lines resting on deleted, hidden or outdated facts; superseded facts are left out and
corrected ones carry the owner's word; units and facts in `shown` are never citable.

## Stored data

No shape changes. `shown` gains unit ids, which its field already allows. Every stored situation is replaced by the
prompt change, so none is read under the old rule.

## Readers that assumed today was empty

To check and fix in the same PR: `read_day` (today shows units raw; no line twice), the Past calendar (it follows
episodes each tick: an event of today may now appear and move; none may be left behind when an episode goes), agent
packets, the person read (`now` is 6,000 characters: the situation gets its own part there so a long page never pushes
out open matters), and the docs that state the old rule.

`search` opened with the owner's whole situation when it named no one: now only its lines on the episodes it shows.

## Checks

- Unit: the pass runs the six steps over seven days and nothing else; skips when a night is due, failed, offline, or over
  the reserve; a failed step leaves the tick ok; memory's lock is free during a model call and held during each write; a
  deletion of a received message hides the owner's page, and one during a build does too; an importance-1 episode changes
  a page; a superseded fact is not shown; an unchanged half hour makes no call.
- Main session: whole on fresh, after compaction and on change, silent otherwise, never holding an ask.
- Replay on a copy through the real code, the same questions: at least 22 of 25.
- Live: a real conversation reaches the page within one tick; an ask about it is right without a lookup; passes per day,
  their length and dollars read from the log after a day and reported.

## Milestones

- [x] Replay scored · R1
- [x] Plan reviewed · R2 (blocked on six points, all adopted below; the PR review covers them)
- [x] Situations read all episodes and their facts, no limit; deletions by `shown` · L1
- [x] Day pass · L2
- [x] Main session told · L3
- [x] Reviewed, landed, verified live · L4 (25 Dec night run completed in 1 pass, $1.14; verified independently at `1fa5c943ee` on 26 Dec)
