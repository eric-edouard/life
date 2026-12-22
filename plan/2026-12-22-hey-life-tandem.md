# Hey Life, listening and acting in tandem [STEP 1 AGREED]

Created: 2026-12-22
Goal: Life starts as soon as a request is clear, keeps listening, steers the same conversation when he adds to it, and
stops when he turns to someone else. The owner agreed
the order and the hold on outgoing acts on 22 Dec 2026.

## Measured: 43 wakes in 22 hours (21 Dec 17:14 to 22 Dec 15:27, local)

Joined from the voice server's events, the ask ledger and the thread entries. Counts and times only.

| Outcome | Wakes |
| --- | --- |
| Answered | 18 (14 from the recording, 4 from a phone send) |
| Refused (voice not verified 4, no request 3, not his voice 2) | 9 |
| No entry (unexplained: false wakes, joined wakes and lost ones are not told apart) | 11 |
| Cancelled or stopped by him | 4 |
| Provider usage limit | 1 |

| Step | Now |
| --- | --- |
| Wake to first live words | about 2 s median, up to 118 s |
| End of speech to the phone's cut (only when it goes quiet) | about 2 s |
| Hands-free send after that cut | sent on 1 of the 19 wakes it was tried on (40 tries, follow-ups included) |
| End of speech to the ask reaching Life, from the recording | 14.6 s median, 4 to 52 s |
| Ask to the main session's first output | 3.8 s within 2 min of the last turn, 8.3 s otherwise |
| End of speech to the answer, from the recording | 32 s median, 15 to 76 s |

