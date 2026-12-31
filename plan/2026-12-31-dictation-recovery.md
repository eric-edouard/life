# A dictation that recovers by itself [REVIEWING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/fix-french-dictation-recovery

## Objective

A first dictation in a language whose speech model isn't on the phone gives words, or keeps the recording and recovers by
itself, and says why in words that fit. The next failure can be diagnosed without asking the person.

## What was wrong (reproduced on the real speech engine)

- With no French model, the phone waited on Apple's download with no limit of its own until the field's 120 s ran out. The paired
  computer was never asked. The download took 14 s on a fast line.
- With only English there, French came out as English sound-alikes (mean confidence 0.23), which could land in place of the recording.
- A French keyboard on an English phone didn't count as a language he speaks.
- Five different failures showed one sentence, cut on one line. None was logged or reported.

## Decisions

- D01 · Nothing waits on a download: the installed models hear it at once; a missing one is fetched in a task no dictation ends.
- D02 · In doubt, the computer (existing `POST /dictation/composer`, interactive priority) and the phone's late model race. With a
  model missing the computer gets the recording from the start, as it already did from the first doubtful stretch
  (Android always sends it from the start).
- D03 · Languages: the first three of the phone's list, then its keyboards', four at most.
- D04 · Strongly doubtful words (sound-alikes) never land while a language is missing: the recording is kept. Mildly
  doubtful ones land marked, as do those of an Android phone whose recognizer gives no confidence.
- D05 · Failures that pass by themselves are tried again while their line shows (5 s doubling to 60 s), 20 times
  (about 17 minutes), then wait for Try again. Never a Send, never after a relaunch.
- D06 · A computer with no speech service answers `transcription_off`, not `identity_busy`.
- D07 · `dictation_failure` under Share error reports: closed causes and language codes. The phone holds the newest 20 until
  its computer answers, since these fail most out of reach; consent is still the computer's live answer, checked again by the computer.

## Milestones

- [x] Core · iPhone and Mac
- [x] Android · same rules in `PhoneThenComputer`
- [x] Reports · event, consent, held queue, docs
- [ ] Review · independent, privacy included
- [ ] Proof · one changed screen, one forced failure to the host
