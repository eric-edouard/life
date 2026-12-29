# A press shows what happened, and is as fast as "Hey Life" [BUILDING]

Created: 2026-12-29
Follows: `2026-12-28-pendant-press-fast-ask.md` (its live proof, P05, is done here)

## Goal

After a press he always knows what happened: the press was taken, Life is on his request, or the pendant is paused. When
there was something to hear, the answer comes as fast as after "Hey Life". iPhone, Mac app and Android.

Done when, on his own pendants:

- the notification says "Pendant button pressed", and Life's answer takes its place;
- the thread shows the press, then his words and the answer under it;
- a press on a paused pendant says so within 2 s when the phone knows it, else as soon as its first drain tells, with a way
  to resume;
- the time from the press to the main session is under 5 s at the median, no slower than "Hey Life" from the end of
  speech, over every press with sound, those the recording answered included;
- a question, a second of silence, or ten, then a press loses no word and takes the fast path;
- one press still gives one entry and one answer; "Hey Life" is no slower than before.

## His words (29 Dec 2026)

- The notification: "instead of on it, it should be your pendant button was pressed. And that's it."
- The thread: "Pendant button pressed. Something like that", vague on purpose, "because the pendant button can do anything".
- When it asks something in the main thread: "it would be okay if it just says processing your request".
- "We should reuse as much as possible of the performance of the fast tracking for the transcription."
- A paused pendant unloading its model is on purpose and stays. "What matters is that it should be clear that the pendant is off."
- He picked the drawn flow the same day: "the designs that you did work great, let's go with that."

## What his first real press showed

Press `1b9c51b6`, 29 Dec 11:17:19, build 20261229.0549, Life 1.7.0. The host had it in 1.6 s. The pendant's last report
(02:20) was paused, and no sound came after it. The phone logged the press as not paused, sent no clip, and showed "On it"
until its limit. The recording's route waited for sound that would never come. No entry was ever made.

| Found | Where | Certain? |
| --- | --- | --- |
| A new launch forgets the pendant was paused, so its state reads unknown | `RecordingControl.before` is memory only | read in code, matches the log |
| The buffer is off unless the state is exactly recording, so unknown costs the fast path | `CaptureStore.updatePressAudio`; Android already allows unknown | read in code |
| A paused press waits for the recording | `AppDelegate.beginPress`, `PressCoordinator.start` | read in code |
| The clip needs sound to within 20 ms of the press, so a press after more than about 5 s of silence gives no clip | `PressAudio.cut`, `PressAsk.kt` | read in code; a failing test comes first |
| Nothing records why the fast path was not taken | both phones | certain |

**Does the pendant close its page when it goes quiet? Yes**, read from 68,156 raw pages of his Limitless (26 to 28 Dec), totals
only: 697 of 699 silences over 3 s end with a stop marker. Of 415 longer than 5 s received live, the closing page came
before the next sound in 407, after 0.25 s at the median, within 2 s in 396. The rest fall back to the recording.

## The flow

| Moment | Notification and Live Activity | Thread |
| --- | --- | --- |
| Pressed | Pendant button pressed | right side, small and quiet, pendant glyph: Pendant button pressed |
| Being heard or answered | unchanged | left, Life's working line: Processing your request |
| Words known | unchanged, never the words | his bubble under the press line |
| Answered | the answer replaces it | the answer |
| Paused | Pendant button pressed, then: Your pendant is paused | Your pendant is paused, so Life didn't hear you. **Resume recording** |
| Nothing said | Life's answer | the same, with no bubble |

- The press line stays above its turn, also in history. Its own steps replace "Processing your request" as they come.
- One wording, in one place per platform; "On it" goes from every press surface (Live Activity on the host included).
- Resume recording uses the existing resume. It shows only on the phone holding the pendant; elsewhere the sentence alone.
  Once recording, the button gives way to "Recording again". A failed resume shows its existing reason.
- The Mac app shows the same thread. It takes no press.

## A paused pendant

- **Paused is said only on fresh evidence** from this connection: a confirmed command, a long press, or the drain's own reading
  of the mode. `NOT_RECORDING` alone is ordinary silence.
- **A press keeps what the phone knew: paused, recording or unknown**, never unknown as "not paused". It is saved with the
  press, through a restart, offline, and while held under a "Hey Life" that turned out false.
  - Paused: it goes to the main session with no turns and `isPaused: true`, kept until acknowledged. It is never queued for the
    recording.
  - Recording: as today.
  - Unknown: as today, on the recording's route at once, so nothing is slower. It also stays on the phone until the first
    evidence. Paused: the paused press goes out under the same id. Recording: nothing more to do. Dropped after 24 h.
