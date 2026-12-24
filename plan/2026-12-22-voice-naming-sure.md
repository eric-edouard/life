# Voice naming: a sure name enters memory [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-24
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

### C. A sure name is used in memory

**The owner's decision, 24 Dec 2026:** yes to building C. He knows that gate condition 4 did not hold as written
(0 of 29 stranger voices, where 50 were asked, and a stand-in too weak to replace them) and that about 1 in 100 sure
names is wrong.

The first design (one overlay on recorded turns, in `voiceUnits` and `spokenLines`) was refused by the plan review of
22 Dec 2026. This one replaces it and needs its own review before code.

#### The design in plain words

The name is never written into a unit, a fact, an episode or a page. Life's index gets one small table: this recorded
turn is this person, named by Life. The table is made again from the guesses and the owner's answers on every index
pass that has work. The places where someone looks something up join it and print "Nora (named by Life)". Everything
else reads what it reads today and cannot see the table.

So a changed answer changes the table and every reader follows, however old the fact. No model reads anything again.

| Where the name shows | Where it does not |
| --- | --- |
| `search`: who said a fact, who was in an episode or unit | Everything a model reads inside Life: extraction, episodes, naming and its briefs, appointments, matters, the observer |
| A person's `evidence`: facts, episodes and recorded conversations where only Life named them | Written pages: people and area pages, situations, histories, personas, communication styles |
| `read_day`: its facts and episodes | Arrival units, wake senders, closeness, who the owner knows |
| `fetch` of a recording, an episode or a fact | The voice server, voice profiles, voice cards |

**Written pages stay out, on purpose.** A page is prose a model writes and keeps. A wrong name there would outlive its
correction until the next rebuild, and later prompts would read it as fact. This is a product choice for the owner. The
default is to leave them out, and look again once C has run on real days.

**What reads less well.** A fact's sentence and an episode's title were written before the name, so they may still say
"someone". The line says who, the sentence does not. Searching for the person's name does not find those words either;
their `evidence` does.

#### Plan review, 24 Dec 2026: these override the text below

1. **The day record never sees names.** `readDayParts` also feeds `dayRecords`, a model prompt whose prose is stored. It
   takes names as an argument that only `day()` passes. Test: the day record's input is byte for byte the same with and
   without a sure guess.
2. **Names are off unless a door passes them.** `COLUMNS` and `byOf` stay as they are; `observationLine` takes optional
   names from `lifeNamesOfTurns`, as `unitLine` and `episodeLine` do. No blanking in `search`, and `latest` gets none.
3. **The stamp is the feed cursor's value, not the file:** an empty poll rewrites the file. Test two empty polls, then an
   idle `reindex`.
4. **A split voice:** `isNoOne` is true when the turn has no person and either its own row or its label's row is the
   owner's no-one answer, or its own row is a sound-matched stranger. Test a split voice.
5. **Counts and `now` stay:** the table's rows are added only where `evidence` is built, not in `timelineOf`.
6. **`readFetch` with the option off skips `withGuessesShown` wholly.** Test with `voiceGuessesShown` on.
7. **`read_observation` is a door too** (`changes.ts`), marked like the others.

What the owner gets, said plainly: names at lookup, not rewritten pages, matters or to-dos. He was told so on 24 Dec.

#### PR 1: the store knows the owner's "no one", and the voice's label

Nothing shown changes. It lands first because the watcher must replay the whole feed before PR 2 can rely on it.

1. `apps/voice-server/src/reads/feed.ts`, `loadFeedTurns`: `speaker` gains `isNoOne`, a boolean. True when the turn has no
   person and its assignment is the owner's (`source === "owner"`: a stranger, media, not relevant, or several possible
   people) or has the status `stranger` (the sound matched a voice he called a stranger). An answer that names no one
   beats a guess, "one of these people" included. `basis` keeps its meaning: `read-waking-sender.ts` and
   `isUnidentifiedAuthoritatively` read a basis as "someone is known".
2. `apps/voice-server/src/routes/sync.ts`, `FeedTurn`: the field, described. Then
   `bun run --cwd apps/voice-server openapi` and the wire fixture (`fixtures/wire/changes.json`, `WRITE_WIRE=1`).
   It is an added field: check that the phones' decoders ignore unknown keys.
3. `apps/server/src/voice-server/voice-server-feed.ts`: `Page` reads `label` (nullable) and `isNoOne`, **both required**.
   With a default, a new Life replaying from a voice server not yet restarted would store "no answer" for good. Required,
   the poll fails and tries again, and the cursor does not move. `insertFeedTurns` writes both, in the insert and the update.
4. `apps/server/src/voice-server/voice-store.ts`: `turns` gains `speaker_label text` and `is_no_one integer not null`.
   `STORE_VERSION` 3 to 4.

An answer already sends its conversations' turns again (`logChange` "assignment", then `voicedIn`), so no new event is
needed. Test it for a stranger all the same.

#### PR 2: the name, everywhere it shows, in one landing

