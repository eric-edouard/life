# Dictation without a choice [IMPLEMENTED]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/hybrid-dictation-fallback
PRs: https://github.com/eric-edouard/life/pull/5208

## Goal

Dictation just works and is fast, in any language, with nothing to pick (the owner, 23 Dec 2026: "they just want it to
work and they want it to be fast"; "maybe we don't even need a language detector"; he approved the shape below with
"go"). The phone hears it; his computer helps only when the phone's words are doubtful; the computer uses Microsoft MAI only
as its `voice.transcriber` switch already allows.

Success: a dictation in a language of the iPhone's own list lands in well under a second for a normal length without the computer;
one in another language, or mixed with one, comes from the computer (right under `hybrid` or `mai`, marked under `local`); no dictation setting exists.

## What was measured (Mac, macOS 27.2, `SpeechTranscriber`; not an iPhone)

- One `SpeechAnalyzer` runs several `SpeechTranscriber`s, one per language. 7.5 s of audio, stop to final: 170 ms with
  one language, 220 with two, 320 with three, 390 with four. 58 s with two: 1.1 s. At most five locales are reserved, and
  a reservation outlives the run.
- The right language wins on mean word confidence (0.94 against 0.33), but a clip that turns from English to French scored
  0.98 in English and silently lost its French half. So confidence alone is not enough.
- On 170 clips of the owner's pendant speech and 80 splices, "mean under 0.75, or over 1.5 s of voice under no word of at
  least 0.5" sent 20% of French, 25% of English, 91% of Thai, 90 to 95% of English with Thai, 35 to 60% of English
  with French (the French model writes much English itself). Today's rule (English only, mean under 0.5) sent 82% of French.
- A live session gives confidence only on a final segment, at a pause, sometimes only at the end; volatile results carry
  none. A 4 s window heard on its own does tell (0.96 and 0.99 in the right language, 0.58 at most in a wrong one).
- The computer: composer finals 0.4 s at the median and 0.8 s at p90; `/dictation/transcript` 2.1 s and 13 s.

- On 254 more clips (labels are the pipeline's, so partly wrong): D02's mild rule flags 22% of English, 22% of French, 93% of
  Thai, and 100%, 100% and 78% of long dictations with a 4 s middle of Thai in English, French in English and Thai in French;
  a 5 s pause of room noise up to -40 dBFS, or one word then 5 s of it, is never flagged.

## Decisions

- D01 · Languages: the first three distinct languages of `Locale.preferredLanguages` Apple can write, one recognizer each:
  `SpeechTranscriber`, else `DictationTranscriber` (Thai). The first kind is heard first; the second only when that is doubtful,
  because beside it sure English took 2.2 s instead of 0.3 s (measured 23 Dec 2026, Mac). Only installed ones are heard; the others'
  models are fetched in the background, except when none is installed (the first is awaited). Reservations outside the set are released.
- D02 · One pure rule, `Doubt`, over the winning language's timed words. Winner: the highest mean confidence. Voice: 50 ms frames
  within 18 dB of the recording's 95th percentile and above -45 dBFS (a quiet room sits near -60). Mild: mean under
  0.75, or over 2 s of voice under no word of at least 0.6. Strong: mean under 0.5, or over 3 s so uncovered. No voice, or
  under a second with no words: never doubtful. No confidence from Apple: strong when no word covers the voice, else sure.
- D03 · The whole recording is heard once at stop, as today. While he speaks, every 4 s the last 4 s are heard; the first
  doubtful window starts sending the recording so far to `POST /dictation/composer` (`X-Preview`: the computer's own local
  speech, never MAI), and it goes on until stop, which cancels a window still being heard. At stop a sure result lands at once;
  a doubtful one takes the computer's final, which hears the whole recording, so no stitching.
- D04 · The computer refused, failed, answered nothing or wasn't in time (4 s for mild doubt it never answered before, else
  15 s): Apple's words land with the line that some may be wrong, and a run that was to send only fills
  the field. Apple with no words at all keeps today's 90 s wait and saved recording. A computer that kept a nonlocal
  phrase on its own local speech says so (`unsure`): its words land the same way. Mild doubt first landed unmarked;
  the owner had approved "marked as uncertain" for any, so it is marked too.
- D05 · Every escalation uses the composer route. A final under `mai` goes whole to MAI, checked before the local speech
  service and never for a preview ("Hey Life" shares that function). `hybrid` judges phrases, not speaker turns, so it is
  close to `/dictation/transcript`, not identical. That route, then unused, is removed.
  A foreign phrase inside turns all judged local comes back `unsure`; one beside a routed turn is not marked (phrases carry no times). `mai` whole reuses the diarized routed hearing; the separate remote client is deleted.
- D06 · Removed: the setting `phone.dictation` (a settings converter drops it: category C, owner's approval in this
  goal), the modes and their consent state on the iPhone, live preview of a dictation, `POST /dictation/composer/remote`
  with its grant, and their docs, Android rows, tests and fixtures. (The live preview is back since 1 Jan 2027, without a setting:
  `plan/2027-01-02-dictation-live-words-and-handover.md`.) "Hey Life" live words are untouched. A saved recording
  no longer names a mode or pairing: it is PCM in every mode, so any is offered again.
- D07 · `voice.transcriber` stays: whether audio may go to Microsoft is a privacy choice. Audio still goes to the paired
  computer only on doubt; new is that a doubtful window does it before stop, also for a dictation then cancelled, and that a
  recording is judged doubtful more readily (0.75, or uncovered voice).

Not built: a language detector, stitching, always running both, a live Apple session (worth it only if long dictations prove slow on
the iPhone; `dictation.heard` will say).

## Proof

- Kit tests: `Doubt` (sure, low mean, high mean with a lost half, silence, empty), picking the language, early sending only
  after a doubtful window, sure at stop drops the computer, no answer lands unsure and never sends.
- Voice server tests: the composer final under `local`, `hybrid`, `mai`; previews never reach MAI.
- Settings: a stored `phone.dictation` of each value converts once with a dated copy; the setting is refused by name.
- The real `AppleSpeechLiveBackend` on English, French, Thai and mixed clips on the Mac or simulator.
- The phone's own event: seconds, languages, whether it asked the computer, and ms from stop to words; never words.
- After landing: his first dictations' events on the real iPhone.

## Plan review

23 Dec 2026, independent (Opus 5.6): reshape, five blockers, all taken: an absolute voice floor, foreign middles, an unsure
computer, short waits and no withheld Send on mild doubt, saved recordings free of the mode. Its per-stretch rule was
measured against D02's coverage rule, which catches as many middles with fewer false alarms.

## Milestones

- [x] Hear several languages and judge doubt · D01 D02
- [x] Ask the computer early and on doubt · D03 D04 D05
- [x] Remove the setting, modes, preview and remote route · D06
- [x] Prove, review, land · D07
