# Windows wake-word setup [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/windows-wake-setup
PRs: pending

## Goal

Give an iPhone paired to Windows the same optional second step as a Mac after voice identification or on return to Your voice. Say “Hey Life” five times with a pendant or the phone. Saving retains a local training example with separate consent. It does not claim that a model was trained, change who may ask, or lower any wake threshold.

## Milestones

- [x] Capture · Use the existing authenticated seed endpoint and the shipped Opus decoder on Windows. Bound decoding by actual audio duration, respect pre-skip and final trimming, reject malformed or chained audio, and stage a complete 16 kHz mono PCM WAV outside the trainer's WAV glob before atomic publication. Keep the existing Mac path, consent, quiet checks, limits, and skip. Show computer-neutral copy. Without a local state root on Windows refuse to write. Document retention.
- [x] Training · Let configured Windows hosts use the existing offline drift and holdout trainer with the same seed directory. Package its script, respect configured tools and state, keep private assets out of the installer and require the existing prerequisites before promotion. Preserve automatic Mac behavior. No training downloads, personal model distribution, new training algorithm or automatic activation from a sample alone. A fresh install can save the sample without FFmpeg or a training environment, just as on Mac it can wait for later training.
- [ ] Proof · Test synthetic audio through the route and Windows path, duration limits, invalid input, no consent, persistence, platform gates, unavailable trainer and controlled trainer handoff. Check the installed Windows path and iPhone build. Only claim hardware and live training outcomes if observed.

- [x] Return to setup · Only dismiss the invitation permanently on Skip or confirmed enrollment. Recheck while speech installs. Offer a retry on wake status read failure.
- [ ] Pilot · Recheck Omi transfer and playback, recovery, firmware exclusions and enrollment on the delivered builds. Physical Bluetooth, recording coverage and speech accuracy need hardware evidence.

## Delivery

Land after independent review. Verify Windows packaging on a native runner, internal TestFlight through Pilots and the approved public release through normal production checks. No external beta.

## Follow-up · Windows and Mac training clips

After #3983, setup saves its sample using bundled Opus but later training still requires an external FFmpeg to slice the same audio format. Remove that requirement for wake training only.

- Keep the existing eligibility, quiet-range and single continuous segment checks. For an eligible prepared mono Ogg Opus recording, reuse the seed decoder to return only the requested two seconds of 16 kHz PCM in a WAV, accounting for pre-skip and final trimming. Bound the allocation, yield during longer recordings and reject malformed, chained, truncated or out-of-range audio. Never stage a copy of the input on disk. Keep cleanup for temporary clips.
- Prove exact offset against a known decoded signal, exercise real decoding through extraction, rejection and quiet exclusions, plus Mac and Windows trainer handoff without FFmpeg. Preserve separate consent, unavailable training prerequisites, holdout and promotion checks. No new downloads, dependencies, storage or changes to speech setup, authorization, firmware or the backup transcoder.

## Follow-up · Offline trainer prerequisites

Branch: t3/wake-offline-inputs

The stock LiveKit 2.2 trainer can fetch uncached encoders via GitHub despite HF_HUB_OFFLINE, build noise and room pools from downloads and stream training and calibration background speech. Keep this optional background job offline. No new download sources, setup waits or changes to speaker or wake eligibility.

- [x] Require the cached standard encoder config and weights (pin local root even without micro), cached room and noise pools, a finished packed public Hey Life phrase set, and local public background speech (16 kHz mono int16, at least 125 minutes). Split off the final 120 minutes for calibration only. Reject missing, invalid, short or silent inputs with fixed unavailable labels. Never fill gaps from personal audio.
- [x] Use a single trainer process (workers=0, drop LiveKit’s worker-only prefetch argument). Supply local speech crops and listings to LiveKit train and calibration. Read the packed set directly under a fixed basename and join the existing local examples in memory. Never pass a path to the loader that deletes and rebuilds caches. Do not fetch, generate or publish any assets. Preserve evidence and promotion requirements.
- [x] Test absent and configured inputs, non-overlap, short inputs, no downloader or remote resolver, no writes through a Windows path, live library loader without workers and synthetic handoff. Document that no install provisions these inputs today. Enrollment works independently. No training on an unprovisioned computer.
