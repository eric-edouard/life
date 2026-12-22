# Hey Life, listening and acting in tandem [GROUNDWORK]

Created: 2026-12-22
Goal: Life starts as soon as a request is clear, keeps listening, steers the same conversation when he adds to it, and
stops when he turns to someone else. Nothing is built from this page until its order is agreed.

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
| Hands-free send after that cut | 1 sent, 39 skipped |
| End of speech to the ask reaching Life, from the recording | 14.6 s median, 4 to 52 s |
| Ask to the main session's first output | 3.8 s within 2 min of the last turn, 8.3 s otherwise |
| End of speech to the answer, from the recording | 32 s median, 15 to 76 s |

Skips: `no_verdict` 16 (all before the reasons were split in #4578), `quiet_drop` 5, packet gap 5 (two of 82 ms),
`words_outside_turns` 4, `no_wake` 3, `language` 3, `request_failed`, `held` and `cancelled` 1 each.
Smart Turn ended none of the 31 logged turns and answered in 2. In 26 of 31 no end of speech was logged.

## What exists

1. Wake: on the phone. Opens the ask, the Live Activity and the composer.
2. Live words: the pendant's audio since the wake, heard by the Mac's Parakeet about once a second. Display only.
3. End of speech: quiet alone (1.6 s, or 1 s with Smart Turn). Meaning is never read.
4. Voice check: once, after the end, over the whole audio. It must finish in 4 s or nothing is sent.
5. Recording: uploaded, cut, transcribed and named separately. Today's main path. Later turns within 15 s join.
6. Main session: one conversation. An ask during a running turn steers it. The thread can stay warm between turns.

## Gaps

- G1 The fast path almost never completes, so the slow recording answers.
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

1. Trust the fast path: explain and fix `quiet_drop`, short packet gaps and the split voice checks. Every wake logs one
   ending. Land the relaunch resume. Measure on real wakes.
2. Listener with `over` only, closing the ask on both sides. The voice check covers only the request.
3. Tandem: voice check while he speaks, load the conversation at the wake, find why later starts are slower.
4. `ready`: start early, steer later lines, hold outgoing acts until closed.

Each step is live before the next. Goal for the end: first output within about 5 s of the end of the request (an
estimate from the parts above, not a measurement), and a stated reason for every wake.

## Evidence for the listener

Rough live words of 9 replayed real wakes, 138 calls, `last line` prompt: median 0.9 s, p90 1.1 s. It found the change
of topic; single false cuts were reversed by the next check, so `over` needs two in a row. `ready` is untested.
