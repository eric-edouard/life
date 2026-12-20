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
(`host/watcher/hearing-queue.ts`), and up to 40 s for the speaker's name (`NAMING_MS`; misheard wakes only since #3784).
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
check runs on the clip before Life acts. A voice named as someone else is refused; an unnamed one runs at once
(his words of 19 Dec 2026, evening, superseding his earlier "an unsure voice is refused": see below).

## Milestones

- [x] Offline replay · I01. Run the detector on the Mac over a copy of stored Pendant audio. Count wakes the
  transcript confirms that it misses, and false candidates per hour. Report hours and counts. No phone work.
- [x] Interim decision · I02. Measurement only. Before activation, set the bar from I01's counts, with the owner. Missed wakes fall back to today's slow path, so
  recall decides how often it is instant. False candidates decide the cost and whether I07 is possible at all.
  Below the bar, try the next candidate in the research table or stop.
  I01 and I02 applied to the dropped detector: rerun both, with the same rules, for the trained model.
- [ ] Shadow on the phone · I03. The trained detector runs on live pages and only logs: candidates, CPU per page, memory,
  thermal state, recording gaps. No ask, no notification. Three days (owner's pick of 19 Dec), Low Power Mode included.
- [ ] Gate two · I04. Go on only with no iOS kill, no recording gap and no battery change beyond noise against the
  week before.
- [x] Server cut · I05a. Accept a device hint in synthetic tests only. A proven two-second pause
  after the marked fragment closes the block. The ordinary recording-complete signal stays unchanged.
- [ ] Wake mark · I05b. The phone posts it. The voice server cuts a marked block on a short pause and the ask is
  taken through the existing intake. The chain test of step 0 gains this case.
  - [x] Server half (19 Dec 2026): the `heyLife` voice switch (Life's setting `voice.heyLife`, off by default)
    replaces the test-only flag; the mark is `{ start, end }` (end 0 to 5 s after start), refused while the
    switch is off; a synthetic mark is cut on the short pause, claimed first and completed in a voice-server test.
  - [ ] Phone half: the detector, posting the mark, and reading the switch (it rides `/changes` in `switches`).
- [x] Server priority · I06a. A marked job goes next under the existing permissions. Its clean
  samples use the interactive queue. Later samples in the same conversation cause the normal
  matcher to check the wake again. Synthetic only, with unchanged thresholds.
- [ ] Isolated wake clip · I06b. The clip goes to MAI and its speaker check jumps the voice server's queue.
  Take clean samples for the wake first on the next free slot. Recheck on later clean evidence from the
  same speaker. Keep thresholds unchanged. Compare the share named within 10 s and 40 s of transcription
  against [R05a](2026-12-19-hey-life-reliable.md), with bystander negative controls.
  Measure registration time and time to a confirmed speaker on a locked phone, and count his own asks wrongly
  refused. MAI unreachable: the clip is transcribed on the Mac, never sent anywhere else.
  - [x] Server half (19 Dec 2026): the clip is isolated (`wakeClipOf`: from the greeting's `start` to the block's
    end, speech before it left out) and recorded as `wake.clip` (job id and seconds) when the marked job completes.
  - [x] MAI send, his preference (19 Dec 2026 evening, superseding "MAI send not built"): "hey life on local stt vs
    MAI is user preference". Life's setting `voice.heyLifeTranscriber` (`local` by default, his "skip for now" on
    sending the clip that evening) or `mai`: the clip alone goes to MAI as one more range of the hybrid route under
    the host's own grant (`LIFE_WAKE_CLIP_GRANTED` with the key); refused or failed, its local words stay.
  - [x] A pending button press's job is claimed first like a wake's (`claimDueJobs`), its words local; what a
    press does is his standing instruction, read by the main session, never a setting ("all of the agents as
    layer should be able to figure that out").
  - [ ] Phone half: everything measured on the phone above waits for the detector.
- [ ] Listening cue · I07. A buzz or a notification at detection, replaced by the receipt. Only if false
  candidates stayed rare in I03: a false buzz is worse than none.
- [ ] Docs and names · I08. `docs/glossary.md` (wake mark), `docs/voice/`,
  `apps/voice-server/openapi.json`.

## I01 offline replay, 19 Dec 2026

The route changed: the first off-the-shelf detector failed on catches and memory. Its counts are
not kept. The method below measures the next detector.

**Method.** On the Mac, use a SQLite backup and local copies of prepared Pendant audio. Exclude imports
and recordings with kept audio overlapping quiet ranges. Include every eligible matching recording.
Separately sort eligible recordings by capture start and id, shuffle (Python 3.12, seed 19) and take whole
recordings until at least 6 h. No overlap between samples. No audio left the Mac.

Run the detector over each recording as one stream. Match each detection once by elapsed audio time
within 2 s of the first word mapped to prepared audio. Report catches per labelled greeting, exact
name and misheard variants apart, unmatched candidates in the wake set, and unmatched candidates
per prepared hour in the random sample. Count unmatched detections as potential false uploads. The
transcript can miss speech too. Silence is trimmed, so these hours cannot predict false alarms per
hour of wear. Transcript matches across all speakers cannot establish who spoke, intent or how
often a real request would be lost.

**Before sending clips.** A second check on the phone would need to reject unrelated speech and
near matches before upload, including bystanders. A bystander saying the actual greeting can pass
both phrase checks. Local speaker confirmation after upload protects against action only.

### Training proposal only

Try one small [microWakeWord](https://github.com/OHF-Voice/micro-wake-word)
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
- Only about 40 greetings were attributed to the owner, so the held-out set will be small. Every
  result must give counts, denominators, test hours and this limitation. Work on local copies only.
  Delete scratch after the run. Only the owner's state or data folder on his devices may hold the
  private model and split. Nothing leaves the Mac during training.
- A later retrain can add newly confirmed recordings to training after excluding the frozen test
  set. Keep a separate fresh time period for checking drift. No automatic retraining in this step.

### Bake-off results, 19–20 Dec 2026

Trained locally on the Mac on the frozen recording-level split stored in private state (`split.json`,
no audio left the Mac, temporary scratch deleted after the run):

- **Split:** 51 owner-attributed greetings across Pendant recordings (`25` in `wake_train`, `26` held
  out in `wake_test`, including `4` shorter than `0.4 s`, plus `7` non-owner/unknown greetings in
  `wake_test`). Separate no-wake hours: `10.02 h` validation (`nowake_val`, threshold selection only)
  and `20.04 h` held-out test (`nowake_test`, false-alarm measurement). Because `26` owner test
  greetings is a small denominator, treat recall as an estimate to verify on live wear.
- **Candidates compared:** [microWakeWord](https://github.com/OHF-Voice/micro-wake-word) (Apache 2.0,
  61 KB streaming int8 TFLite, trained from scratch, 20,000 steps) and
  [livekit-wakeword](https://github.com/livekit/livekit-wakeword) v2.2.0 (Apache 2.0, pretrained
  audio encoder: both `micro` 451 KB streaming int8 TFLite and `standard` 7.1 MB fp32 streaming ONNX,
  1,500 steps). Each was trained both **shipped** (synthetic TTS + public speech/noise only) and
  **private** (adding the 25 `wake_train` owner greetings and 15 h of separate no-wake Pendant audio).
- **Thresholds picked on `nowake_val` alone** (2.0 s refractory) and applied unchanged to `wake_test`
  and `nowake_test`:

| Model | Size | Val-picked @0.1/h | Val-picked @0.5/h | `<0.4 s` (/ 4) | Median latency |
| --- | ---: | --- | --- | ---: | ---: |
| `mww_ship` (smooth=5) | 61 KB | 8/26 (31%) @ 0.75/h | 9/26 (35%) @ 1.15/h | 0/4 | 0.22 s |
| `mww_priv` (smooth=5) | 61 KB | 14/26 (54%) @ 0.15/h | 18/26 (69%) @ 0.65/h | 2/4 | 0.28 s |
| `lk_ship_micro` (smooth=1) | 451 KB | 1/26 (4%) @ 0.00/h | 9/26 (35%) @ 0.50/h | 0/4 | 0.04 s |
| `lk_priv_micro` (smooth=1) | 451 KB | 0/26 (0%) @ 0.05/h | 11/26 (42%) @ 0.60/h | 0/4 | 0.10 s |
| `lk_ship_std` (smooth=1) | 7.1 MB | 16/26 (62%) @ 0.35/h | 19/26 (73%) @ 0.75/h | 3/4 | 0.02 s |
| **`lk_priv_std` (smooth=1)** | **7.1 MB** | **21/26 (81%) @ 0.10/h** | **25/26 (96.2%) @ 0.15/h** | **4/4** | **0.08 s** |

- **Streaming parity:** `lk_priv_std`'s exported streaming ONNX (`hey_life_standard.onnx`, 1.55M
  params, 7.1 MB) reproduced batch PyTorch bit-for-bit on `wake_test`: `25/26` at `thr=0.98`,
  `26/26` at `thr=0.95`.
- **Desktop runtime probe (10 min of 16 kHz audio stepped in real-time order, 1 CPU thread):**
  - `mww` (LiteRT): `0.49 s`, `+4.2 MB` RSS over LiteRT baseline.
  - `lk_micro` (LiteRT): `0.92 s`, `+4.2 MB` RSS over LiteRT baseline.
  - `lk_std` (ONNX Runtime CPU): `4.79 s` (`0.64 ms` per 80 ms chunk, `0.8%` of 1 core), `47.5 MB`
    peak footprint including Python + NumPy + ONNX Runtime.
  - `livekit-wakeword` ships an Apache 2.0 Swift package (`LiveKitWakeWord`) for iOS 16+ / macOS 14+
    backed by ONNX Runtime with the CoreML execution provider, taking 16 kHz Int16 PCM chunks directly.
- **Final private model (`lk_priv_all51.onnx`):** after freezing the bake-off winner on the split above,
  the owner explicitly asked on 19 Dec night to train the deployable private model on all 51 owner
  greetings (superseding the "exclude frozen test recordings on retrain" rule for this final deployable
  model). Because it includes all 51 greetings, it has no independent positive recall check; recall is
  inferred from `lk_priv_std`'s `25/26` (`96.2%`) and verified live during the 3-day shadow run.
  False alarms were still measured on unseen no-wake hours (`9.96 h` val, `19.84 h` test, excluding 14
  pruned files): at `thr=0.98`, `0.40/h` val FA and `0.30/h` unseen test FA (`6` FAs in `19.84 h`);
  at `thr=0.992`, `0.20/h` val FA and `0.10/h` unseen test FA (`2` FAs in `19.84 h`). Saved in
  private state only (`models/manifest.json`), never committed.

## Decisions

- **Silent run length (19 Dec 2026 evening):** 3 days on the phone before going live (shortened from
  one week on the owner's pick).
- **Detector bar (19 Dec 2026 evening):** owner sets the bar from the bake-off numbers above; on
  19 Dec night he set a 90%+ catch target on historical Pendant data, which `lk_priv_std` cleared
  at `96.2%` (`25/26`) and `0.15/h` test FA.
- On 19 Dec 2026 the owner answered “Hold” on shipping the first detector, then asked
  “can we train it on my data + synthetic data ?”. The private comparison above follows that request.
- “can I get the non tained one in the meanwhile ?” asked for the untrained detector as an interim.
  Dropped: the first off-the-shelf detector failed on catches and memory, and on the owner's word
  it was removed from the codebase.
- “ok that' should be a user preference anyways”. The future phone detector is one setting, off by
  default. Only when on, it runs on live Limitless pages locally after storage. Drop work on
  overload. Release the detector on disconnect or disable. Clip delivery stays inactive pending
  owner approval.

- **Measure before shipping anything to the phone** (19 Dec 2026): his app has never been killed by iOS. The
  replay costs the phone nothing, and shadow mode proves the cost before any ask depends on it.
- **Reuse the press path's plumbing** (mark, proof flush, intake), not a second intake.
- **The owner's ruling of 19 Dec 2026: the urgent clip always goes to MAI.** Asked "may the short clip after the
  wake word go to Microsoft MAI on OpenRouter for transcription? The clip can include people near you", he picked
  "Always MAI". It goes through the voice server with zero retention, as remote dictation does. This widens the
  dictation-only grant for the wake clip alone, never for the rest of the Pendant's audio. Its `SECURITY.md` line,
  the line at the code and its off switch land in the PR that sends the first clip (I06).
- **Superseded by his words of 19 Dec 2026, evening**, after a refusal of his own voice named as him 52 s later
  (entry_a323c8246c25): "The threshold should be much lower in these cases, please", and "nobody around in my life
  ever says hey life, so … the worry about prompt injection is like a non-problem". An unnamed "hey Life" now runs at
  once, high; a voice named as someone else still starts nothing (#3784). The earlier ruling is kept below as history.
- **The speaker check stays local:** it still refuses a voice named as someone else. History, his earlier ruling of 19 Dec 2026 on an unsure voice: "It
  should refuse, but also we just gotta make sure that it's 100% reliable, that it's know it's me and it's fast".
  MAI gives the words. The voice server says whose they are, on the same clip, at the same priority.
- **The wake clip's MAI send is his preference (19 Dec 2026 evening):** "hey life on local stt vs MAI is user
  preference", superseding the overseer's "MAI send not built" of the same day. Local by default, his "skip for now"
  on sending the clip. On MAI, MAI unreachable or failing: the clip's local words, never a wait.
- **Not chosen: MAI straight from the phone.** It puts the OpenRouter key on the phone and saves a few
  milliseconds. The ask reaches the Mac anyway.

## Unverified

- The detector's package size, CPU and memory on his phone.
- Whether a local notification can be replaced by the server's receipt (I07).
- How short a pause the voice server can cut on without clipping a slow request (`docs/voice/research/pendant-vad.md`).
- Android and the Omi: not in this plan. The Windows host is untouched: the change is the phone and the voice server.

## Next safe action

With `lk_priv_std` clearing `96.2%` (`25/26`) at `0.15/h` test FA and `lk_priv_all51.onnx` ready in
private state, the next step is **I03 (3-day silent shadow run on the phone)**: wire the Apache 2.0
`LiveKitWakeWord` Swift package (ONNX Runtime) behind `voice.heyLife` (off by default),
load the private model from device state (never bundled in the repo or release), and log candidates,
CPU per page, background resident memory, thermal state and recording gaps for 3 days before enabling
wake marks (I05b). Before I06b sends any wake clip to MAI on the user's preference, keep isolating
the greeting through the request from preceding conversation so a wake mark alone never authorizes
uploading prior speech.