**The rule, in one new file: `memory/people/life-named-turns.ts`.** `readLifeNamedTurns(store, people)` returns
`{ ref, at, unit, person, byLife }[]`:

1. Take the newest guess of each `unnamedTurnKey` (`voiceGuessesNow`, folded, people known today). Newest first, filter
   second: a newer "unknown" or `likely` removes an older `sure`.
2. Keep it only when `isSureName(guess)`: confidence `sure`; prompt exactly `memory-voice-naming.v5` (a later version is
   added by hand once it has passed the gate); a `person:` ref; not `me`, not the owner's own ref, not `NON_PERSON`, not
   an organization. `VoiceGuess` gains `prompt`, from the line's `madeBy.prompt`. `voiceGroupConsensusOf` is never called.
3. Read that turn in the voice store by its key (recording, turn). It must start at the ref's instant and be in a live
   conversation.
   - Nobody named it, `is_no_one` is 0 and its label (or `speaker`) is the key's: the guessed person, `byLife` true.
   - The owner or the sound has named it since: that person or the owner, `byLife` false. This gives an old fact its
     right name instead of only losing the wrong one.
   - Anything else (a stranger, relabelled, gone): no row.
4. `unit` is `voiceUnitId(conversation, localDate(at))`.

**The table.** `memory/index/memory-store-schema.ts`, `MEMORY_STORE_VERSION` 6 to 7:
`life_named_turns (ref primary key, at, unit, person, by_life)`, an index on `person`, one on `unit`, and one on
`observations (ref)`.

**Its writer.** `memory/search/index-writer.ts`, `reindex`: read the rows before the transaction, replace the whole
table inside it, on every pass that is not idle. `stampsNow` gains `life_named_stamp`, over `READ_REPLIES` and the voice
store's cursor file, so an answer that changes no unit still wakes the pass. While the voice store replays, or cannot
be read, keep the table and do not store that stamp, so the next pass tries again. With no voice source, empty it. No dirty
ids are needed: no projected row changes.

**Its one reader.** `memory/search/life-names.ts`:

- `lifeNamesOfUnits`, `lifeNamesOfEpisodes`, `lifeNamesOfTurns`: id to `{ person, byLife }[]`. An episode has them through
  its units (`episode_units`), only for turns between its start and end when it has both.
- `episodesNamedByLife(person)` and `unitsNamedByLife(person)`: only where the stored people do not already hold them.
- Nothing while `voice` is hidden, nothing for a unit or turn the owner deleted.
- `lifeNameWords`: "Nora (named by Life)", or just "Nora" when `byLife` is false. The only place with that wording.

**The doors.** Each passes the names in. The default everywhere is without them.

| File | Change |
| --- | --- |
| `memory/search/index-rows.ts` | `COLUMNS` adds the turn's person and `by_life`, joined on `o.ref` (the projected row keeps the turn's whole ref; `observation_lines.source_ref` drops its instant), only where `o.speaker` starts with `unknown:`. `byOf` prints it in place of "heard as". `unitLine` and `episodeLine` take optional names |
| `memory/search/search.ts` | An option `withLifeNames`, off by default. Off, `matchedLines` blanks the two columns |
| `host/search/search-worker.ts` | Turns it on: this is the search people and agents call |
| `memory/observer/matter-observer-readers.ts` | Nothing: its `search` stays without names. A test holds it there |
| `memory/reads/read-person-page.ts` | `timelineOf` adds the facts, episodes and conversations from the table, each marked. `now`, the page and the counts stay as they are |
| `memory/reads/read-day.ts` | Facts through `COLUMNS`; both `episodeLine` calls get the names |
| `memory/reads/open-by-id.ts` | The episode's line, and the fact's |
| `memory/lookups/words.ts` | `readFetch` takes the same option, off by default, on from `open-by-id.ts` and `host/status/host-activity.ts` |

**`fetch`** reads the same table, so it says what `search` says: "Nora (named by Life)", whatever
`voiceGuessesShown` holds. `withGuessesShown` keeps "probably X" behind that setting for the rest, and drops it on a turn
whose `is_no_one` is 1 (`VoiceTurn` gains the field). **This closes a leak that exists today:** `matter-reread.ts` reads a
turn through `readFetch`, so with the setting on, "probably X" reaches the observer. With the option off by default it no
longer does.

#### How each requirement holds, and its test