- The host takes whichever of the two it claims first, so there is one entry and one answer. The recording only uses speech that
  ended within 15 s before the press (`ASK_JOIN_GAP_MS`), so when it wins, its words are the right ones.
- No evidence and no answer within the existing limit: the row says "Life heard nothing from your pendant." It never just goes away.
- The phone shows the paused line at once, itself. The session acts if his instruction needs no sound. If it answers nothing, the
  host ends the turn with the paused sentence as its answer, never as a failure. So history, the Mac and the push all have it.
- The entry keeps `isPaused`. The clients show the paused sentence while there is no answer, then the answer in its place, and
  **Resume recording** under either while the pendant is still paused.
- The host refuses a press that is paused and carries turns.

## Speed

1. **The mode survives a launch, as a fallback only.** `RecordingControl.before` is saved with the pairing. It is used where it
   is today: after a drain that says nothing. It never sets the state by itself, so a long press while the app was dead
   still wins, in both directions. Unknown then lasts one drain instead of a whole session. The buffer's rule doesn't change.
2. **Silence before the press, with proof.** A Limitless stores for about 5 s after the last sound, so a normal "say it, then
   press" has sound up to the press and works today. Only a press after a longer silence has none. Then the clip may end at the
   last sound only when both hold: the newest page received ends with the pendant's stop marker (`StorageStatus.didStopSession`),
   and a numbered status asked right at the press, with no other status query open and besides the later follow-ups, says `NOT_RECORDING` with the very next page as the one being
   written. Restarted and sealed, the page number is higher; restarted and still open, the state is recording: wait for that
   page, 2 s at most. No reply, or anything else: the recording answers. The last words are never cut off silently.
3. **One event per press**: the outcome or the reason the fast path was not taken, and the milliseconds for sound, check and
   send. Never words. A press with no entry counts as a failure.
4. Then measure, and change only what the numbers show slow.

## Steps

- [x] R0 Independent review of this plan: reshape twice (75a7667dda, 05a7f5c26b), every blocker folded in. The final review
  reads the unknown press and the paused ending first
- [x] S00 The detector closes its page: read from real pages, above
- [x] S01 Host: `isPaused`, kept on the entry, "Pendant button pressed" on the Live Activity
- [x] S02 iPhone and Mac: the flow, the paused press, speed 1 to 3
- [x] S03 Android: the same
- [x] S04 Independent review on the final head, screens in light and dark on iPhone, Duo, Mac and Android, land (landed as #6497; the Mac app's own screen was not looked at)
- [ ] S05 His pendants: five presses with sound, one after ten seconds of silence, one paused, one "Hey Life"; read the times on the host

One PR, since the phones need the host's field. Raise `REQUIRED_HOST_PR` with it.

## The contract the phones build on

- Send: `ask_life` `press` gains `isPaused: true` (only then, with `turns: []`); refused with turns. Absent means recording or
  unknown.
- Read: a thread entry carries `pressId`, now on the Mac app too, and `isPendantPaused: true`.
- A paused press whose turn says nothing is answered "Your pendant is paused, so Life didn’t hear you."
- The Live Activity's `asked` for a press is "Pendant button pressed".

## Checks

- Paused, default and own instruction: one entry, no answer from older words, with a crash between the entry and its
  acknowledgement, offline, and under a false wake.
- Relaunch with the mode toggled while the app was dead, both ways: never the wrong claim.
- Ordinary silence is never called paused.
- A press during the first drain, with a restart in the middle, then evidence of paused, of recording, or none: one entry each,
  and always something he sees. The recording and the paused press arriving in either order.
- A paused turn that says nothing ends as answered; one that fails still ends as a failure.
- Sound, 1 s or 10 s of silence, press: every word. Sound restarted just before the press, no status reply, a missing closing
  page: every word is there or the recording answers. A last correction still in the open page is never lost.
- Dictation, quiet ranges and transcription off still send nothing.
- No press surface holds "On it" or the words heard.
- Android's receipt, title, body and chip each; wording for a wake stays.
- Hey Life: the same recorded wakes timed before and after on the host, a press while it listens, a false wake, and both checks at
  once. His real wakes of the days before and after are compared too: one wake proves nothing.
- The existing Hey Life and press suites on both phones and the host.

## Not in this plan

What a press does, its setting, double press, the Omi's pause (it reports none), and unloading models while paused.
