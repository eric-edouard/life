# Voice naming: a sure name enters memory [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: life/voice-naming-sure
Issue: #1962 (this replaces its scope), #1963 stays open
PRs: to come

## Goal

A voice nobody named, that the model can place without doubt from the talk and the day, is that person in Life's memory,
marked as named by Life. The owner stays above it, and it never teaches the voice matching. The owner said yes on
22 Dec 2026 to the four parts below, with part C landing only if its gate passes, then "plan + plan review + full send".

## What was measured (22 Dec 2026)

- Sound: on 1,161 turns the owner answered since 14 Nov, 0 were given a wrong other person, 11 were given to the owner
  wrongly, 281 were left unnamed. Sound is not the weak part.
- Unnamed speech grew from 6 to 12% of a week to about 18%.
- Stored guesses against later answers: `sure` person 132 of 132, but mostly one frequent caller, so it proves little
  about anyone else. `likely` person 208 right, 14 wrong.
- `sure` is rare: 315 of 5,253 guesses of a person. Code allows it only with two signals it can count
  (`namingConfidenceOf`), whatever the model read in the words.
- Briefs undercount: `readHeardInPerson` keeps only voices the owner answered, so someone the sound recognises every day
  can read "heard in person on 1 days".

## Decisions

### A. The brief counts people the sound recognised

`readHeardInPerson` keeps two bases, `owner` and `recognized`. The brief's days and "often recorded the same days as"
use both. **Who could be there and which recognised name is doubted keep the owner's answers only**: with recognised
turns in that list, a wrong recognition would prove itself (`lifeCould` in `namingOf`).

### B. The model judges its own confidence

- Prompt `memory-voice-naming.v5`: `sure` means the name can go into memory without asking, expected wrong less than 1
  time in 50; what makes it so is the model's to weigh (what is said, the plan, the call, the place, the sound). It says
  what a sure guess is used for. Nothing else of the prompt changes, but "shown only as probably" goes.
- `namingConfidenceOf` stops counting signals. Code keeps what is checkable: the person was offered, the cited lines are
  that voice's, and a `sure` is lowered to `likely` when strong sound is someone else's (`elsewhere`) or mixes people. `why` stays, for the card.
- Living pages (#4703, landed) will give this prompt where the owner is and who is in town. That is the next change: people
  known there only by Life's naming are kept out first.

### C. A sure name is used in memory: not cleared yet

The first design (one overlay on recorded turns, in `voiceUnits` and `spokenLines`) was refused by the plan review of
22 Dec 2026. C is designed again and reviewed on its own once the gate passes; nothing of it is built before. What that
design must hold:

1. **"A stranger" and "not relevant" beat a guess.** The feed sends no basis for an answer that names no one, and the
   watcher's store keeps neither that status nor a voice's label. Both must reach the store (Category B, a rebuild).
2. **A later answer corrects stored facts at any age.** The night looks back 7 days. A guessed name goes on the fact with
   its voice, so it is resolved when read, or a changed answer reads its units again, however old.
3. **A guess authorises nothing.** Arrival units stay as the voice server says, and a person known in a matter only from
   Life's naming never makes `isMatterAuthorizedForUnattendedWork` pass. An end-to-end `powerOf` test.
4. **A guess is no evidence for the next**, through facts, episodes or living pages either. Whoever is there only by
   Life's naming is marked so, and left out of the naming input. This binds the living-pages step too.
5. Only a **person** at `sure`, by v5, on that voice. Never `me`, never two `likely` counted as sure. The person's ref is
   carried, not a name read again. No persona learns from it. `fetch` says the same as memory.
6. It never reaches the voice server or a voice profile. Cards are still asked.

### D. A recurring voice is asked each time

`isAlreadySurePart` skips a part once its voice group has one `sure` guess, or two `likely`. New recordings of the person
heard most then hold no guess of their own. The skip goes; the caps on calls stay.

## The gate for C

`voice-naming-score.ts --hidden` asks again for voices the owner answered, shown as unnamed, into a trial folder outside
the data. It runs with A, B and D in place, over everything since 1 Nov, on the provider and model in use now. Voices the
owner answered as their own are hidden too: today they never are, so "the owner's own words named as someone else" went
unmeasured. A voice whose sound mixes people is never above `likely`.

C is taken up only if, by voice, all hold:

1. `sure` person guesses are right at least 98 in 100.
2. The same without the person most often right, on at least 50 voices of at least 5 people.
3. None of the owner's own voices is another person at `sure`.
4. No voice answered "not relevant" or "a stranger" is a person at `sure`, over at least 50 such voices.

Counts are reported with people and conversations, not only the percentage. The code's old count is worked out on the
same replies in the trial only, to compare. Wording is chosen on odd days; the gate is read once on even days. If it
fails, A and D land, B lands only if `sure` and `likely` are no worse than now, and the owner is shown which kinds went
wrong. What the trial can't copy: an answered voice has left the naming queue, so it has no group, heard name or quotes.

**Checked against the sound (23 Dec 2026).** His answers cover too few people for 2 and 4. The sound has recognised over 20
other people, and gave none of the voices he answered to a wrong other person. So `--by-sound` hides who it named, with
its likeness, asks the naming without them (briefs still
count turns the sound named), and reads 1 and 2 against it. With `--unlisted` the hidden
people are not offered either: a rough stand-in for strangers in 4. Condition 3 still rests on his own answers. The
numbers stay as set. What it can't show: voices the sound recognises may be easier to name than those it doesn't.

**Result against the sound (24 Dec 2026, v5, since 1 Nov).** By voice, wrong `sure` out of all `sure`:

| Trial | even days | odd days | all |
| --- | --- | --- | --- |
| everyone offered (77 calls) | 1 of 96 | 2 of 117 | 3 of 213 |
| without the most frequent person | 0 of 56 (10 people) | 2 of 90 (12) | 2 of 152 (15) |
| hidden person not offered: any person at `sure` (37 calls, fewer parts a person) | 1 of 236 voices | 2 of 205 | 3 of 441 |

The gate is read on even days: 1 and 2 hold there. On odd days 2 misses (2 of 90 is under 98 in 100). The most frequent
person is picked for each column, so the halves don't add up to the total. Both halves were seen before (odd days tuned the wording, even days
were read once for v5), so neither is fresh; the sound's labels on them are. Read by hand, one `sure` miss is the right
person saved twice (in both trials, so one of the 3 below is not a naming error); the others can't be settled from the words and stay counted. 3 holds (his own answers).