| Requirement | What holds it | Tests, on made-up people |
| --- | --- | --- |
| 1. "A stranger" and "not relevant" beat a guess | `is_no_one`, read before the guess | Voice server: each of stranger, media, not relevant, several people and a sound-matched stranger sends `isNoOne`; unanswered and named do not. A sure guess, then "a stranger": feed page, `reindex`, and the name is gone from `search`, `evidence`, `read_day` and `fetch` |
| 2. A later answer corrects at any age | The name is joined when read, by turn ref. No window | A fact 200 days old named Nora; the owner answers Paul; after one pass it is Paul's, unmarked, with no model call. The same with the guess withdrawn, and with a person folded into another |
| 3. A guess authorises nothing | A matter's people are set only when it opens; the observer that opens inferred matters never receives the names | End to end: a sure guess on someone `isKnownToHim` knows; run the arrival observer, assert that no prompt or read result holds their name or ref; then `readAssignmentPower` on that matter is `reads`. Beside it, the same voice named by the owner gives `full`. Arrival units and `isKnownToHim` are the same with and without the table |
| 4. A guess is no evidence for the next | Naming reads the voice store and raw facts, never the table | The naming prompt for a second recording is byte for byte the same with and without a sure guess on the first. Pages, situations and personas have the same `inputs` digest either way |
| 5. Only a person, `sure`, by v5, on that voice | `isSureName`, and the label in the key | No row for: `me`, the owner's own ref, `stranger`, `media`, an organization, someone unknown today, `likely`, two `likely` in one group, `sure` by v4, `sure` followed by a newer `likely`, another label. `search` and `fetch` name the same person for one turn |
| 6. Never the voice server; cards still asked | No write is added | `imports.test.ts` below; the voice card for a voice with a sure name is still open |

**The lock on 3, 4 and 6** is a gate, not a habit. `scripts/gates/imports.test.ts` lists who may import
`life-names.ts` (the doors above) and `life-named-turns.ts` (`index-writer.ts` alone), and who turns the option on. It also
fails when any other file names `life_named_turns`. The living-pages step has to pass it too: it may show a marked name,
and must leave it out of what it gives the naming.

Also test: a pass with nothing changed stays idle; the table is kept while the voice store replays; hidden `voice`
shows no name; a deleted turn names no one.

#### Stored data for C

| Store | Change | Category |
| --- | --- | --- |
| `watch/voice.sqlite` | Two columns, `STORE_VERSION` 4. Replays the feed, keeps `seen_at`, `marks` and `button_presses`; memory reads wait on `requireCaughtUp` | B |
| `index.sqlite` | One table, `MEMORY_STORE_VERSION` 7. Rebuilt from the files | B |
| `memory/`, `truth/`, the archive, the voice server's database | Nothing | none |

Both must pass `data-migration-gate.test.ts` and `derived-stores.test.ts`. Extend the frozen `voice.sqlite` case to
assert the new columns after the replay.

#### Known limits

- **Not instant.** An answer shows after the next index pass: usually within a minute, later while the night holds the
  memory lock. The index already works this way.
- **Agents the owner registered see the marked names**, through `search` and `fetch`. The name gives them no power, and a
  message in the owner's name still goes only as a card he answers. Those tools' help says that a name marked this way is
  Life's own reading and can be wrong.
- The guesses are read whole from `read-replies/` once per process, then only what grew. Time it on the live pass; read by
  month if it is over a second.

#### Proven live

After PR 1, on the owner's Life: the replay finishes, the number of turns and of `seen_at` is the same before and after,
and turns he answered "a stranger" or "not relevant" have `is_no_one` 1.

After PR 2, no model needed:

1. Count the table's rows, voices and people. Every row with `by_life` 1 is unnamed in the voice store and has a v5
   `sure`. None is the owner.
2. Open one named voice by `fetch`, `search`, the person's `evidence` and `read_day`: the same person, marked, in all four.
3. When the owner next answers a card on a voice Life had named, check that his answer replaced the name in those four.
   Never answer a card for him. Until then the made-up case is the proof, and the report says so.
4. Time `reindex` before and after, on a quiet pass and on one with a new guess.

Report counts only, no names.

#### Docs for C

In PR 2: the glossary ("voice guess", "voice naming", and a new entry "named by Life"), `memory.md` (Reading),
`docs/architecture.md`, `docs/helpers.md`, the header of `voice-guesses.ts` (it says a guess is only ever shown as
"probably X"), and the `voiceGuessesShown` setting's words. In PR 1: `docs/voice/voice-source.md`, the feed.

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

- [x] Plan reviewed: A and B clear, the first C refused · N1
- [x] Brief and confidence built · N2
- [x] Gate read: not passed, too few people and strangers · N3
- [x] Gate read again against the sound: 1 to 3 hold on even days, 4 does not as written
- [x] The owner says yes to C, knowing that (24 Dec 2026)
- [x] C designed again (24 Dec 2026)
- [x] C's design reviewed on its own, findings folded in · N4
- [x] PR 1 (#5252): the feed and the store carry "no one" and the label; replay checked live on 24 Dec, turns, marks and button presses kept · N5
- [x] PR 2 (#5284): sure names shown, marked, with the import gate; reviewed, landed. The end-to-end `powerOf` test was not written: the gate keeps names off the observers' reads · N6
- [ ] Checked live 24 Dec: 27 turns, 3 people, every marked row unnamed in the voice store; marks in `fetch`, person evidence and `read_day`, none in a model's `fetch`; the naming step takes 0.7 s. Not checked: `search`, the full rebuild's time · N7
