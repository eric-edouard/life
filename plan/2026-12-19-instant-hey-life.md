# Instant Hey Life: a wake heard on the phone and an urgent lane for its words [IMPLEMENTING]

Created: 2026-12-19
Updated: 2026-12-19
Branch: t3/instant-speaker-priority
Thread: T3 Runtime Integration for Life
PRs: [I01](https://github.com/eric-edouard/life/pull/3728), [I01 follow-ups](https://github.com/eric-edouard/life/pull/3740), [I05a](https://github.com/eric-edouard/life/pull/3749)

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

**One detector at a time.** Wait for the small trained model before the phone trial. Keep a replaceable stream of
16 kHz samples. The later private model never travels with the app.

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
- [x] Interim decision · I02. Measurement only. Before activation, set the bar from I01's counts, with the owner. Missed wakes fall back to today's slow path, so
  recall decides how often it is instant. False candidates decide the cost and whether I07 is possible at all.
  Below the bar, try the next candidate in the research table or stop.
- [ ] Shadow on the phone · I03. Held for a smaller runtime (memory check below). The detector runs on live pages and only logs: candidates, CPU per page, memory,
  thermal state, recording gaps. No ask, no notification. One week, Low Power Mode included.
- [ ] Gate two · I04. Go on only with no iOS kill, no recording gap and no battery change beyond noise against the
  week before.
- [x] Server cut · I05a. Accept a device hint in synthetic tests only. A proven two-second pause
  after the marked fragment closes the block. The ordinary recording-complete signal stays unchanged.
- [ ] Wake mark · I05b. The phone posts it. The voice server cuts a marked block on a short pause and the ask is
  taken through the existing intake. The chain test of step 0 gains this case.
- [x] Server priority · I06a. A marked job goes next under the existing permissions. Its clean
  samples use the interactive queue. Later samples in the same conversation cause the normal
  matcher to check the wake again. Synthetic only, with unchanged thresholds.
- [ ] Isolated wake clip · I06b. The clip goes to MAI and its speaker check jumps the voice server's queue.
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

### I01 follow-up 1. Why greetings were missed

Replayed the same 49 occurrences on a fresh copy. The baseline reproduced all counts.
These comparisons overlap and describe the audio, without assigning a cause to each miss.

| Exact-name greeting | Missed (19) | Detected (28) |
| --- | ---: | ---: |
| Attributed to owner / other / unknown | 16 / 2 / 1 | 27 / 1 / 0 |
| Spans a cut in prepared audio | 0 | 0 |
| Within 200 ms of a cut or endpoint | 1 | 1 |
| Shorter than 400 ms | 8 | 9 |
| Quieter than −35 dBFS RMS | 1 | 0 |
| Crosses a page / contained / unknown | 3 / 1 / 15 | 4 / 2 / 22 |

Duration and level use the transcribed greeting's word interval. Median duration was 520 ms for
misses and 470 ms for hits, median level −24.8 and −22.8 dBFS respectively. The two variant misses
are separate. Page estimates use copied receipt timestamps corrected by the clock syncs. Most lack
coverage. Detection ran continuously across pages in each recording. The kept intervals show no
evidence of widespread cuts through the greeting, so there was no untrimmed replay. Speech lost
before transcription cannot be measured this way.

### I01 follow-up 2. Offline tuning only

The highest catch was 42/49 (86%) at boost 3 and threshold 0.01. It caught 39 of 43 exact-name
greetings attributed to the owner. The only variant it caught was attributed to another speaker.
Across both spellings it caught 39/44 owner-attributed greetings, 2/4 attributed to others and 1/1
unknown. These are attributions, not ground truth.

All settings used the same 45 wake recordings. Seven completed a separate 115 recordings without a wake
(2.03 prepared hours, first whole recordings past 2 h after the same shuffle on a newer backup).
One spelling uses the exact name. Two include the observed mishearing. Match within 2 s as in I01.
The random set differs from I01's 6.02 h. Zero observed in this short run cannot establish zero risk.

| Boost | Threshold | Spellings | Exact / 47 | Variant / 2 | Extra in wake set | Random count | Random per hour |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.25 | 1 | 28 | 0 | 1 | 0 | 0.00 |
| 1 | 0.1 | 1 | 34 | 0 | 1 | 0 | 0.00 |
| 2 | 0.25 | 1 | 22 | 0 | 1 | 0 | 0.00 |
| 2 | 0.1 | 1 | 32 | 0 | 1 | 0 | 0.00 |
| 2 | 0.1 | 2 | 32 | 0 | 1 | n/a | n/a |
| 3 | 0.05 | 2 | 39 | 1 | 4 | 1 | 0.49 |
| 1 | 0.025 | 2 | 36 | 0 | 1 | n/a | n/a |
| 1 | 0.005 | 2 | 36 | 0 | 1 | n/a | n/a |
| 0.5 | 0.025 | 2 | 32 | 0 | 1 | n/a | n/a |
| 3 | 0.01 | 2 | 41 | 1 | 4 | 1 | 0.49 |
| 4 | 0.01 | 2 | 40 | 1 | 11 | 11 | 5.43 |

The load guard stopped the random replay twice during builds. “n/a” excludes partial or unrun
controls. At boost 2 and threshold 0.1, adding a spelling changed neither catch count.

Keep the transcript fallback. Do not ship this detector alone. The most sensitive useful setting
still missed seven greetings and produced four unmatched candidates in the wake set and one in
the random set. A second local check would need to reject these before any upload. An actual
bystander greeting needs a speaker check to distinguish it.

### I01 follow-up 3. Training proposal only

42/49 is below 90%. Try one small [microWakeWord](https://github.com/OHF-Voice/micro-wake-word)
MixConv model. Training waits for both migration delivery and the overseer's go.

- Generate speech locally with [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M). Its code
  and published weights, microWakeWord, [TensorFlow](https://github.com/tensorflow/tensorflow),
  [micro features](https://github.com/rhasspy/pymicro-features) and [LiteRT](https://github.com/google-ai-edge/LiteRT)
  use Apache 2.0. Use bundled voices only. Keep any [eSpeak NG](https://github.com/espeak-ng/espeak-ng)
  fallback (GPLv3) on the Mac. Check dependency notices before packaging.
- Start with 2,000 synthesized greetings and 4,000 near matches and unrelated phrases. Vary pace,
  level, simulated room sound and Opus compression. Hold out voices and sentences. Use synthetic
  negatives and noise for the distributable model. No owner-derived weights, features, training data or
  tuning in the repo, release or another installation.
- On this M2 Pro (12 cores, 32 GiB), budget one CPU job, four threads, 8 GiB RAM and 5 GiB scratch.
  Six thousand 2 s clips at 16 kHz mono PCM16 take about 384 MB before augmentation. Try one
  10,000-step run at batch 32. These are estimates. Check native imports and time 100 clips and
  100 steps first to project the run. No cloud or GPU required. Pause above load 20.
- Freeze the model and threshold on synthetic validation. Replay the copied evaluation set once,
  then test on fresh held-out recordings before drawing conclusions. Compare catch and unmatched
  candidates per hour at the same coverage. Verify the quantized export against the training frontend.
- A future phone build would feed existing 16 kHz mono audio to the same 40-feature frontend
  (30 ms windows every 10 ms) and a streaming int8 LiteRT model every 30 ms. Keep state across
  pages. Only emit a candidate. Measure size, CPU, memory, gaps and battery before enabling any upload.

### Private comparison, still waiting for permission to train

- Before training, freeze a recording-level split in private state on the Mac. Keep every excerpt
  from a recording on the same side. Reserve separate no-wake hours for testing. Exclude all test
  recordings from training, augmentation, threshold selection and model selection.
- Compare the synthetic-only model with a private copy also trained on owner-attributed greetings
  and real no-wake Pendant audio. Never use other speakers' greetings as positives. Check uncertain
  examples separately. Use the same held-out recordings and no-wake hours for both models.
- Only about 42 greetings were attributed to the owner, so the held-out set will be small. Every
  result must give counts, denominators, test hours and this limitation. Work on local copies only.
  Delete scratch after the run. Only the owner's state or data folder on his devices may hold the
  private model and split. Nothing leaves the Mac during training.
- A later retrain can add newly confirmed recordings to training after excluding the frozen test
  set. Keep a separate fresh time period for checking drift. No automatic retraining in this step.

## I03 memory check, 19 Dec 2026

**Stop the interim runtime.** On arm64 macOS, one CPU thread, one keyword stream, five seconds
of synthetic silence per load, six loads in one process. Resident MB 300 ms after freeing the
stream and model and closing the shared library, from a 1.7 MB baseline:

| Model | First close | Sixth close |
| --- | ---: | ---: |
| Full precision | 98.3 | 112.0 |
| All three networks int8 | 72.7 | 77.2 |

The first close returned about 0.1 MB in either run. Even int8 added 71 MB and grew.
It failed the memory check, so no further accuracy sweep. These are desktop measurements.
The latest phone report combined background and foreground use, with a 368 MB peak and zero
background memory-limit exits. It cannot establish locked-phone headroom. The unsigned phone
build stopped on upstream header diagnostics. No detector, runtime or control shipped.
Keep the preference with the future detector. Training still needs the overseer's go.

## Decisions

- On 19 Dec 2026 the owner answered “Hold” on shipping the tuned detector, then asked
  “can we train it on my data + synthetic data ?”. The private comparison above follows that request.
- “can I get the non tained one in the meanwhile ?” revises the hold for the interim only. Start at
  boost 1 and threshold 0.10 with the exact spelling. Zero unmatched in 2.03 control hours is a
  sample result. No instant requests, notifications, uploads or marks during I03.
- “ok that' should be a user preference anyways”. The single phone.heyLife setting defaults off.
  Only when on, count live Limitless pages locally after storage. Drop work on overload. Measure
  background resident bytes before and after loading and the sampled peak per page. Release the
  detector on disconnect or disable. Future clip delivery stays inactive pending owner approval.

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

I03 and the phone half of I05 wait for the small model. Before I06b can use the owner's MAI
grant, isolate the greeting through the request from preceding conversation. The normal joined
block can contain speech from before the greeting. A wake mark alone must never authorize its upload.
