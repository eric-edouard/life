# Instant Hey Life: a wake heard on the phone and an urgent lane for its words [BLOCKED]

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/instant-replay
Thread: T3 Runtime Integration for Life
PRs: none yet

Step 1 of three. It starts after [Hey Life reliable](2026-12-19-hey-life-reliable.md): a fast path on a chain
that drops asks only fails faster.

## Goal

The owner's words of 19 Dec 2026: a near-instant "hey Life" trigger; "2 seconds is definitely fine"; its words go
through "an urgent pipeline like it is right now for the dictation", to Microsoft MAI on OpenRouter "if need be",
"so that everything comes back even faster". His limits: no crushed memory or CPU, no battery cost he notices, and
the phone app must keep never being killed by iOS.

Observable success:

- He hears back within 2 s of saying "hey Life" that Life is listening.
- The ask is registered within 5 s of the end of his request, median, on a locked phone.
- A day of normal wear shows no iOS kill, no recording gap and no battery change he would notice.

## Where the time goes today

One timed ask: the last audio reached the phone 1.75 s after speech ended, registration took 39 s, the answer push
74 s. The waits are the voice server's 30 s of quiet (`RECORDING_ENDS_ON_SILENCE_AFTER`), the watcher's own
(`host/watcher/hearing-queue.ts`), and up to 40 s for the speaker's name (`NAMING_MS`).
The research of 16 Dec 2026 is in `docs/voice/research/hey-life.md`.

## Approach

**Hear the wake on the phone, in audio it already has.** The phone receives the Pendant's 16 kHz pages about 1 s
behind his voice. A bounded observer runs a keyword detector on each new page after it is stored. No extra
microphone, no always-on audio session. Detection work is dropped before it can delay storage or the ACK.

**No training on his voice.** First candidate: sherpa-onnx keyword spotting, which takes the phrase as text.
Enrollment only if a measured failure calls for it.

**A wake mark, then the voice server's own cut.** The phone posts one wake mark when it hears the phrase, as it
posts a press today. The voice server closes a marked block on a short pause, by its own signal, instead of 30 s
of quiet. The phone times nothing, and Life adds no timing rule ("Hearing a conversation"). One intake, one ask for
a wake the transcript also finds (dedup by ref).

**The transcript confirms the wake.** The clip must hold the wake pattern or nothing happens. A false candidate
costs one wasted urgent transcription, never an ask. With MAI, that clip leaves the Mac too, which is why I02's
false-candidate count matters.

**An urgent lane for those words.** The cut clip goes to MAI at once, by his ruling below, and its speaker check
runs on the Mac ahead of background voice work.

**The Mac stays in the path.** The main session, memory and the speaker check live there. What goes is the waiting.

**A wake mark carries no authority.** The detector knows the phrase, not the speaker. The voice server's speaker
check runs on the clip before Life acts. An unsure voice is refused (his ruling of 19 Dec 2026, step 0).

## Milestones

- [x] Offline replay · I01. Run the detector on the Mac over a copy of stored Pendant audio. Count wakes the
  transcript confirms that it misses, and false candidates per hour. Report hours and counts. No phone work.
- [ ] Gate one · I02. Set the bar from I01's counts, with the owner. Missed wakes fall back to today's slow path, so
  recall decides how often it is instant. False candidates decide the cost and whether I07 is possible at all.
  Below the bar, try the next candidate in the research table or stop.
- [ ] Shadow on the phone · I03. The detector runs on live pages and only logs: candidates, CPU per page, memory,
  thermal state, recording gaps. No ask, no notification. One week, Low Power Mode included.
- [ ] Gate two · I04. Go on only with no iOS kill, no recording gap and no battery change beyond noise against the
  week before.
- [ ] Wake mark · I05. The phone posts it. The voice server cuts a marked block on a short pause and the ask is
  taken through the existing intake. The chain test of step 0 gains this case.