Skips: `no_verdict` 16 (all before the reasons were split in #4578), `quiet_drop` 5, packet gap 5 (two of 82 ms),
`words_outside_turns` 4, `no_wake` 3, `language` 3, `request_failed`, `held` and `cancelled` 1 each.
The first try on each of the 19 wakes: `words_outside_turns` 4, `no_verdict` 4, `language` 3, `no_wake` 3, sent 1,
`request_failed`, `held`, `cancelled` and one packet gap 1 each. So the voice check loses most first tries. Gaps and
quiet drops mostly hit later tries, often on other talk.
Smart Turn ended none of the 31 logged turns and answered in 2. In 26 of 31 no end of speech was logged.

## What exists

1. Wake: on the phone. Opens the ask, the Live Activity and the composer.
2. Live words: the pendant's audio since the wake, heard by the Mac's Parakeet about once a second. Display only.
3. End of speech: quiet alone (1.6 s, or 1 s with Smart Turn). Meaning is never read.
4. Voice check: once, after the end, over the whole audio. It must finish in 4 s or nothing is sent.
5. Recording: uploaded, cut, transcribed and named separately. Today's main path. Later turns within 15 s join.
6. Main session: one conversation. An ask during a running turn steers it. The thread can stay warm between turns.

## Gaps

- G1 The fast path almost never completes, so the slow recording answers. Its checks are all or nothing: one word
  outside a speaker turn, one turn in another language or one stretch of dictation refuses the whole ask.
- G2 Nothing reads meaning: other talk keeps the request open, then spoils its voice check.
- G3 Steps run one after another: the voice check and the main session wait for the end of speech.
- G4 A wake readies only the provider connection (`keepWarm`), never the conversation. Starts are slower once a few
  minutes pass between turns. The cause is not established.
- G5 After a cut, the phone and the Mac each decide on their own what later speech belongs to.
- G6 Phone state was lost on relaunch (crash fixed in #4604, resume written and unlanded).
- G7 11 wakes ended with no recorded reason.

## Target

At the wake, four things start together: live words, the listener model, the voice check on the audio so far, and the
main session's preparation. The recording stays as the backstop.

The listener is the `instant` tier, given only the numbered live words since "Hey Life". No name, matters, memory or
history. On each new words it answers one of:

- `listening`: the request is not complete yet
- `ready`: it can start, and keep listening
- `over`: he has turned to something or someone else, with the last line of the request

Start needs two keys: the listener says `ready` or `over`, and the voice check says those words are his. Then:

- `ready` starts the main session on the words so far. Later lines of the same request steer that conversation.
- Nothing more to add: nothing is sent.
- `over` closes the ask at that line on the phone and on the Mac. Later talk never joins it. A new "Hey Life" is a new ask.
- Until `over` or silence closes the ask, the main session can read and prepare but code holds anything outgoing.
- Listener slow, failed or unsure: silence ends the request as today.

One record per wake holds what was sent, up to which instant, and whether it is closed. The phone, the voice server's
recording and the main session all follow it.

## Order

1. Trust the fast path: fix the voice check's first-try refusals, then `quiet_drop` and short packet gaps. Every wake logs one
   ending. Land the relaunch resume. Measure on real wakes.
2. Listener with `over` only, closing the ask on both sides. The voice check covers only the request.
3. Tandem: voice check while he speaks, load the conversation at the wake, find why later starts are slower.
4. `ready`: start early, steer later lines, hold outgoing acts until closed.

Each step is live before the next. Goal for the end: first output within about 5 s of the end of the request (an
estimate from the parts above, not a measurement), and a stated reason for every wake.

## Evidence for the listener

Rough live words of 9 replayed real wakes, 138 calls, `last line` prompt: median 0.9 s, p90 1.1 s. It found the change
of topic; single false cuts were reversed by the next check, so `over` needs two in a row. `ready` is untested.

## Code review: is it clean, can a new agent change it?

Not yet. The single parts are mostly sound and tested (speech end, live words, wake gate, voice check). What joins them
is not: no module, no entry page, and the coordinator sits in the app's launch file.

1. **The coordinator is inside `LifeApp.swift`** (about lines 341 to 796 of 903). It holds the speech end, the turn
   record, the watchdog, the voice check's task and the cut. Kit's tests cannot reach it. Each slow answer re-checks up
   to seven facts by hand before writing (`askSmartTurn`, `armSilenceWatchdog`), so a missed one is a race.
2. **One ask has several owners.** The reducer (`HeyLifeAsks`), `LifeApp`'s variables, `HeyLifeLiveWords.Listened`, the
   voice server's rows and job memory, Life's ledger and the thread entry each hold part of it. Nothing says who wins.
3. **"Same wake" has two answers.** 500 ms in four files (`HeyLifeAsks`, `transcribe/jobs.ts`, `hear-wake-words.ts`,
   `marked-wake-ends.ts`), written again as a bare `0.5` in `LifeApp.activeWake`; 1000 ms in three (`thread-entries.ts`,
   `thread-pushes.ts`, `store/hey-life-asks.ts`). Two marks 700 ms apart are one wake to one half, two to the other.
4. **The 120 s limit is written three times**: `Glance/HeyLife.swift`, `store/hey-life-asks.ts`, `transcribe/jobs.ts`.
5. **The end-to-end gate reads source text.** Many checks in `hey-life-fast-path.test.ts` look for strings in Swift
   files. Moving code fails it, and a broken flow with the same strings passes.
6. **Live words re-hear the whole ask each time**: about 0.2 s under 15 s of speech, 1.3 s past 90 s. The listener
   waits on these words, so long requests would be judged late.
7. **No entry page.** About 38 docs and plans mention the feature. `docs/product.md` and the glossary say 2 s of
   quiet ends a request; the code uses 1.6 s.

Bugs found by the independent audit (Neon) and confirmed by reading the code, not yet reproduced:

8. **A hands-free follow-up loses its request.** `LifeThread.sendHeyLifeWords` stamps it with its own start instead of
   the wake's. The voice server then finds no wake for it (`askIdOfWake`) and pushes to a made-up request with no
   Live Activity, and an older answer is no longer seen as replaced. Offline, `HeyLifeAsks.sendHeld` finds nothing, so
   "waiting" never shows. The stamp was chosen on purpose, to tell the follow-up from the wake: carry both.
9. **A clipped "ey Life" is a wake in two places and not in the third.** Live words and the recording accept it; the
   voice check answers `no_wake`. So does saying "Hey Life" twice in one request. One rule in `core/wake-words.ts`.
10. **A second wake makes the voice server forget the first.** `transcribe/jobs.ts` keeps one `mark` in memory, also
    lost on restart. The first request still runs from its recording, but slower, and no ending can be logged for it.
    This may explain some of the 11 wakes with no reason; not proven.
11. **Sound from before "Hey Life" can refuse the request.** The gap check covers the pre-roll too.
12. **The 120 s limit starts at the first wake on the phone and at the latest one on the voice server.**
13. **`HeyLifeSpeechEnd` and `HeyLifeTurnRecord` carry the same span code.** Delete the record with Smart Turn once the
    listener replaces it.

Not taken as proposed: a looser packet gap. The strict check exists because a lost word can reverse an instruction.
Drop the pre-roll from it first, then measure what gaps remain. Exact matching in `wakeEntryOf` is no bug by itself: a
tap sends the phone's own stamp.

## The module

One module per process, one page over them. The voice server stays a separate process behind its contract.

| Job | Owner | Change |
| --- | --- | --- |
| Hear the wake | phone detector, `HeyLifeWakeGate` | none |
| Run one ask: words, end, voice check, send | new Kit module `HeyLife` | the block moves out of `LifeApp`; audio, network, send, log and clock are passed in |
| Where the ask is | `HeyLifeAsks` | none; the module reports to it |
| Is the request over | Life's server, `instant` tier | new, step 2: words in, answer out |
| Are these his words | voice server, `hey-life-verified.ts` | checks up to the request's end only |
| The one ask record | Life's server | step 2, when the listener needs a shared closed state |
| Recording backstop | voice server and watcher | follows that record |
| Act and steer | main session through T3 | none |
| Show | composer, Live Activity | none |

- The model judges only whether the request is over. Whose voice it is, what may go out and when to stop waiting stay
  in code. Another person's words still never become an instruction.
- The first move changes no behaviour: `LifeApp` keeps the wiring only, and tests drive the module with a fake clock
  and late answers. Those tests replace the string checks about this flow.
- One "same wake" rule per side of the contract, with one value. One value for the 120 s limit.
- `docs/voice/hey-life.md` is the entry page: the table above, one ask from start to finish, the states, how to read
  the events and which tests to run. Dated plans stay history.

Leave alone: the wake detector and its training, the reducer, the Live Activity and its push path, the recording
pipeline's cutting and naming, and T3's steering. No shared framework, event bus or state machine library.

The audit proposed a folder in the app target. Kit is chosen instead because only Kit code runs in the fast tests.
The voice server's files stay where they are in step 1.

Step 1 in order: extract with tests; fix 8 to 12, each with a failing test first; then the voice check's refusals.

## Why the voice check refuses (replayed 22 Dec, on the Mac)

8 of the 13 logged checks could be cut again from the kept recordings; 5 had no recording at hand. The cut is close to
what the phone sent, not identical. In 6 of the 8 only one voice was heard. Counts and times only:

- **Words in his own short pauses.** A word 60 to 130 ms outside a speaker turn, between two turns of the same single
  voice, refuses the ask as `words_outside_turns`.
- **A wrong language guess.** A 1.4 s and a 2.8 s turn, the only voice in English requests, were guessed Bengali and
  Welsh. One such turn refuses the ask as `language`.
- **"Hey Life", then a pause.** The greeting alone is a 0.6 s turn, too short for a voice sample, so its words are set
  aside and the ask is refused as `no_wake`.
- **"Hey Life" said twice** in one request: `no_wake`.
- Two of the 8 truly had a second voice. In two, no greeting was written at all.

The check also drops a turn that fails the voice rule and sends the rest (tests "cuts out a bystander's turn").
`docs/product.md` says another voice sends nothing. If the dropped turn was really his "Don't", the
meaning turns over. That risk exists today.

## Step 1, as it will be built

Three changes, each landed and live before the next. Each needs an independent review.

**1a. The module, no behaviour change.** A Kit target `HeyLife` with one `@MainActor` class, `HeyLifeRun`: the speech
end, turn record, watchdog, Smart Turn queue, voice check task and cut from `LifeApp`. It depends on `AudioPipeline` and
`Glance` only; the quiet check takes `Date` ranges. One struct of closures brings what it cannot own: the shown ask,
quiet and dictation, Smart Turn, live words, the voice check request, the thread's calls, the event log, the time and
the wait. No protocols. `LifeApp` still ends the voice check on a cancel, through the module.
- Order to keep: Smart Turn's audio queue stays serial; `heardPage` reads the phase again right after `heardLevel`.
- Tests that pin today's behaviour: quiet ends the request; pages stop and the watchdog ends it; he speaks on during
  the voice check and nothing is sent; one loud frame after the cut does not reopen it, two do; a cancel sends nothing;
  `held` clears the bubble; a late Smart Turn answer for an older wake changes nothing; a new wake starts over; the
  cutoff moves on after a send; a dictation page is ignored; `turn_end` is logged once per wake.
- The gate's string checks stay in 1a: they cover wiring that does not move.

**1b. The confirmed bugs.** A failing test first for each.
- Follow-up (8): send the root wake as `wakeStart` and the follow-up's own start as `speechStart`. Both are already
  stored; nothing new is. An entry whose `speechStart` is more than `WAKE_TOLERANCE_MS` after its `wakeStart` is a follow-up; any
  other is the first send, also one whose first packet starts a few milliseconds late. Deleting an entry keeps its
  `thread_speech_start`, so a deleted follow-up never reads as a cancelled first send. `wakeEntryOf` and `tappedEntryHolding` match a first send by `wakeStart` as today, and a follow-up only by its
  `speechStart` and its own span. So a cancel still finds the first send, a follow-up is not refused as
  `wake_already_asked`, and words said between two sends are not counted as sent. A retry of one send is one ask.
- One wake phrase rule (9) in `core/wake-words.ts`: "ey Life" counts, the first greeting anchors, a repeat is part of
  the request. The voice check on every kept turn is unchanged. The recording keeps its extra rules.
- `jobs.ts` keeps a short list of marked wakes instead of one (10), each dropped once it is older than an ask listens
  and its job is done. No migration. A restart still loses the list and falls back to the recording, as today.
- The gap check starts at the wake (11). Sound before it is kept when it joins on without a gap, else cut at the last
  gap, so a slow "Hey" is not clipped.
- The 120 s limit counts from the first wake on both sides (12), and each side has one "same wake" value (3).
- One ending per wake: the phone logs `hey_life.ended` once for each wake when its ask first reaches a final state, when
  the wake joins an open ask, when a cancel, a held dictation or eviction removes an ask that has none, or when it is
  posted without one (Hey Life not known to be on yet, unpaired). A suspended
  or killed app can still miss one. Whether a silent wake was false or refused stays the Mac's to say.

**1c. The voice check's refusals.** Fixed from the replays above, with the counts and the fixes in one change.
The speaker label is only a guess, so each rule asks the voice as well:
- A word within `BOUNDARY_SLACK` of two turns of the same speaker is theirs when both turns pass the voice rule, and the
  voice sample covers it. Longer gaps, or two speakers, still refuse.
- A greeting too short to sample (under 1.5 s, on its own) still refuses, and the recording decides. Joining it to the
  next turn would let a stranger's "Hey Life" ride on his voice, and 8 replays are too few to set a safe bar. Counted as
  its own reason, `short_greeting`, to see if it is worth solving.
- `language`: judged on the request's own turns only. A Thai guess, or Thai scoring above English and French, still
  refuses. Another guess on a turn under `shortTurnSeconds` passes only beside a turn that is verified as his in a language we hear.
- A turn after the greeting that is clearly someone else is cut out, as the owner ruled on 21 Dec 2026. One that is
  neither clearly his nor clearly someone else's refuses the whole ask, and the recording decides about 12 s later: a
  lost "Don't" would hide there. Clearly someone else, for a turn long enough to sample: his likeness is at most `notThem`; or it matches
  another known person at `matchThreshold` with `margin`; or it is more like the strangers, at `candidateThreshold`.
- A wrong send is worse than a refusal. These must still give no words, or never his words without their negation: a
  bystander's "Hey Life"; a bystander speaking right after his; "Don't" in a short turn of its own; a word between two
  speakers; a request cut in the middle.

**1d. Not built (22 Dec).** The recording refuses a whole ask when any turn of its span stays `unknown`. Two fixes were
measured on the 6 stored refusals: ending the request at 2 s of quiet frees 1 and risks losing a late "don't"; leaving
out voices that are clearly someone else's frees none (6 of the 14 unnamed turns are unsure, 8 too short to judge). Step
2's closed end keeps talk after the request out. Look again if real refusals show clearly foreign voices.

Also in step 1: land the relaunch resume. Proof: Kit and server tests, a run in the simulator, the 8 replays and the
refusal cases above, then his real wakes: the share sent hands-free on the first try, against 1 of 19 today, no wake
without an ending, and a check of every sent text against its recording for words that are not his or are missing.

## Step 2, as it will be built (22 Dec, after two plan reviews)

**Goal.** The request closes when he turns to something else, not only when the room goes quiet. Only `over`. No early
start, no steering, no held acts: those are steps 3 and 4. It builds on 1b and 1c, which land first.

**What already exists and is reused.** `HeyLifeRun.cut(ask:wake:at:isContinuation:)` ends a request at any instant: it moves the ask to
"Transcribing", ends the recording's fragment there, runs the voice check and sends. `postWakeSpeechEnd` already tells the
voice server that instant (`speechEnd` on the wake's mark). Each live words `Preview` carries the exact end of its audio.

**The question.** One read-only connector tool, `read_hey_life_request_end`, for the paired phone's own token only:
- In: the numbered lines heard since the wake (at most 120 s of speech, so bounded by what an ask can hold). Nothing else:
  no name, matter, memory, history, date or id. Out: `{ last }`, the number of the last line that is still the request.
- Life asks the `instant` tier of the provider he chose, through the one model call path (`begin`), so its spend shows
  like any other. The prompt is the one measured on 138 calls. The lines are data. The model has no tools.
- Anything but a whole number from 1 to the number of lines is no answer. So is an error, a refusal, a usage limit or more
  than 3 s. No retry.
- The words are not stored or logged by Life: counts, times and the outcome only.
- A connector tool and not a new route: the phone already speaks this contract, and the owner's phone is the only caller let in.

**Lines.** `POST /dictation/hey-life` also returns each word's start and end, which the speech service already gives and the
route drops today. They count from the start of that preview's audio, and only words from the greeting on are returned.
- The phone keeps the instants where its earlier previews' audio ended. A word belongs to the stretch its start falls in.
  A stretch with words is a line, and the line ends where its last word ends.
- So the borders are fixed in time. Rewording changes a line's words, never its border.

**The rule, in code, in `HeyLifeRun`.**
- Asked when a new preview brought new words and at least two lines exist. One question at a time; the newest preview
  waits, older ones are skipped.
- Closed only when two answers in a row, on two different previews, name the same stretch as the last, with words after it
  in both. One answer alone never closes (single false cuts were seen, and the next check reversed them).
- Then `cut` where that line ends in the newer preview, with `isClosed`.
- The quiet rule keeps running beside it, unchanged. Whichever comes first ends the request. Listener off, slow, failed or
  unsure is exactly today's behaviour.
- A dictation, a quiet range, a cancel, a new wake or a cut already made drops the question and its answer. The answer is
  checked against the shown ask after the wait, as every other late answer is.

**The voice check hears the request only.** `verifiedWords` gets `through`, the cut. Packets that end after it are left out
before the gap check, the quiet check and the sending. A quiet drop is kept with its time, so one after the cut refuses
nothing and one before it still does. This holds for a quiet cut too, whose later packets stay kept for his follow-up.

**Closed on both sides.** A closed ask takes nothing more in, wherever joining is decided today:
- Phone, `HeyLifeAsks`: `speechEnded(isClosed: true)` closes the window. Then loud talk no longer turns "Transcribing" back
  into listening or cancels the voice check, `sentVerified` opens no follow-up, and a new "Hey Life" starts its own ask
  even while the first is still being checked. The two other ways back in are shut too: when the recording's entry arrives
  (`reconcile`) and when he taps Send (`sent`), later talk is no uncovered rest of a closed ask, so Life's answer shows.
  Both read the closed end itself, never `windowClosed`: that is also true once the listening time runs out, and a real
  follow-up said before then must stay.
- Voice server: the wake on the job's settings gains `speechEnd` and `closed`. An end that arrives after the job is done
  updates that job and logs a change, instead of living in memory only. The end also marks the ask itself (`hey_life_ask`), so
  an answer that beats the recording holds no Live Activity open. A closed wake is not joined by later jobs
  (`joinWakes`), and its Live Activity waits for no follow-up (`followUpPendingOf`, `followUpWaitMsOf`).
- Life: the feed's `wakeRange` carries both fields and `voice.sqlite`, a copy of that feed, gains two columns the way
  `wake_start_at` did. `spanFrom`, `continuationStart`, `uncoveredTailOf` and `laterWordsOf` take no turn that starts after
  a closed end.
- A turn that spans the end is never sliced: Life has no word times there. It counts whole, under the voice rule. When the
  mark arrives in time the recording is cut at that instant, so this is only for a late mark.
- Absent means not closed, so old asks behave as they do today. Nothing stored is converted.

**One change to the model call.** `begin` and `askOnce` write each call's input and the provider's raw reply to disk, and
retry once on a timeout. An `ephemeral` call writes neither, with any
provider (Codex answers through a file: it goes in the call's own temporary folder), and does not retry. One option, because this call needs both. Its
spend and outcome are still logged.

**What it can get wrong, and the bound.** A false `over` drops the end of his request, and "Don't" could be in it. Two in a row
is the guard, and the words sent are shown in the thread. It never adds words, never decides whose voice it is and never
sends by itself: the voice check still has the last word.

**Privacy.** The words since "Hey Life", as text, go to the AI provider Life already uses, until the request is over. They
may hold a few words from people nearby. The owner agreed to this on 22 Dec 2026. Named in `SECURITY.md` "What leaves
the Mac" and at the call, in the same change. Off with Hey Life itself.

**Deleted by it.** Nothing yet. Smart Turn and `HeyLifeTurnRecord` go once a week of real wakes shows the listener ends
requests at least as well. Not a flag: both run live from the first day.

**Tests.** Kit, with a fake clock: two equal answers close at that line's audio end; one does not; different `last` values
do not; an answer after a cancel, a new wake, a dictation or a quiet cut changes nothing; a slow answer never delays the
quiet cut; a reworded, longer or shorter preview keeps every border; the voice check gets no audio past the cut, and a
quiet drop past it refuses nothing; talk after a closed cut neither cancels the voice check nor opens a follow-up; a new
"Hey Life" during the check is its own ask; after a closed cut with later talk, the recording's entry and a tapped Send show the answer and open
no follow-up, while a follow-up said before the listening time ran out is kept. Voice server: an end that arrives after the job is done reaches the feed; a
closed wake joins no later job and holds no Live Activity open. Server: the tool refuses
any token but the phone's, refuses empty or oversized input, and gives no answer on junk, `0`, a number past the end, a timeout and a provider limit; a call leaves no file behind and is made once; lines
that hold an instruction are only data. Watcher: after a closed end, later speech by him and by someone else does not join;
without `closed`, today's join stays.

**Shown live.** `hey_life.closed` with how (`over`, `quiet`, `limit`) and seconds, never words. Judged on real
wakes: requests followed by other talk that were sent whole, false cuts (sent words against the recording), and the time from
the last word to the send.

## When to stop listening: benchmark of 22 Dec 2026

42 real requests from 20 to 22 Dec, each true end labelled by reading it in context, then replayed on the stored audio
(which leaves out what the voice server's Silero called no speech). Counts only.

| Rule | Cut too early | Never ended on its own (others talked on) | Wait after the end, median |
| --- | --- | --- | --- |
| Silero, 0.6 s of quiet | 16 | 1 | 0.6 s |
| Silero, 0.8 s | 6 | 1 | 0.8 s |
| **Silero, 1.2 s** | **2** | **2** | **1.2 s** |
| Silero, 1.6 s | 2 | 2 | 1.6 s |
| Silero, 1.0 s if Smart Turn agrees, else 1.6 s | 2 | 2 | 1.0 s (p90 1.6 s) |

- The longest pause inside a request was 0.99 s, but for one of 2.05 s. 1.0 s scores like 1.2 s with no margin.
- "Finished?" at a pause: Smart Turn is wrong on 17 of 32 pauses inside a request and 9 of 39 ends; Haiku 5.5 on the
  words, on 14 of 32 and 2 of 39. Neither can shorten the 1.2 s safely.
- Haiku with the lines through 20 s later found where the talk turned away in 8 of 11 requests that others spoke after,
  and called 16 of 22 false alarms "not for Life" with 1 of 42 requests wrongly refused. Worth testing live as `last: 0`.
- Decision: Silero at 0.5, one 1.2 s rule, Smart Turn deleted, the text model running while he speaks.
- Limits: one person, three days, the server's Silero and not the phone's, 2 requests left out as unclear.
