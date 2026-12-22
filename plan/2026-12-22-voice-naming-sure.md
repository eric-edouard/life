# Voice naming: a sure name enters memory [REVIEWING]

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
- Unnamed speech grew from 6 to 12% of a week to about 18% while travelling.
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
  that voice's, and a `sure` is lowered to `likely` when evidence points to someone else (`elsewhere`) or strong sound
  is someone else's. `why` stays, for the card.
- Living pages will give this prompt where the owner is and who is in town. That is a later change, once they land.

### C. A sure name is used in memory

- One pure step over recorded turns, `withSureNames`: a turn with no name, that is not the owner's and that the owner did
  not answer (`basis` is not `owner`), whose newest stored guess is a **person** at `sure`, takes that person's name with
  `namedByLife`. Never `me`: the owner's words carry authority. Never a `likely` raised by agreement between
  conversations (`voiceGroupConsensusOf`): that is two likely guesses, not a sure one.
- It is applied in two places: where voice units are built (`voiceUnits`, so the unit's hash moves and its day is read
  again, as when the owner names a voice late) and where memory reads a unit's words (`spokenLines`). Episodes, facts,
  pages and search follow from those two.
- A line so named starts "(named by Life) ", beside the marks a voice already gets ("(over the phone) ").
- The order is owner, then sound, then Life. Each is read fresh: an answer or a match changes the turn's key, so the guess
  is no longer looked up, and the unit is read again.
- It never reaches: the voice server or a voice profile; the naming read itself (`RecentVoice.turns`, `readSpokenParts`
  and `speakerTurns` stay as the voice server says), so a guess is never evidence for the next; the matter observer; who
  woke an agent and what power it gets (`withWakingSenders`, `messageSenderOf`); the wake word.
- The night's order stays. Most naming is by day, before the night reads; what the night names, the next night reads.
- Voice cards are still asked. The answers are what this is measured on.

`memory/units` may not import `memory/people`. The stored guesses' reader is `memory/people/voice-guesses.ts`, so callers
above pass the names in, or the pure reader moves below. No layer rule is loosened.

## The gate for C

`voice-naming-score.ts --hidden` asks again for voices the owner answered, shown as unnamed, into a trial folder outside
the data. It runs once with A and B in place, over everything since 1 Nov, on the provider and model in use now.

C lands only if, by voice, all hold:

1. `sure` person guesses are right at least 98 in 100.
2. The same without the person most often right, on at least 50 voices of at least 5 people.
3. No voice answered "not relevant" or "a stranger" is a person at `sure`.

The scorer gains line 2. The code's old count is worked out on the same replies in the trial only, to compare. If the
gate fails, A lands, B lands only if `sure` and `likely` are no worse than now, C does not land, and the owner is shown
which kinds went wrong. No threshold is tuned on these answers and then reported on them: wording is chosen on odd days,
the gate is read once on even days.

## Stored data

Category A at most. No migration, no re-run of the archive. Old guesses stay; only those by v5 count for C, since `sure`
means something else in v4.

## Failure

Guesses that can't be read: turns stay unnamed, as today. A wrong sure name: the owner's answer replaces it at the next
read of that day. Turning C off is one revert, and units go back by their hash.

## Checks

- Brief counts a recognised person; a recognised voice of someone who could not be there is still doubted.
- `sure` with one signal stays sure; with evidence for someone else it is `likely`.
- `withSureNames`: person sure; `likely`, `me`, `media`, a v4 guess, an owner-answered voice and a "not relevant" voice
  stay as they were; an answer after the guess wins.
- A named turn never reaches the naming input, the observer, `withWakingSenders` or a voice server write.
- After landing: a real day's episode names someone this way, and an unnamed voice never does.

## Docs

Glossary ("voice naming", "voice guess"), `memory.md`, `docs/architecture.md`, `docs/operations.md`, the prompt catalog.

## Milestones

- [ ] Plan reviewed · N1
- [ ] Brief and confidence built · N2
- [ ] Gate read · N3
- [ ] Sure names in memory, if the gate passes · N4
- [ ] Reviewed, landed, checked live · N5
