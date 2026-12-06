# Prompts audit, 6 Dec 2026

The consensus of six reviews by two models, plus two cross fact checks, over every prompt and the code that feeds it
(main at `0814b9d50`). It holds only the findings that survived the fact checks. The owner's answers are in the last
section and win over the rest.

## The rule

The owner's rule: data goes from raw sources to the highest-order reading, in a cascading chronological way, and no
step goes backwards. As rules code can check:

| # | Rule | Check |
|---|---|---|
| R1 | Evidence is raw. A fact, step, ending, appointment or mention cites at least one raw ref. An episode, fact, page, situation or matter is never the only support. | Each writer refuses a record whose evidence is all derived (today `attention-state.ts` accepts an episode id alone). |
| R2 | Evidence supports the claim. A quote is found in its raw ref, and the record's digits and dates are in the cited text. Precision never grows: a week stays a week, and a condition stays a condition. | One support check beside `quote-check.ts`, also run in `situation-parts.ts`. |
| R3 | Context is labelled and dated before the raw. It only disambiguates. It never closes anything and never supplies a quoted detail. | Derived layers go only under `context`. A record whose only matching text is in context is refused. |
| R4 | Nothing goes backwards. Each stage reads raw and lower ranks only. | A stage-rank table and an import test like `scripts/imports.test.ts`. |
| R5 | Machine-made text is tagged by origin: attachment text, photo caption, agent report, Life's draft. Only a person's own lines can be quoted as their words. | Units keep each line's origin, and the quote check returns the origin it matched. |
| R6 | His word is raw: a correction, a `tell_life` line or a card answer. | Already true. Keep it covered. |

## Target cascade

1. Raw: messages, mail, transcripts, notes, payments, the to-do list, `truth/`, his words to Life.
2. Readings that stand in for raw: file and photo descriptions and voice naming. Each is tagged by origin.
3. Units, made by code.
4. Daytime records: filter, observer, arrival appointment, matter icon. The observer is shown open matters chosen by
   person, source and meaning. It never sees a project situation.
5. Night, first: held arrivals and the matter sweep. Each sweep look carries the raw lines since the matter's last
   version.
6. Episodes, then extract, appointments and mentions, each over numbered raw lines.
7. First summaries: pages, conversation summary, communication style, history month, persona, closeness.
8. Situations (matter, project, person), each shown every step's own words.
9. Top: history story, day record.
10. Edge: gate, briefs, Ask Life. Agents check the cited message before stating a date, an amount or what someone said.

## The five PRs

**PR 1. Night order and bookkeeping (code only).**
- The sweep and held arrivals run before the matter, project and day summaries and before the mail.
- A failed appointment read is not stamped seen.
- An exchange a reply left out is asked again, up to three times.
- Life uses its own temp folder when the inherited one is gone (on 1 Dec the night was lost to `ENOENT mkdtemp`).
  A failed try waits an hour for each try used before the next one.
- Caps are enforced in code: the history story, situations, page lines and file text.
- Cases: night-order, appointment-failed-not-stamped, exchange-omitted-retried.

**PR 2. Evidence guards (code only, R1 to R5).**
- The stage-rank table and its test.
- The observer gets the `truth/` project entry instead of the project situation.
- An episode or fact id is never the only proof for a step or an ending.
- Sweep looks carry raw lines. Matter situations are shown each step's own words.
- Line origins, and the support check for digits and dates.
- A lone owed fact reaches the observer as a pointer to its message.
- A deleted source drops only its own step and evidence from a matter version. It never hides or rolls back the
  whole matter.
- Cases: `apt_2100fb185ed0`, `apt_dc2b894196be`, `matter_2e41198b315a`, `obs_abec7903b6f7`, `matter_5460ea173e00`,
  project-loop, and the deleted-source case.

**PR 3. One batch of prompt bumps.**
- The prompts: observer (from Fix 3A's v9), both appointment prompts, episodes, extract, conversation summary, voice
  naming, communication style, persona, mentions, history month and story, project situation, file and photo
  description, the gate, eval judge.
- Each prompt's cases are re-checked and reported in the PR.
- The night's appointments only confirm or move events the day read found. They never create one from a fact.
- Photo captions may keep a name printed on a document, and never name a person shown.

**PR 4. Deletions.** The conflict, connection and matter-endings reads go: their prompts, call sites, add-on setting
and tests. Their stored replies stay.

**PR 5. Data and bigger shape (each proved on a copy first).**
- Agent reports stop becoming facts. The agent source keeps only his request lines, tagged by origin.
- The voice chapters never extracted (1,424) are re-weighed on their words, after PR 3's extract fix.
- The observer's matters are chosen by meaning, person and source, not the newest 200.
- Personas keep raw messages as evidence. Monthly histories serve only as context to find them.

Re-measure the matter book on 13 Dec: open count, labels, age.

## The owner's answers (6 Dec 2026)

1. Delete conflict and connection: yes. Their stored results stay.
2. Retire the 38 current facts made from his agents' reports: yes, done through `deleteFromMemory`. The 17 records
   that six live matters cite stay as history, at his word. Agent reports are blocked from becoming facts in PR 5.
3. One batch of prompt bumps, each re-checked on its cases: yes.
4. The night never creates calendar events from facts, and only confirms or moves those the day read found: yes.
5. Voice chapters: the sample of 50 cost $0.02. Two crossed the bar and made one fact, which was misattributed. The
   whole backlog (about $0.60) runs after PR 3's extract fix, once the same 50 re-run clean on a copy.
6. Photo captions: printed names on documents are fine, never a person shown: yes.
7. Personas: raw stays the evidence. Monthly histories are context only.
