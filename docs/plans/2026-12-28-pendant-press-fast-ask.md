# A pendant press asks Life as fast as "Hey Life" [READY FOR REVIEW]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/omi-onepress-button-behavior
PRs: none yet

## Goal

He presses the pendant once and Life gets on it: it answers or acts on what was just heard, through the same fast path
as "Hey Life". What a press does is his to set. Limitless and Omi, iPhone and Android.

Done when, on a real pendant of each kind:

- the press reaches the main session within 5 s at the median, measured from the press (today 33 s or more before the words are even ready);
- one press gives exactly one entry, whichever path wins;
- a changed setting changes what the next press does.

## His decisions (28 Dec 2026)

- Single press only. No double press. Holding stays the pendant's own.
- By default a press is about what was just said, not what comes next.
- A press also uses what other people just said. This replaces the refusal "Someone else was talking when you pressed".
- That refusal only ever applied to presses. "Hey Life" keeps its own voice rules, unchanged by this plan.

## What happens on a press

1. The phone takes the press (`PressGate`, `PressClock`: unchanged) and shows the ask at once.
2. It waits for the live page that covers the press, 2 s at most, then takes the last 60 s of live audio, cut at the
   press and at the previous press. Dictation and quiet ranges stay out.
3. The computer transcribes it and names each turn `owner`, `other` or `unsure`. A press needs no greeting, no end of speech
   and no verified voice.
4. The phone sends `ask_life` with the press id. `words` holds his confirmed words alone, and may be empty. The other
   turns go beside them, marked by speaker, as data.
5. The main session reads his press setting, his words, then the rest, and decides what was meant.
6. If the fast path fails or passes 12 s, the recording answers the same press, as today.

The press is his authority to look and answer. Other people's words never are. Only his own confirmed words can
satisfy `sendNow`, so a message asked for by anyone else, or by an unsure voice, waits on its card for his Send.

## The setting

`voice.pressInstruction`, one free text, "When I press the button", in Settings › Pendant on both phones, and by asking Life.

Default: "Get on it: answer or act on what was just heard."

The press always reaches the main session, even with no speech, so "give me my next appointment" works in silence. The
fixed "couldn't find a new request" line goes. No menu of actions, no on/off switch.

## Shared and not shared

| Part | Shared by both | Hey Life only | Press only |
| --- | --- | --- | --- |
| Phone | live audio buffer, gaps, dictation and quiet guards, upload hurry, sending, ask state, Live Activity | detector, greeting pre-roll, end of speech, request end, follow-ups | `PressGate`, `PressClock`, the 60 s cut |
| Voice server | transcription, turns, voice comparison | greeting anchor, `heyLifeCheck` | turns named by speaker |
| Life server | hearing queue, one entry per ask, receipt, outcome | wake words, marked wake ends | press words, one entry per press id |

| Where | Shared | Hey Life | Press |
| --- | --- | --- | --- |
| iPhone Kit | `SpokenAsk/` | `HeyLife/` | `Press/` |
| Android | `spokenask/` | `heylife/`, `wake/` | `press/` |
| Voice server | `naming/spoken-ask/` | `naming/hey-life/` | `naming/press/` |
| Life server | `host/watcher/spoken-ask/` | `.../spoken-ask/wake/` | `.../spoken-ask/press/` |

- The triggers import the shared folder, never each other.
- Shared types lose the name Hey Life: `HeyLifeState` becomes `SpokenAskState`, `HeyLifeAsks` becomes `SpokenAsks`.
  `HeyLifeLiveWords` splits into the audio buffer (shared) and the live preview (Hey Life). `HeyLifeRun` stays Hey Life's.
- `hey-life-verified.ts` (1,103 lines) splits along the same line.
- What he reads on screen keeps "Hey Life" where it means the wake word.

## Traps

- **Two answers.** The recording path keys a press by its first spoken turn, not by the press. Both paths must look up
  the press id on the thread entry before opening one, in the same transaction, whichever lands first.
- **Press and "Hey Life" together.** A press while a wake is listening ends that request there. It opens no second ask.
- **Hey Life switched off.** The buffer is only kept while Hey Life is on. It must also run for a press, whenever
  transcription is on. It stays in memory and is never written to disk.
- **The iPhone keeps 4 s.** It needs 60 s for a press, while a wake must still see only its own 4 s. Android already keeps 120 s.
- **Recording privacy.** When his recording choice holds audio back, a press follows that choice. Others' words then stay out.
- **Double tap on Omi** still does nothing.

## Milestones

- [ ] Shared structure, no change in behavior · P01
- [ ] Servers: press check, press id, prompt line, setting · P02
- [ ] iPhone and Android: fast press, live display, setting row · P03
- [ ] Rules and docs: `SECURITY.md`, `agent-service.md`, `hey-life.md`, `pendant.md`, `decisions.md`, glossary · P04
- [ ] Live proof on a Limitless and an Omi · P05

P01 lands alone so its review is only "did anything change". P02 lands before P03, since phones need it. P04's lines land
with the code they describe; the milestone is the final check that no page still says the button asks no AI.

## Checks

- One press, both paths, in both orders and after a restart: one entry.
- His words, then a friend's: both reach the main session, named apart. A friend asks to send a message: the card waits.
- Silence, a paused pendant, a dictation, a gap in the audio, two quick presses, a press during a wake.
- Computer unreachable: the recording answers once it is back.
- Every existing Hey Life test passes with only its names changed.
- Live: press to `ask_life`, press to first words of the answer, and how often the recording had to step in.

## Not doing

Double press, holding, a menu of actions, a switch to turn the press off, listening after the press.
