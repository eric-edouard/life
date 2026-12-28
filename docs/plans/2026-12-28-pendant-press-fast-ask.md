# A pendant press asks Life as fast as "Hey Life" [IN PROGRESS]

Created: 2026-12-28
Updated: 2026-12-28 (three reviews; passed with one change, made here)
Branch: t3/omi-onepress-button-behavior
PRs: #6346 (P01), #6354, #6357 (P02), #6377 (P03, P04)

## Goal

He presses the pendant once and Life gets on it: it answers or acts on what was just heard, through the same fast path
as "Hey Life". What a press does is his to set. Limitless and Omi, iPhone and Android.

Done when, on a real pendant of each kind:

- the main session has the press within 5 s at the median, counted from the press over every accepted press, the ones
  the recording had to answer included (on the live host the four presses so far took 33 s to an hour);
- one press gives exactly one entry and one answer, whichever path wins, across a restart;
- a changed setting changes what the next press does.

## His decisions (28 Dec 2026)

- Single press only. No double press. Holding stays the pendant's own.
- By default a press is about what was just said, not what comes next.
- A press also uses what other people just said. This replaces the refusal "Someone else was talking when you pressed".
- "Hey Life" keeps its own voice rules, unchanged by this plan.

## What happens on a press

1. The phone takes the press, gives it one id (`ShortPress.id`, as today) and shows the ask at once. A press within 1 s
   of an accepted one is the same press: no new id, on either path. Longer would drop a correction said between two presses.
2. It warms the check, waits only until the live audio covers the press (2 s at most), then sends the last 30 s, cut at
   the press and at the previous press.
3. The computer transcribes it and names each turn `owner`, `other` or `unsure`. No greeting, end of speech or verified
   voice is needed.
4. The phone sends `ask_life` with `press: { id, at, turns: [{ who, text }] }`. `turns` may be empty.
5. The main session gets his press setting, the turns by speaker as data, and the recording's ref, so it can read further
   back itself. It decides what was meant.
6. If the check fails, the computer can't be reached or sound was lost inside the clip (a skipped page), the recording
   answers the same press, as today.

## One press, one answer

- Both paths ask under one key: the ledger ask id of the ref `press:<id>` (`askIdOf`). The recording stops keying a press
  by its first spoken turn. `thread_entry.ask_key` is already unique: whoever opens the entry first owns the press.
- The recording still writes its ledger ask and its marks. The spoken intake then finds the entry. Its words may differ
  from the live ones, so a press is compared by its key, never by its words (`storedAnswerOf`):
  - answered, or claimed by a turn: that outcome stands, and nothing runs again;
  - opened but never claimed (a crash in between): the press that arrives runs on that entry with its own turns and words, in one
    transaction. Nothing had been answered. A hold already on the entry stays.
- A crash after the entry opens and before the press is marked handled replays to the same key.
- The repeat rule moves to the phone, before an id exists. Any press that reached the host gets its own outcome.
- **A press while "Hey Life" is listening** belongs to that wake. The phone decides before anything is queued: it saves the
  press on disk under the wake and ends the request there. Once the wake's ask is accepted or left to the recording, the press is
  dropped. If it turns out nobody said "Hey Life", the press goes out as a normal one, with its own id and time. After a restart
  the saved press keeps waiting under its wake until the thread shows how that wake ended (every marked wake ends with an
  entry): asked, it is dropped; not a wake, it goes out. It never goes out while the wake is undecided.
- Presses already stored keep their handled mark. No migration, no new column.

## What the main session is allowed to do

