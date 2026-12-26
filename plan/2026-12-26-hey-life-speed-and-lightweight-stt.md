# Hey Life Speed & Lightweight Windows STT [DONE]

Created: 2026-12-26
Updated: 2026-12-26
Branch: t3/parallelize-wake-verification (PR #5943 merged), t3/speculative-hey-life-verify (PR #5947 merged), t3/fix-heylife-intent-gaps (PR 3)
PRs: #5943 (merged b2e98419c0), #5947 (merged b6c318a4f3), repair PR pending

Work-Outcome: Cut end-to-end Hey Life verified-ask latency on macOS and Windows CPU hosts without relaxing owner voice verification, quiet-range holds, or partly-unconfirmed rules.
Work-Outcome: Shrink Windows local Parakeet Ultra footprint from ~3.9 GB RAM / 3.08 GB download to ~2.1 GB peak RSS (1.3 GB idle) / ~1.3 GB download using ready-made blockwise 8-bit ONNX (`maaaaat/parakeet-ultra-onnx`) with verified parity and clean upgrade reclamation.

## Objective

Speed up hands-free "Hey Life" verification end-to-end across macOS and Windows hosts and make local European-language transcription practical on 8 GB CPU-only Windows laptops, while keeping every owner-verification, quiet-range, and send-guard invariant intact.

## Evidence (measured on live archive & ONNX graph inspection)

- Live paired `hey_life.auto_sent` + `hey_life.verified` events (Dec 24–25): median **5.10 s** speech-end → sent (`2.57 s` pre-verify phone wait, `0.45 s` `hearingMs`, `0.58 s` `embedMs`, **`0.55 s` uncached `readProfiles(db)`** rebuilding 10,718 rows / 42.8 MB of JSON embeddings on every ask, plus network/queue overhead).
- `checkVerifiedHeyLife` (`apps/voice-server/src/naming/hey-life-verified.ts`) runs `/transcribe`, then `/embed-ranges` (without forwarding `{ signal }`), calls uncached `readProfiles(db)`, and does not pass `{ languages: mode === "hybrid" }` to `transcribeBlock`.
- `prepareVerifiedHeyLife` skips open turns with `turn.end > seconds - 1`, even after reaching MECT-B2's 30 s clip cap (`app.py` `clips_of` caps at `MAX_SECONDS = 30.0`), leaving a 3.09 s embed stall on long monologues.
- `apps/voice-identity/app.py` routes interactive `/transcribe` through `interactive_gate()` (without passing `gone=self.caller_gone`), but routes interactive `/embed-ranges` through the single background worker thread (`self.run`), where `embed_all` calls `wait_for_interactive_clear()` with default `dictation_only=False`.
- **Phase 3 ONNX INT8 A/B benchmark & graph inspection (`maaaaat/parakeet-ultra-onnx` @ `b21e41758e4fdcfeb90a7a9020db8728aa3a9b6d`):**
  - **Graph safety (non-VNNI AVX2):** `encoder-model.int8.onnx` (658 MB) has 29 FP32 `Conv`, 265 `MatMulNBits(bits=8, block_size=64, accuracy_level=4)`, 24 FP32 `MatMul`, **zero** `ConvInteger`/`MatMulInteger`/`DynamicQuantizeLinear`. `decoder_joint-model.int8.onnx` (69 MB) is **100% FP32** (`FLOAT` initializers only, 3 `MatMul`), using the `.int8.onnx` filename suffix solely for `onnx-asr`'s `quantization="int8"` loader. Immune to AVX2 16-bit `u8×s8` accumulator saturation.
  - **Real pendant audio parity (4 CPU threads, `onnx-asr 0.12.0` + `onnxruntime 1.31.0`):**
    - EN (n=8, 211 s vs MLX Parakeet Ultra): **3.72% median WER**, word ratio `1.018`, **0 truncations**, **0 ms median edge timestamp drift**, **33.2× RT**.
    - FR (n=8, 257 s vs MLX Parakeet Ultra): **5.38% median WER**, word ratio `1.027`, **0 truncations**, **40 ms median edge timestamp drift**, **34.9× RT**.
    - 109 s monologue (30 s sliced, matching `app.py`): **3.40 s** (32× RT), **1,313 MB RSS loaded / 2,089 MB peak RSS** with `enable_cpu_mem_arena=False` (vs 3,900 MB FP32; **763 MB** Parakeet disk vs 2,550 MB FP32).

## Architectural Decisions

1. **Skip phone-side STT for Hey Life:** Does not remove Parakeet from Windows hosts (normal recordings still need local STT), saves little on MLX Macs, and adds cross-platform locked-screen complexity.
2. **Drop `X-Prepare-Embeddings: 1` from Phase 1 (ponytail ultra, per plan review):** `expandedSampleRange` (`BOUNDARY_SLACK = 0.35 s`) frequently shifts edges after words arrive, causing `embed_once` SHA-256 misses and double MECT-B2 work, and synchronous pre-warming inside `/transcribe` can slow short MLX asks. Phase 2's speculative verify already overlaps both transcription and embedding with the quiet wait.
3. **Preserve all verification invariants verbatim:** `heyLifeCandidatesOf`, `heyLifeOwnerTextOf`, quiet-range checks (`quietIn`), `isPartlyUnconfirmed`, and send guards remain untouched.
4. **Replace Windows `"ultra"` with `maaaaat/parakeet-ultra-onnx` (`int8`) with clean upgrade reclamation:** Parity and non-VNNI AVX2 graph safety are verified above. Scope Windows revision ownership and reclaim superseded `parakeet-<choice>-*` directories after `verify` passes and before `collectSpeechFiles`.

## Milestones

- [x] Plan review · M01
  Independent plan review (`plan-review`) passed on Round 2 (2026-12-26). Folded in 3 implementation notes: `(PRAGMA data_version, _profile_cache_version.v)` + `voice_samples` stranger-insert trigger + skip cache setup while `inTransaction`; remove superseded Windows `parakeet-<choice>-*` after `writeJson(receipt)`; Android continuous-stream trigger at `1.0 s` (`SPEECH_PADDING_MS`) with `0.5 s` silence clock.
- [x] Phase 1: Server & identity speedups · M02
  Implemented in PR 1 (`t3/parallelize-wake-verification`). Verified: 102/102 voice-server tests (including `profiles.test.ts`, `hey-life-verified.test.ts`, `naming-incremental.test.ts`), 82/82 Python `test_contract.py`, `changed-lint` clear, `scrub: clean`. Measured `readProfiles` cache benchmark (4,000 rows): `25.12 ms -> 0.006 ms` (~3,950× faster).
  Affected files:
  - `apps/voice-server/src/speakers/profiles.ts`:
    - Deterministic per-connection cache for `readProfiles(db)` using SQLite `TEMP TABLE _profile_cache_version(v INTEGER)` and connection-scoped `TEMP TRIGGER`s on `AFTER INSERT`/`AFTER UPDATE`/`AFTER DELETE` of `people`, `owner_voice`, `voice_profiles`, `speaker_assignments`, plus `AFTER UPDATE`/`AFTER DELETE` of `voice_samples`.
    - Zero schema migration; catches direct test SQL and in-place `UPDATE`/`DELETE` outside `logChange`; participates in SQLite transactions so rollbacks revert `v` cleanly (forcing reload if a tx cached an uncommitted version); skips caching gracefully if the DB is read-only.
  - `apps/voice-identity/app.py`:
    1. Run interactive `/embed-ranges` directly inside `with interactive_gate():` calling `wait_for_interactive_clear(dictation_only=True)` (avoiding self-deadlock on `interactive_active >= 1`).
    2. Pass `gone=self.caller_gone` into interactive `transcribe(...)` and interactive `embed_all(...)`, catching `CallerGone` before `except Exception` and returning `None` cleanly so HTTP aborts stop CPU/GPU work immediately.
  - `apps/voice-server/src/naming/hey-life-verified.ts`:
    1. Pass `{ languages: mode === "hybrid" }` to interactive `transcribeBlock` (skipping VoxLingua107 in `local` mode; both language guards in `heyLifeOwnerTextOf` are strictly `mode === "hybrid"`).
    2. Forward `{ signal }` to `embedRanges(...)` in `checkVerifiedHeyLife` so aborted HTTP requests cancel identity-service embedding too.
    3. Fix `prepareVerifiedHeyLife` open-turn guard from `turn.end > seconds - 1` to `Math.min(range[1], range[0] + MAX_EMBED_SECONDS) > seconds - 1` (`MAX_EMBED_SECONDS = 30`, matching `app.py`'s `MAX_SECONDS`) so turns past 30 s embed while speech continues.
  - Verification & checks:
    - Unit tests for profile cache invalidation covering: `saveOwnerVoice`, `voiceProfiles` add/delete/in-place `UPDATE person_id`, `people` in-place `UPDATE is_owner`/delete, `speaker_assignments` in-place `UPDATE status/source/candidates`/delete, `voice_samples` update/delete, non-profile `events`/`turns` writes staying cached, rolled-back transaction invalidation, and read-only DB fallback.
    - Python contract tests (`apps/voice-identity/test_contract.py`) proving interactive `/embed-ranges` completes inside `interactive_gate()` without deadlocking while the background worker is blocked, and proving `caller_gone` aborts interactive `/transcribe` and `/embed-ranges`.
    - Voice-server tests (`hey-life-verified.test.ts`) proving `local` mode sends `X-Languages: 0`, `{ signal }` aborts `embedRanges`, and 30 s+ open turns embed during `prepareVerifiedHeyLife`.
    - Before/after A/B replay benchmark on read-only live archive asks asserting identical verdicts/transcripts and measuring latency deltas.
    - Independent PR review (`review-strict`), `bun run check`, and merge to `main`.
- [x] Phase 2: Speculative verify during quiet tail (iOS & Android) · M03
  Implemented in PR #5947 (merged `b6c318a4f3`) and follow-up repair PR (`t3/fix-heylife-intent-gaps`). Verified: 47/47 iOS `HeyLifeTests` (including 9 speculative tests covering quiet adoption, watchdog adoption, resumed speech cancel, soft-energy fallback, quiet/dictation block, post-adoption cancel, out-of-order page guard, same-ask second-wake cancel, and `HeyLifeLiveWords.speculativeVerifiedWords` keeping `isListening = true`) and 10/10 Android `HeyLifeLiveTest` unit tests (including all 6 speculative tests).
  Affected files:
  - `apps/ios/Kit/Sources/AudioPipeline/HeyLifeLiveWords.swift`, `apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift` + Kit tests.
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/heylife/HeyLifeLive.kt` + Android unit tests.
  - Design:
    - Keep `1.2 s` quiet confirmation (`HeyLifeSpeechEnd.quiet` / `QUIET_END_MS`) unchanged before changing phase to `.transcribing` or sending.
    - **iOS read-only snapshot (`HeyLifeLiveWords.swift`):** Add `speculativeVerifiedWords(ask:through:within:verify:)` that runs the exact same quiet/gap/contiguity guards and Ogg mux as `verifiedWords(...)`, **without** setting `isListening = false`, bumping `generation`, or cancelling live hearings — so resumed speech keeps appending packets uninterrupted.
    - **Trigger (both platforms):** While `.listening`, once `canEnd` (`spoken >= 0.5 s`) and silence past `lastLoud` reaches `>= 0.5 s` (either observed on a live page with `pageEnd - lastLoud >= 0.5 s`, or via a wall-clock timer at `max(0, 0.5 - quietSoFar)` when firmware VAD stops pages), launch at most one in-flight speculative verify over audio up to `min(availableEnd, lastLoud + speechPadding)`. Cancel immediately if speech resumes, a new wake arrives, dictation opens, or quiet range overlaps.
    - **Strict adoption rule when `1.2 s` quiet (or watchdog) confirms:**
      1. Re-check `isQuiet` (covering the confirmed full span) and `isDictating` at adoption time (`1.2 s`).
      2. Adopt the speculative task/verdict **only if**:
         - Its `through` already covered `>= lastLoud + speechPadding` (`1.0 s`), **OR**
         - **Zero new packets arrived** past the speculative `through` (firmware VAD pause / `silenceWatchdog`, where normal `cut()` sends the exact same audio), **OR**
         - *(iOS only, which has per-100 ms Silero probabilities `frames`)* Every 100 ms frame received in `(speculativeThrough ..< min(pageEnd, lastLoud + speechPadding))` had probability `< 0.1` (strict silence, ensuring no softly trailing syllable was clipped).
      3. Otherwise discard the speculative verdict and run the normal `cut()` verification over full `lastLoud + speechPadding`.
  - Verification & checks:
    - Swift Kit tests (on Mac mini / hosted CI) & Android Gradle unit tests (`./gradlew testDebugUnitTest assembleDebug`) proving: (1) latency win on quiet-confirmed & watchdog-confirmed asks, (2) resumed speech at 0.7 s / 1.0 s cancels speculative verify AND keeps live packet capture intact (`isListening` stays true on iOS), (3) a soft frame `>= 0.1` on iOS or new packets before `1.0 s` on Android rejects adoption and falls back to full `speechPadding` verify, (4) quiet-range / dictation started between 0.5 s and 1.2 s blocks adoption.
    - Independent PR review (`review-strict`), checks, and merge to `main`.
- [x] Phase 3: Lightweight Windows Parakeet Ultra INT8 (`maaaaat/parakeet-ultra-onnx`) · M04
  Implemented in PR 1 (`t3/parallelize-wake-verification`). Verified: ONNX graph audit (`MatMulNBits` bits=8 block_size=64 accuracy_level=4, FP32 `Conv` & FP32 `decoder_joint-model.int8.onnx`), real pendant audio A/B (EN 3.72% / FR 5.38% median WER vs MLX, 0 truncations, 32–35× RT, 2,089 MB peak RSS vs 3,900 MB FP32, 1.29 GB total Windows download vs 3.08 GB), `speech-windows.test.ts` (including revision-upgrade reclamation & `app.py` pin sync), 82/82 `test_contract.py`.
  Affected files:
  - `apps/voice-identity/app.py` & `apps/voice-identity/test_contract.py`:
    - Update `PARAKEET_ONNX` entries to carry optional quantization (`"int8"` for `"ultra"` pinned to `maaaaat/parakeet-ultra-onnx` @ `b21e41758e4fdcfeb90a7a9020db8728aa3a9b6d` with 4 files `config.json`, `vocab.txt`, `encoder-model.int8.onnx`, `decoder_joint-model.int8.onnx`; `"v3"` stays FP32).
    - Pass `quantization` to `onnx_asr.load_model` and set `options.enable_cpu_mem_arena = False` in `OnnxParakeet` (measured 121 MB lower peak RSS and slightly faster on 109 s sliced audio).
  - `apps/server/src/host/platform/speech-windows.ts` & `apps/server/src/host/platform/speech-windows.test.ts`:
    - Update `DOWNLOAD_BYTES.ultra` to the exact byte total of `maaaaat` INT8 + shared models (~1.29 GB, verified from pinned repo sizes) and adjust `NEEDS.ultra.freeGb` if warranted.
    - Scope `bytesUnder` / `isSpeechModelCached` / `collectSpeechFiles` to the **active pinned revision folder** for `choice` (matching `app.py`'s `parakeet-<choice>-<rev>` folder, or reading the target folder from `app.py` / shared constant), and in `installLocked`, after `verifySpeechFiles` passes and before `collectSpeechFiles`, remove superseded `parakeet-<choice>-*` folders so upgrades reclaim the 2.55 GB of dead FP32 weights and never strand them in `active.json`.
  - `docs/voice/research/lightweight-eu-stt.md`: append measured real-clip A/B numbers (aggregate stats only, zero private content).
  - Verification & checks:
    - Python contract tests (`apps/voice-identity/test_contract.py`), `speech-windows.test.ts` (including a new upgrade test from legacy `parakeet-ultra-<oldrev>` to new revision verifying progress accounting, old folder cleanup, and clean `active.json`), hosted CI (`portable.yml`), independent PR review, and merge to `main`.
- [x] Closeout & intent verification · M05
  - Independent Round 1 intent verification passed Phase 1, Phase 3, and GitHub issue hygiene, and caught 1 iOS edge case (`HeyLifeRun.follow(_:)` not cancelling an in-flight speculative check immediately when a second wake joined the same ask, plus direct `cancelSpeculative()` in `case .cancelled:`) and 2 missing test-execution proofs (`HeyLifeLiveWords.speculativeVerifiedWords` blocked by unrelated `main` build error in `AudioPipelineTests.swift:517`, and Android `HeyLifeLiveTest` blocked on CI by unrelated `main` errors in `OpenRouterModelPicker.kt:197` / `MemoryReceipt.kt:131`).
  - Repaired in `t3/fix-heylife-intent-gaps` with executable proof for both `HeyLifeTests` (47/47) and `HeyLifeLiveTest` (10/10), followed by Round 2 blind intent verification.

## Outcome

- **Phase 1 (PR #5943, `b2e98419c0`):** Deterministic `readProfiles(db)` SQLite temp-trigger + `PRAGMA data_version` cache (`25.12 ms -> 0.006 ms` on 4,000 rows), interactive `/embed-ranges` bypassing the background worker queue via `interactive_gate()` with `dictation_only=True` and HTTP abort (`caller_gone` + `{ signal }`), `local`-mode `X-Languages: 0`, and 30 s open-turn cap fix in `prepareVerifiedHeyLife`.
- **Phase 2 (PR #5947, `b6c318a4f3` + repair PR):** Read-only speculative verification during the 0.5 s–1.2 s quiet tail on iOS and Android while preserving `1.2 s` quiet confirmation, `1.0 s` `speechPadding`, quiet/dictation blocks, and cancel propagation.
- **Phase 3 (PR #5943, `b2e98419c0`):** Windows `ultra` switched to ready-made blockwise 8-bit `maaaaat/parakeet-ultra-onnx` (`MatMulNBits` bits=8 block_size=64, FP32 `Conv` & FP32 decoder/joint, safe on non-VNNI AVX2; 1.29 GB total download vs 3.08 GB, 2,089 MB peak RSS vs 3,900 MB, 32–35× RT, 3.72% EN / 5.38% FR median WER vs MLX) with revision-scoped Windows upgrade reclamation.
- **Remaining physical hardware caveats (acknowledged):** Live physical non-VNNI AVX2 Windows laptop wall-clock timing and live physical iPhone + pendant BLE walk cannot be executed from this Mac.

## Plan Review History

- **Round 1 (`Plan: reshape`, 2026-12-26):** Raised 8 blockers: (1) `/embed-ranges` self-deadlock on `wait_for_interactive_clear()` inside `interactive_gate()` + missing `caller_gone` on interactive `/transcribe` and `{ signal }` on `embedRanges`; (2) `X-Prepare-Embeddings` misses `expandedSampleRange` and slows short asks; (3) `cleanClipRange` doesn't cap at 30 s (`clips_of` does); (4) `readProfiles` heuristic cache misses in-place `UPDATE`s/`DELETE`s; (5) `HeyLifeLiveWords.verifiedWords` sets `isListening = false` killing live capture; (6) `speechPadding` safety gap on Android / firmware-VAD pause; (7) Windows upgrade strands 2.55 GB old `parakeet-ultra-*` in `active.json` and breaks progress; (8) `decoder_joint-model.int8.onnx` naming + non-VNNI AVX2 op verification. All 8 addressed above.