4 does not hold as written, and its stand-in is weak: the person taken off the list still shows in the messages, calls
and other people's briefs, which a real stranger would not. Those clues push the model to say "stranger", so the 3 is
likely an undercount. On voices he answered "a stranger" or "not relevant", 0 of 29 were a person at `sure`, too few for
the 50 asked. Whether to take C up anyway is the owner's call; C waits for it.

What else the trial leaks: briefs count days heard and "often recorded the same days" from turns the sound named, the
hidden ones included, as the live naming does.

## What the test runs showed (22 Dec 2026)

First run, odd days, A, B and D in place, 50 calls, none failed. By voice:

- `sure`: 22 right, 0 wrong, but 19 are one person. Without that person: 3 of 3, over 2 people.
- `likely`: 31 right, 7 wrong. The code's old count on the same replies: 31 right, 8 wrong. B is no worse, so it lands.
- The owner's own voices: 7, five named as the owner, none as another person.
- Voices answered as a stranger or not relevant: 12, none a person at `sure`.
- 24 voices of 2 people were missed. One person was never offered: every part had filled its 12 places. The other was
  named on some lines, so the model took the same person's unnamed lines for a stranger.

Second run, with the two fixes below. By voice, right and wrong:

| Days | `sure` | `sure` without the most frequent person | `likely` | a stranger or not relevant, at `sure` |
| --- | --- | --- | --- | --- |
| odd | 27, 0 | 6, 0 (2 people) | 49, 7 | 0 of 12 |
| even, read once | 63, 0 | 6, 0 (3 people) | 55, 2 | 0 of 17 |

On odd days the words given the right name went from 5,149 to 8,364 of about 12,600. One of the owner's 9 own voices was
another person at `likely`, none at `sure`. These replies predate the review's fix that lowers `sure` when a queued voice
sounds like someone else: it can only lower one.

Gate for C: conditions 1 and 3 hold; 2 and 4 fail for want of cases (6 `sure` voices of 50, 3 people of 5; 17 strangers
of 50). **C is not built.** The bar stays.

Two fixes came from the misses, and one from reading the "Later" answer:

- Up to 40 people are offered, not 12.
- The prompt says the recorder splits one person into several voices.
- "Later" on a voice card holds for the voice, not for the name suggested on it: a new guess no longer asks at once.

## Stored data

A, B and D store nothing new. Old guesses stay; `sure` by v4 means something else, so C counts v5 only.

## Checks

- Brief counts a recognised person; a recognised voice of someone who could not be there is still doubted.
- `sure` with no countable sign stays sure; with strong sound of someone else, or a mixed voice, it is `likely`.
- A second recording of a group with a `sure` guess is asked.
- The hidden run hides the owner's own answered voices and scores them apart.

## Docs

Glossary ("voice naming", "voice guess"), `memory.md`, `docs/architecture.md`, `docs/operations.md`, the prompt catalog.

## Milestones

- [x] Plan reviewed: A and B clear, C refused as drawn · N1
- [x] Brief and confidence built · N2
- [x] Gate read: not passed, too few people and strangers · N3
- [x] Gate read again against the sound: 1 to 3 hold on even days, 4 is the owner's call
- [ ] C designed again, reviewed, built · N4
- [ ] Reviewed, landed, checked live · N5
