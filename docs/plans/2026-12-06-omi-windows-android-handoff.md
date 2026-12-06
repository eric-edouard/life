# Omi, Windows host, and Android app: contributor handoff (6 Dec 2026)

Goal: lay down the full foundation across all three tracks so a contributor with a Windows 11 PC, an Android phone, and an Omi CV1 pendant can run everything live immediately and iterate via small, focused PRs instead of building from scratch.

## 1. Omi CV1 pendant

### Landed foundation (#2458)
- `BasedHardware/omi#20450` merged on 8 Nov 2026 and shipped in `Omi_CV1_v3.0.24` (9 Nov 2026, `blocked: false`).
- **PR #2458** (merged):
  - Sets `OmiFirmware.custodyFixedIn = [3, 0, 24]` so older firmware (3.0.21) prompts to update in the Omi app.
  - Decodes both 31-byte legacy `INFO` and 41-byte custody `INFO` (`caps`, `version`, `ring_id`) on iOS and Android.
  - Sends `CMD_RING_ADVANCE_ID` (`0x15`) bound to the active read's `ring_id`, awaits the protocol ACK before disconnecting (handling status 11 as ring change), stores & ACKs uptime-stamped records without blocking custody, and separates Android 409 rebanding (`Bands`) from the active ring's flash life.
  - Updates `fixtures/wire/omi-ring.json` and `apps/voice/docs/research/omi.md`.
- Follow-up debt tracked in `#2471`.

### Small live-iteration PRs (real Omi hardware)
1. **Real-hardware drain check on v3.0.24**: flash Omi CV1 to `3.0.24` in the Omi app, pair with Life (Android or iOS), record 2 minutes, verify `INFO` (41 bytes), `READ`, `ADVANCE_ID`, and confirm audio appears in `/sources/android-omi/ingest` (or `omi-pendant`) without losing records on mid-drain disconnect.
2. **Ring rotation check**: clear the Omi ring, record again, and verify `ring_id` rotation starts a fresh flash life without a 409 conflict loop.
3. **Optional uptime-record timeline placement**: records made while the pendant's clock is unset are stored and ACKed cleanly; place them on the timeline later if needed.

---

## 2. Windows host

### Landed foundation (#2455)
- Full Windows packaging (`scripts/windows.ts`), tray supervisor (`apps/server/src/host/windows/supervise.ts`, `tray.ps1`), local browser setup UI (`apps/server/src/host/windows/setup-server.ts`), Velopack auto-updater (`update.ts`, `velopack.ts`), ElevenLabs Scribe voice transcription fallback, and user guide (`docs/use/windows.md`).
- **PR #2455** (merged, closes `#1710`, `#1711`, `#1715`, `#2456`):
  - Windows supervisor children and setup helpers join a kill-on-close Windows job object (`host/windows/job-object.ts`), terminating uncontained processes on refused assignment.
  - Tray Quit stops other children at once and lets a running nightly finish while keeping supervisor ownership (`setup.url` marker) held until shutdown completes.
  - Compiled binaries pass `--no-compile-autoload-dotenv --no-compile-autoload-bunfig` (`COMPILE_FLAGS`).
  - `signInToNetwork` refuses cleanly on Windows with `"Not done: messaging bridges don't run on Windows yet."`
  - Voice Scribe follow-ups (`HeardRoute`, shared `NO_SPEECH_SERVICE`, end-instant Scribe words, `voice.speakers` glossary entry).
- Follow-up debt tracked in `#2460` (Windows-native job-object integration test).

### Small live-iteration PRs (real Windows 11 PC)
1. **Fresh Windows 11 install rehearsal**: run `Setup.exe` (from `bun scripts/windows.ts`), walk through the browser setup wizard, verify tray icon, login autostart, job-object cleanup on End Task, and Velopack update to a second build.
2. **Phone pairing + live voice**: scan the setup QR from Android or iPhone, upload an Omi drain, confirm ElevenLabs Scribe transcription and a nightly run complete cleanly.
3. **Cloud backup + WhatsApp export**: verify restic backup to OneDrive/Google Drive and WhatsApp `.zip` history import on Windows paths.
4. **Windows code signing** (later, before public release): sign `Setup.exe` and `life.exe` to remove the SmartScreen prompt.

### Windows dev commands
```sh
bun install
bun test --isolate apps/server/src/host/windows/*.test.ts
bun scripts/windows.ts
```

---

## 3. Android Life app

### Landed foundation (#2457 + `answer_decision` migration)
- **PR #2457** (merged): transformed `apps/voice/apps/android/` from a single-screen Omi drainer into a chat-first Life phone app:
  - Full `PairLink` parsing (Life + voice server halves, dual-destination confirmation, `LifeTransport` seam for HTTPS / loopback `adb reverse` and clear iroh message).
  - Life Connector (`LifeOAuth`, pairing-generation-isolated `MCPClient`, `LifeAPI` with `read_thread`, `ask_main_session`, `answer_decision`), tested against real `fixtures/wire/life/` JSON fixtures.
  - Chat-first Compose `ThreadScreen` (asks, replies, exact-draft decision cards blocking outgoing send on unrendered fields, persisted per-tap `answerKey` across Activity recreation, bottom Ask bar), Recorder + Pair sheets, Life brand tokens, and `BootReceiver`.
  - Fixed broken Android `api/` Kotlin OpenAPI codegen on `main`.
- Follow-up tracked in `#2465` (live Android device UI pass).

### Small live-iteration PRs (real Android phone)
1. **Live device UI check**: install via `adb`, pair over Tailscale HTTPS (or `adb reverse`), verify Thread, decision cards, Pair sheet, and Omi Recorder sheet on real hardware.
2. **iroh `MacLink` transport on Android**: wire `iroh-ffi` (Android AAR / JNI) into `LifeTransport` so Android reaches the host off-LAN without Tailscale or port forwarding (matching iOS `MacLinkURLProtocol.swift`).
3. **Push notifications (FCM / relay)**: register device token with `life-push`, show card notifications with one-tap actions, and deep-link to the card in the thread.
4. **Dictation + attachments**: add microphone dictation in the Ask bar (`POST /files` + voice transcription) and photo/file attachments.
5. **In-thread overlays & offline cache**: Matters list, Profile cards (`life:` links), Settings parity, local `read_thread` cache, and offline queued answers.

### Android dev commands
```sh
cd apps/voice/apps/android
./gradlew testDebugUnitTest assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```