- [ ] Urgent transcription · I06. The clip goes to MAI and its speaker check jumps the voice server's queue.
  Take clean samples for the wake first on the next free slot. Recheck on later clean evidence from the
  same speaker. Keep thresholds unchanged. Compare the share named within 10 s and 40 s of transcription
  against [R05a](2026-12-19-hey-life-reliable.md), with bystander negative controls.
  Measure registration time and time to a confirmed speaker on a locked phone, and count his own asks wrongly
  refused. MAI unreachable: the clip is transcribed on the Mac, never sent anywhere else.
- [ ] Listening cue · I07. A buzz or a notification at detection, replaced by the receipt. Only if false
  candidates stayed rare in I03: a false buzz is worse than none.
- [ ] Docs and names · I08. `docs/glossary.md` (wake mark), `docs/voice/`,
  `apps/voice-server/openapi.json`.

## I01 offline replay, 19 Dec 2026

**28 of 47 exact-name greetings detected, 19 missed.** Both misheard variants were missed.
That is 28 of 49 occurrences in 47 matching turns across 45 recordings (1.39 h). One additional
candidate in these recordings had no matching transcript wake. These are transcript matches across
all speakers. They cannot establish who spoke, intent or how often a real request would be lost.

**2 unmatched candidates in 6.02 h, or 0.33 per prepared audio hour.** This separate random
sample of 385 recordings contained no transcript wakes. Count unmatched detections as potential
false uploads. The transcript can miss speech too. Two events give a rough estimate only.
Total coverage was 7.41 h across 430 recordings, none skipped.

**Method.** On the Mac, use a SQLite backup and local copies of prepared Pendant audio. Exclude imports
and recordings with kept audio overlapping quiet ranges. Include every eligible matching recording.
Separately sort eligible recordings by capture start and id, shuffle (Python 3.12, seed 19) and take whole
recordings until at least 6 h. No overlap between samples. No audio left the Mac.

Use [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html) 2.0.4,
English GigaSpeech 3.3M (2024-01-01, full precision). The [upstream model card](https://huggingface.co/ipsilondev/sherpa-onnx-kws-zipformer/blob/main/UPSTREAM_en_README.md)
declares Apache 2.0. Use the model's BPE for the greeting, default score 1 and threshold 0.25,
one stream per recording, 100 ms chunks and 1 s of trailing silence. Match each detection once by
elapsed audio time within 2 s of the first word mapped to prepared audio. A 3 s window gives the same
counts. Silence is trimmed, so these hours cannot predict false alarms per hour of wear.

**Before sending clips.** A second check on the phone would need to reject unrelated speech and
near matches before upload, including bystanders. A bystander saying the actual greeting can pass
both phrase checks. Local speaker confirmation after upload protects against action only.

## Decisions

- **Measure before shipping anything to the phone** (19 Dec 2026): his app has never been killed by iOS. The
  replay costs the phone nothing, and shadow mode proves the cost before any ask depends on it.
- **Reuse the press path's plumbing** (mark, proof flush, intake), not a second intake.
- **The owner's ruling of 19 Dec 2026: the urgent clip always goes to MAI.** Asked "may the short clip after the
  wake word go to Microsoft MAI on OpenRouter for transcription? The clip can include people near you", he picked
  "Always MAI". It goes through the voice server with zero retention, as remote dictation does. This widens the
  dictation-only grant for the wake clip alone, never for the rest of the Pendant's audio. Its `SECURITY.md` line,
  the line at the code and its off switch land in the PR that sends the first clip (I06).
- **The speaker check stays local and stays the authority.** His ruling of 19 Dec 2026 on an unsure voice: "It
  should refuse, but also we just gotta make sure that it's 100% reliable, that it's know it's me and it's fast".
  MAI gives the words. The voice server says whose they are, on the same clip, at the same priority.
- **Not chosen: MAI straight from the phone.** It puts the OpenRouter key on the phone and saves a few
  milliseconds. The ask reaches the Mac anyway.

## Unverified

- The detector's package size, CPU and memory on his phone.
- Whether a local notification can be replaced by the server's receipt (I07).
- How short a pause the voice server can cut on without clipping a slow request (`docs/voice/research/pendant-vad.md`).
- Android and the Omi: not in this plan. The Windows host is untouched: the change is the phone and the voice server.

## Next safe action

I02 awaits the owner's bar for missed greetings and potential false uploads. No phone work yet.
