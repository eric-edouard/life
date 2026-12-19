# Hey Life on the Pendant

Research from 16 December, updated 19 December 2026. A short press and a greeting in the transcript both
reach Life's spoken intake. [On-device keyword detection](../../../plan/2026-12-19-instant-hey-life.md)
is still an experiment. The phone does not need to detect the greeting for the transcript path to work.

> “When does my train leave?” → short press
>
> “Hey Life, when does my train leave?”

Both address Life. The press marks the end of the question. The greeting marks its
start. Earlier conversation can explain “my train” or “that one”. Only the owner's request carries authority.

## What the button does

The owner chose a short press to submit the preceding request without saying “Hey Life”. A long press pauses
or resumes the Limitless Pendant. A short press must never change recording state, even while paused.
If there is no fresh, complete request, say so. Never start the microphone, fall back to old speech or act on a
bystander's words.

The [Pendant controls](../pendant.md#button-and-lights-official-help) and
[recording tests](../../../apps/ios/Kit/Tests/CaptureTests/RecordingControlTests.swift) cover the paused case.
A fresh press prioritizes upload and transcription through the press. The old separate transcription shortcut
stays retired. Life trims later words, checks the speaker and deduplicates a press and greeting for the same
request. The immediate phone acknowledgement means only that the button was pressed.

For a greeting, the [watcher](../../../apps/server/src/host/watcher/hearing-queue.ts) checks after 5 seconds
when speech is complete, or 60 seconds when it is still open. It retries an unavailable transcript after
restart too. A wake with no speaker waits for a name for up to 40 seconds from arrival before it is eligible
for refusal. A later owner match can still raise it. A wake attributed to someone else starts nothing.

The receipt confirms registration. The answer or failure replaces it. A tap opens that exchange.
[Reply and Stop](../../product.md) check the pairing and exchange again. Apple accepting a push does
not prove the phone displayed it.

The Omi CV1 also has a button. [Firmware 3.0.26](https://github.com/BasedHardware/omi/blob/Omi_CV1_v3.0.26/omi/firmware/omi/src/lib/core/button.c#L113-L121)
reports a single tap over a current Bluetooth connection. Life [disconnects between Omi drains](omi.md#what-the-app-does)
and currently does not subscribe to button events. Verify continuous button delivery and uninterrupted recording
on the target firmware before promising parity. An old button state read at reconnect is insufficient.

## Where the delay comes from

In a short background capture test, 22 pages delivered 1,459 audio frames with a median delay of 0.92 s and
a 95th percentile of 1.59 s. This measured arrival at the phone. It did not test wake recognition or button latency.
In a separate spoken request, the last page arrived about 1.75 s after speech ended. Registration took about
39 s and the answer push reached Apple's service about 74 s after speech ended. These are individual observations.

A button avoids continuous keyword detection and gives an explicit endpoint. It saves little time if Life still
waits for the normal background upload, block closure and watcher. Measure these stages separately. The phone
can coalesce audio for 15 s and the server normally waits for 30 s of quiet. These waits overlap.
The [Mac's ordered proof](../sync.md) normally advances on events or a ten-second heartbeat. A press requests a fresh
proof after earlier events are applied. A cached idle flag cannot replace it.

First test a locked phone with a harmless spoken question and a short press immediately after the last word.
Record timing and counts only. Check press receipt, final page, quiet clearance, transcript, speaker, one
registered ask and display on the phone. Repeat across a page boundary, with a second speaker, while paused,
after reconnect and with both triggers. Verify no audio loss, duplicate work or recording changes.

## On-device detection experiment

Reuse fresh audio from the Limitless download stream. No extra microphone, pairing change or separate live mode
is needed for the experiment. After a successful new page write, a bounded observer can consume the existing
[16 kHz mono Opus packets](../../../apps/ios/Kit/Sources/AudioPipeline/OpusCodec.swift). Drop detection work before
delaying storage or ACK. Trust the corrected [timeline](../timeline.md) at the live tail. Skip backlogs, duplicates,
uncertain time, phone and Mac dictation and playback. If quiet clearance cannot be established, skip acceleration.
Keep a few seconds in memory across contiguous pages and reset at gaps. A wake can straddle two pages.

| Candidate | What to test |
| --- | --- |
| [BC-ResNet](https://github.com/Qualcomm-AI-research/bcresnet) | Train a small phrase model and test a Core ML conversion. Include feature extraction and continuous false wakes in the comparison. |
| [microWakeWord](https://github.com/OHF-Voice/micro-wake-word) and [openWakeWord](https://github.com/dscripka/openWakeWord) | Alternatives for custom training. Check frontend parity, embedding cost, model licenses and accented speech. |

Use a lightweight first pass. Only a likely match should trigger more expensive verification. Prefer prioritizing
the same eligible audio through existing transcription and speaker attribution. Keep the spoken checks above.
If testing [Apple speech transcription](https://developer.apple.com/documentation/speech/speechanalyzer) for a
short second pass, verify language support, memory and locked-screen execution first.

### Battery and recognition

Compare capture alone with capture plus detection on the same phone under matched speech loads. Follow
[Apple's Bluetooth background guidance](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html).
Start with offline replay, then observe on a locked phone without dispatching asks or sending notifications.

- Measure extra battery drain, CPU per page, memory, suspension, thermal state, recording gaps and end-of-speech
  latency. Include Low Power Mode and both quiet and speech-heavy periods.
- Count missed requests, false candidates per hour, verified false wakes and other speakers accepted separately.
  Include English and French accents, soft speech, pauses, fabric noise, traffic, nearby conversation, media and
  similar phrases. Report test hours and counts. A short clean run cannot establish a rare false-wake rate.

### Rehearsal only if it helps

Start without enrollment. [Apple's personalization research](https://machinelearning.apple.com/research/personalized-hey-siri)
and [speaker verification research](https://www.isca-archive.org/interspeech_2026/hu26c_interspeech.pdf)
suggest separating phrase recognition from speaker identity. First check whether the existing speaker check
already handles the problem. A speaker filter cannot recover a phrase the detector missed.

If a specific failure persists, compare a few optional local examples against the same baseline. This costs
setup time and requires permission to retain voice data. Test on different days, rooms and noise conditions
excluded from tuning. Keep enrollment only if it cuts false accepts at matched recall or misses at matched
false accepts without a meaningful energy penalty. Keep examples and derived profiles local and deletable.
Use confirmed examples for any later tuning. Never treat the detector's own guesses as ground truth.
