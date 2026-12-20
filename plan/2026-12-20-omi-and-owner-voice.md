# Omi transfers and first voice [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/omi-continuity

## Milestones

- [x] Omi · Transfer a large legacy 3.0.21 backlog over one working link and explain interruptions. Firmware accepts a 13-byte READ. Follow BasedHardware/omi legacy_ring_windows.dart's first 36-record window, below Life's 64-page pause threshold. Restrict to confirmed 3.0.21 legacy framing. Require matching BEGIN, whole records and successful DONE at the requested end, plus durable contiguous settlement before continuing from that exact end on the same connection. No destructive command beyond the existing PageSink authority. Keep data already delivered on a partial read. Fail closed on malformed, stalled or short replies and keep bounded retry. Release at drain end because this firmware drops new sound while connected. No firmware update. Show progress and local count-only diagnostics distinguishing idle, protocol failure and disconnect, never uploaded. Test a slow sink, missing/short reply and fresh reconnect, newer custody, Limitless.
- [x] Owner voice · Offer a short optional setup from the paired iPhone even after onboarding when the computer lacks owner voice evidence. Provide a phrase, recording, stop, explicit confirmation, cancel and retry, with an honest saved state. Record only on tap, separately from dictation. Apply existing pendant quiet protections to avoid a second copy sent for transcription. Send only to the paired computer via authenticated voice API, never a cloud provider. Limit duration, request size, concurrency and processing time. Use local identity services for speech quality, single speaker and model-specific embeddings, no raw audio retention, logs, fake transcript or training from ambient speech. Only an explicit save adds evidence to the host's normal recognition profiles. Use a small additive voice database schema for first evidence if needed (no archive change or migration of existing rows), preserve existing owner and assignments, reject ambiguous owner, duplicate and concurrent replacement. Do not change wake rules, identity thresholds, privileges, or require enrollment to ask. Provide status, hide unavailable flows on older hosts and explain missing local speech. Test initial empty host, confirmed enrollment and actual recognition with synthetic audio/features, bad input, disabled services, authorization, retries, cancellation and already enrolled status. Document data boundaries.
- [ ] Delivery · One independent reviewer. Ship transfer fix to internal testers independently of enrollment as needed. Verify compatible host and iOS before reporting availability. Physical BLE, mic quality and speaker accuracy require a pilot run.

## Amendment for the first paired pendant

- [x] Pendant sample · Prefer the paired pendant as the recording source to match day-to-day sound, including the first time a user pairs it. Keep the phone mic a separate explicit choice. Same host validation and explicit Save. Use the existing local audio path, limit selection to fresh audio inside the user-started, time-limited exercise on the same pairing, require review and confirmation. Exclude quiet, untrusted or ambiguous intervals, refuse old backlog and stale pairings. No ambient auto-enrollment. A pendant keeps its ordinary recording and backup policy, which the UI must say. Legacy Omi must be resting after a complete sync before starting, then sync again after speech. Never force recording on or change custody. A missing sample offers retry or phone choice, never silently substitutes it. Test timestamp boundaries, privacy gaps, unavailable and stalled reads, cancellation, pairing change.

Transfer proof: 73 focused Swift tests passed, including 601 simulated records with blocked storage over one link, dropped link, partial read, idle and custody cases. Physical behavior remains unverified.

Voice proof on t3/pendant-owner-voice: device Release build (unsigned) passed, 145 focused Swift tests passed,
including clock bounds, gaps, cancellation, pairing, fresh settlement and the recording cap. A synthetic Ogg Opus
clip loaded as playable through the in-memory asset on macOS. Host tests passed (75 Bun, 45 Python), including
recognition on a later synthetic job. Real mics, a physical pendant and the installed host remain unverified.

Review correction: enrollment uses the interactive speech path during the first backlog. A loopback check
with the real local models, all eight ordinary queue slots full and no ordinary worker accepted a synthetic
one-voice phrase in 4.8 s and refused a two-voice clip. The revised phrase retained 9.4 s of speech after
trimming five seconds of synthesized audio. 80 Bun tests and 46 Python contract tests passed.

## After an Omi sync · t3/omi-after-sync

- [ ] Show the last completed transfer to this phone, explain steady red between syncs and expose the existing sync action. Preserve completion on the screen only when deliberately resting. Never infer recording, upload or transcription from a disconnect. Keep failures and firmware holds authoritative.
- [ ] Stop treating a stale backlog during that intentional rest as distance. Show known upload, transcription, failure and blocked states first, even with no passages. Explain the empty transcript without promising live text. Keep the legacy firmware loss warning easy to find in a disclosure, with the keep-open instruction visible during sync. No transport, firmware, privacy or retry policy changes.
- [ ] Test the actual screen projection, rest vs link loss and incomplete sync, pending and failed uploads, speech held or blocked, no transcript, and existing healthy paths. Verify the signed iOS build and internal delivery. Physical behavior needs device confirmation.

## First speech upload and hands-free sync

- [ ] Fix first speech upload on iOS. A fresh server reports handedOver false, an empty block list and no sentThrough. The one-time migration endpoint no longer exists. Always initialize from authenticated blocks and sentThrough as for a restored phone, around all held pages, after the existing complete quiet feed. The migration bit is historical only. No live edits or migration, no changing data ownership, retries, billing or cloud permissions. Test the actual fresh reply, quiet exclusions, re-launch, held pages and progress.
- [ ] Model listening in DeviceTraits. A pushing recorder stays connected. A store-and-forward recorder rests off link, then automatically checks while its screen is visible after a recording interval (at least 30 seconds from observed successful rest, longer in Low Power Mode). Reset the interval after each transfer. Keep the existing foreground schedule elsewhere and distinct incomplete-read policy. Never poll a failed sync as successful or interrupt an exercise or firmware update. Test cancellation, timing and no reconnect loop. No legacy live-only streaming that gives up flash storage for newly recorded audio.
- [ ] Diagnostics shows uninitialized uploads, not silence. Show the difference between preparing, pending, failed and transcribing when known. Do not equate server reachability with delivered speech. Confirm paired upload against the shipped server contract and signed iOS build. No new firmware.

### Recording interval amendment

- [ ] One automatic admission check in the coordinator covers screen entry and observation, app foreground and the usual foreground timer. Only a deliberate release after successful sync starts the recording interval, after the last ACK and observed transition to rest for this device and connection generation. No deadline from failure or link loss. Every new sync invalidates stale eligibility. Keep explicit Sync now, voice exercise start and collection, incomplete-read recovery and firmware controls separate. Each guided exercise requires a fresh successful sync and ends recording within 20 seconds plus the settling margins. Protect that full interval from automatic reconnects.
- [ ] Test delayed ACKs, interrupted links, re-entry and foreground and timer triggers inside the protected recording interval, automatic resumption, manual override and cancellation. The first upload fix and screen clarity can ship independently of this change.
