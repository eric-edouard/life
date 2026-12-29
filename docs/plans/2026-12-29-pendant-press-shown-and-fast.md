# A press shows what happened, and is as fast as "Hey Life" [PLANNED]

Created: 2026-12-29
Follows: `2026-12-28-pendant-press-fast-ask.md` (its live proof, P05, is done here)

## Goal

After a press he always knows what happened: the press was taken, Life is on his request, or the pendant is paused. When
there was something to hear, the answer comes as fast as after "Hey Life". iPhone, Mac app and Android.

Done when, on his own pendants:

- the notification says "Pendant button pressed", and Life's answer takes its place;
- the thread shows the press, then his words and the answer under it;
- a press on a paused pendant says so within 2 s, with a way to resume, and never waits;
- the time from the press to the main session is under 5 s at the median, no slower than "Hey Life" from the end of
  speech, over every press with sound, those the recording answered included;
- a question, a second of silence, then a press loses no word, and takes the fast path if Speed 2 is proven;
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
| The clip needs sound to within 20 ms of the press. A Limitless stores none in silence, so a pause before the press likely gives no clip | `PressAudio.cut` | to prove first, by a failing test |
| Nothing records why the fast path was not taken | both phones | certain |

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
  of the mode. `NOT_RECORDING` alone is ordinary silence. Not known within 2 s: the thread stays at "Processing your request",
  claims nothing, and says paused as soon as the evidence comes.
- The phone shows the paused line itself, at once. The press then goes to the main session with no turns and `isPaused: true`,
  through the normal press intake and its consent limits, whatever his instruction says. The session is told he already sees
  that the pendant is paused: it acts if his instruction needs no sound, and otherwise adds nothing.
- The entry keeps the fact, so the line is there in history, after a restart and on the Mac.
- **One durable path.** `isPaused` is saved with the press on both phones, kept until the host acknowledges it, through a restart,
  offline, and when it was held under a "Hey Life" that turned out false. A press known to be paused is never queued for
  the recording, so the recording can't answer it first with older words.
- The host refuses a press that is paused and carries turns.

## Speed

1. **The mode survives a launch, as a fallback only.** `RecordingControl.before` is saved with the pairing. It is used where it
   is today: after a drain that says nothing. It never sets the state by itself, so a long press while the app was dead
   still wins, in both directions. Unknown then lasts one drain instead of a whole session. The buffer's rule doesn't change.
2. **Silence before the press, only if it can be proven.** The page being written is not sealed, so "every sealed page is here" does
   not show that the last words are. First find out from his pendant's own pages whether the detector closes the page
   when it stops (a `NOT_RECORDING` chunk after the last sound), and whether a status after the press can confirm nothing newer.
   Proven: the clip may end at that stop. Not proven: the recording answers, as today, and its time is what gets
   worked on. The last words are never cut off silently.
3. **One event per press**: the outcome or the reason the fast path was not taken, and the milliseconds for sound, check and
   send. Never words. A press with no entry counts as a failure.
4. Then measure, and change only what the numbers show slow.

## Steps

- [ ] R0 Independent review of this plan
- [ ] S00 Does the detector close its page? Read it from real pages; decides Speed 2
- [ ] S01 Host: `isPaused`, kept on the entry, "Pendant button pressed" on the Live Activity
- [ ] S02 iPhone and Mac: the flow, the paused press, speed 1 to 3
- [ ] S03 Android: the same
- [ ] S04 Independent review on the final head, screens in light and dark on iPhone, Duo, Mac and Android, land
- [ ] S05 His pendants: five presses with sound, one after a silence, one paused, one "Hey Life"; read the times on the host

One PR, since the phones need the host's field. Raise `REQUIRED_HOST_PR` with it.

## Checks

- Paused, default and own instruction: one entry, no answer from older words, with a crash between the entry and its
  acknowledgement, offline, and under a false wake.
- Relaunch with the mode toggled while the app was dead, both ways: never the wrong claim.
- Ordinary silence is never called paused.
- Sound, silence, press: every word is there or the recording answers. A last correction still in the open page is never lost.
- Dictation, quiet ranges and transcription off still send nothing.
- No press surface holds "On it" or the words heard.
- Android's receipt, title, body and chip each; wording for a wake stays.
- Hey Life: the same recorded wakes timed before and after on the host, a press while it listens, a false wake, and both checks at
  once. His real wakes of the days before and after are compared too: one wake proves nothing.
- The existing Hey Life and press suites on both phones and the host.

## Not in this plan

What a press does, its setting, double press, the Omi's pause (it reports none), and unloading models while paused.
