# Dictation: live words from the computer, and a handover he never notices

Created: 2027-01-02
Branch: t3/dictation-audit2, on t3/dictation-bar

## Why

The owner (1 Jan 2027): if the phone can't hear a dictation, always fall back to the computer, whose transcription "had previews", and "it should just work". Measured and read on 1 Jan:

- The computer answers a preview in about 70 ms and a final in about 120 ms, in 21 languages tried. The apps receive those previews and show none: #5208 (23 Dec, D06) removed them with the dictation setting. Android never had them.
- While he speaks, a stuck phone recognizer is waited for without limit, so the computer is never asked.
- After he stops, the computer waits up to 25 s for the phone, even when it already holds the whole recording.
- A preview request may hang 300 s, so a computer that was asleep when he began shows nothing once awake.
- With neither answering, the spinner lasts 90 s before he is told his recording is saved.

## Decisions

- D01 Live words show in every message field, on iPhone, Mac and Android, only while the computer is hearing. The phone's own hearing shows none, as the owner accepted. No setting returns. This replaces D06's removal of the preview.
- D02 They are display only. The draft, Send and typing state never read them, and the final words replace them.
- D03 Words already shown never change or disappear: `StablePreview`, restored from before #5208, ported to Android. An empty answer keeps the last words.
- D04 One source: `listenAhead` says who heard the words; `heardSoFar` (the bar) and the field read the same run.
- D05 While he speaks: the recording is looked at every second, every 450 ms once the computer hears it. Apple has 3 s for a look; past that the computer is asked.
- D06 After he stops: the computer already hearing him is asked at once, next to the phone. Otherwise it is asked when the phone fails, doubts, or has taken 4 s (or a tenth of the recording). First good words win. Sure words found before that never leave the phone.
- D07 Waits: a preview request 15 s, the computer 30 s, a missing speech model 45 s. Then he reads that his recording is saved, and Life keeps trying by itself, as today.
- D08 Android has the same rules; its phone sends the recording as he speaks already, so its live words show whenever a computer is paired.

Unchanged: who may receive a recording (his own computer), the cloud rules (a final only, on his switch), recovery files, auto-send rules.

## Proof

- Kit tests: each phone failure (no model, stuck look, stuck final, slow, unsupported, no words) hands over, within its limit, with the whole recording; previews never land, send or outlive their run; the restored `StablePreview` cases.
- The same on Android's JVM tests.
- The real speech service and the real app upload on a simulator with a made-up voice clip if the simulator's microphone allows; otherwise the app's replay, and one look at the field, short, wrapped and long.
- Encoding cost of a 10 minute recording measured, since each preview encodes it again.