- `press` is a phone-only input (his paired phone's token). It goes with a key and `screen` alone, never with `words`,
  `wakeStart`, `siri`, `tap`, `stop` or files. It makes the request an ask by itself (`isAskOf`).
- The entry's words are his `owner` turns, or empty. The other turns are shown as data and can never be quoted as his. It
  counts as spoken.
- With no words of his, the turn holds his press setting the way it holds words he only tapped (`isTap`): it says what
  to do, and approves no send and no deletion. It is never stored as the entry's words, so no later turn can quote it.
- **Sends reuse the hold that exists.** `isPartlyUnconfirmed` is set, by the host and never by the phone, unless every
  turn is `owner` and there is at least one. Today it is stored only with a wake: it is stored with the entry
  itself instead, in the same transaction, on both paths. A held ask's message waits on its card for his Send (`sendHoldOf`).
  So the setting's text can never send, nor can a friend's words, nor an unsure voice.
- The recording sets the same mark by the same rule. This tightens one case: today a voice not named yet can send at once
  after a press (from his 19 Dec ruling that such a press is his). It stays his ask; its message now waits for his Send.
- A quote that matches none of his words fails `sendNow` before a card exists. For a press the refusal says to
  ask the ordinary card instead, so the message still reaches him.
- Steered into a running turn, a press keeps its own words, key and mark, as any ask does.

| Heard | His words | Message |
| --- | --- | --- |
| Him alone, confirmed | those turns | sent on his ask, as with "Hey Life" |
| Him, then someone else, or the reverse | his turns | waits for his Send |
| Unsure, too short or overlapping | his confirmed turns, else the setting | waits |
| Someone else alone | the setting | waits |
| Nothing | the setting | waits |
| The recording, voice not named | the setting | waits |

Typed, tapped, Siri, "Hey Life" and follow-ups change in nothing.

## The setting

`voice.pressInstruction`, one free text, "When I press the button", in Settings › Pendant on both phones, and by asking
Life. Default: "Get on it: answer or act on what was just heard."

The host reads it when it opens the entry, so an offline press uses the setting as it is when it arrives. The press always reaches the main session, even in
silence, so "give me my next appointment" works. The fixed "couldn't find a new request" line goes. No menu of actions, no switch.

## Privacy

- **Keeping audio is apart from detecting "Hey Life".** The buffer runs while a pendant records and transcription is on,
  whether Hey Life is on or not. In memory only, never on disk. The wake still sees only its own 4 s.
- It is emptied when transcription goes off, on pause, on unpairing and when the pendant changes.
- Quiet ranges, dictation and gaps are taken out when the clip is cut, and checked again just before it is sent. The voice
  server checks them again before it transcribes. A guard that can't be read sends nothing: the recording answers.
- A packet that crosses the press is left out.
- The recording choice in force when the words were said applies on both paths, the strictest one in the clip. Where it
  keeps others' words out, they stay out. His own choice (everything) changes nothing for him.
- The clip's speech is recognized on the computer, as for "Hey Life". Nothing new leaves it.
- **Lock Screen and Live Activity show fixed words for a press** ("On it"), then the answer as for any ask. The
  entry's key says it is a press (`activityAskOf`). Never the words heard: they may be a friend's, and that text passes through the relay and Apple in plain text.

## Speed

Measured on the live host's records: warming takes 33 ms at the median and 439 ms at p90. Checks of 6 to 15 s of audio
took 0.8 to 2.9 s. One 108 s clip took 8.6 s. So 60 s would likely miss the goal and 30 s should fit. Page arrival
adds 0.9 s at the median on a Limitless and about 0.5 s on an Omi.

Timed in P02 on the host's speech service, made-up clips of two voices, transcribed and one sample per voice compared:

| Clip | Host busy (load 8 to 17) | After 5 idle minutes | Host overloaded (load 31 to 35) |
| --- | --- | --- | --- |
| 15 s | 0.8 to 2.5 s | | |
| 30 s | 1.1 to 1.6 s, once 3.0 s | 1.9 s, once 13 s | 18 to 39 s |
| 60 s | 1.4 to 2.2 s | | |

**The clip is 30 s.** Every turn compared instead of one sample per voice adds 1 to 3 s, so it is one sample per voice.
Loading models that went idle takes 0.2 to 0.4 s. What breaks the goal is other work on the host at the same priority, not
the clip's length: such work must give way to the speech service. No timeout promises an answer from the recording.

## Shared and not shared

| Part | Shared by both | Hey Life only | Press only |
| --- | --- | --- | --- |
| Phone | live audio, gaps, quiet and dictation guards, upload hurry, sending, ask state, Live Activity | detector, greeting pre-roll, end of speech, follow-ups | the press and its clock, the clip's cut |
| Voice server | hearing a clip, turns, voice comparison, warming | greeting anchor, `heyLifeCheck`, his words after it | turns named by speaker |
| Life server | hearing queue, one entry per ask, receipt, outcome | wake words, marked wake ends | press words, press key |

The existing layers stay (audio in `AudioPipeline`, state in `LifeThreadState`, screens in `Glance`, hardware in
`Capture`). Inside each, a folder says whose the code is:

| Where | Shared | Hey Life | Press |
| --- | --- | --- | --- |
| iPhone Kit, in each layer | `SpokenAsk/` | `HeyLife/` | `Press/` |
| Android | `spokenask/` | `heylife/`, `wake/` | `press/` |
| Voice server | `naming/spoken-ask/` | `naming/hey-life/` | `naming/press/` |
| Life server | `host/watcher/spoken-ask/` | `.../spoken-ask/wake/` | `.../spoken-ask/press/` |

The two triggers import the shared folder, never each other. A `Press/` folder appears with its first file.

## P01: the split, nothing else changes

- Voice server: `hey-life-verified.ts` (1,103 lines) splits into hearing a clip, warming and voice comparison (shared) and
  the greeting anchor and his words after it (Hey Life). Its exports to `routes/` keep their names, but for warming (`warmVoiceCheck`), now shared.
- Life server: the watcher files and their tests move to the folders above. What `hear-press.ts` and
  `hear-wake-words.ts` take from each other moves to the shared folder.
- iPhone: `HeyLifeLiveWords` splits into the live audio (shared) and the live preview (Hey Life). `HeyLifeState` becomes
  `SpokenAskState` and `HeyLifeAsks` becomes `SpokenAsks`, names only: their wake intervals and follow-ups stay as they are. `HeyLifeRun` stays Hey Life's.
- Android: the same split of `HeyLifeAudioController` and `HeyLifeState`.
- Every path named in a rule, doc or gate follows its file.
- **Kept byte for byte:** stored and sent names (`.heyLife(state:)` and its cases, wake ids, wire fields, `hey_life.*`
  events, `hey-life-pending-cancels.json`, notification categories, stored settings), every prompt and every word on screen.
- Tests change only their names, imports and paths. A test whose expectation must change means the split is wrong.

## Milestones

- [x] Shared structure, no change in behavior · P01
- [x] Servers: clip timing first, then press check, press key, mark, prompt line, setting · P02
- [x] iPhone and Android: fast press, live display, setting row · P03
- [x] Rules and docs: `SECURITY.md`, `agent-service.md`, `hey-life.md`, `pendant.md`, `decisions.md`, glossary · P04
- [ ] Live proof on a Limitless and an Omi · P05

P01 lands alone, so its review asks only "did anything change". P02 lands before P03, since phones need it. P04's lines
land with the code they describe; the milestone checks that no page still says the button asks no AI.

## Checks

- The hardest case first: a press with two speakers steered into a running turn, then a restart, then a recording whose
  transcript differs. One entry, one answer, the message on its card.
- Each row of the table above, alone and steered, plus the same quote in two asks, in both orders.
- The setting "delete what I just said" and a silent press: no deletion and no send, then nor on the next ask or after a restart.
- Both paths in both orders; a crash between the entry and the handled mark; two presses 4 s apart; a press during a wake.
- Pause, unpair, transcription off, dictation, a quiet range added after the cut, an unreadable guard, a gap.
- The Live Activity payload of a press holds none of the words heard.
- Computer unreachable: the recording answers once it is back.
- Live: a press with no entry counts as a miss, never left out. Press to entry and press to first words of the answer, for every press, and how often the recording stepped in.

## Not doing

Double press, holding, a menu of actions, a switch to turn the press off, listening after the press.
