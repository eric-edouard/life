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
- a question, a second of silence, then a press takes the fast path;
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
| The buffer is off unless the state is exactly recording, so unknown costs the fast path | `CaptureStore.updatePressAudio`; Android's `recording()` to check | read in code |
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

- The phone sends the press at once with no turns and `isPaused: true`. It never prepares or loads anything to hear.
- With the default instruction the host writes the entry's outcome itself, no model turn: there is nothing to act on.
- With an instruction of his own, such as "give me my next appointment", the main session runs it, told the pendant was paused.
- The same id as today, so the recording can never answer it a second time.
- An offline press goes out once the computer is reachable, still marked paused.

## Speed

1. **Known state across launches.** Keep the last confirmed mode with the pairing. A new launch starts from it, and any newer
   evidence wins. Unknown stays unknown when nothing was ever confirmed.
2. **Unknown is not off.** The buffer runs unless the pendant is paused, transcription is off or an update runs. Pages only
   arrive when it records, so this keeps nothing new. Paused still unloads everything.
3. **Silence before the press.** The clip may end before the press when the pendant itself says nothing newer was stored
   (its status after the press, already asked for). A page still on its way is waited for, 2 s at most. If it can't tell, the
   recording answers: the last words are never cut off silently.
4. **One event per press**: `press.fast`, with the outcome or the reason it was not taken, and the milliseconds for sound, check
   and send. Never words. "Hey Life" is read from its existing events.
5. Then measure. Only what the numbers show slow gets changed.

## Steps

- [ ] R0 Independent review of this plan
- [ ] S01 Host: `isPaused`, its entry, "Pendant button pressed" on the Live Activity
- [ ] S02 iPhone and Mac: the flow, the paused press, speed 1 to 4
- [ ] S03 Android: the same
- [ ] S04 Independent review on the final head, screens in light and dark on iPhone, Duo, Mac and Android, land
- [ ] S05 His pendants: five presses with sound, one after a silence, one paused, one "Hey Life"; read the times on the host

One PR, since the phones need the host's field. Raise `REQUIRED_HOST_PR` with it.

## Checks

- Paused, default and own instruction: one entry, right words, no second one from the recording, after a restart too.
- Relaunch while paused: the next press is paused. Relaunch while recording: it takes the fast path.
- Sound, one second of silence, press: a clip with every word. A last page delayed: waited for. A page lost: the recording.
- Dictation, quiet ranges and transcription off still send nothing.
- No press surface holds "On it" or the words heard.
- The existing Hey Life and press suites on both phones and the host.

## Not in this plan

What a press does, its setting, double press, the Omi's pause (it reports none), and unloading models while paused.
