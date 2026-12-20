# Composer Dictation Live Preview & One-Row Fold [IMPLEMENTING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/dictation-live-preview-composer
Thread: 30b3c187-7ac7-4dd7-b3da-267ee2e8be5b

## Objective

Give composer dictation (`AskComposer`) two clean, intentional experiences based on whether the active `phone.dictation` mode actually supports fast, high-quality live preview:

1. **Mac Parakeet Ultra (`host`) — stabilized, non-jumping live preview:**
   - Stream accumulated Ogg Opus previews to `POST /dictation/composer` (`X-Preview: 1`) at 450 ms cadence.
   - Commit preview words strictly **append-only** via LocalAgreement-2 (`StablePreview`):
     - Words only appear once two consecutive hypotheses agree on them, and once committed they never mutate, retract, or jump on subsequent tail corrections.
     - Tracks a `consumed` hypothesis cursor (with ±2 anchor alignment) so cumulative earlier merges/contractions never drift.
     - Strips trailing pause punctuation (`.,;:`) when committing the final token of a hypothesis so a thinking pause never commits a permanent stray period mid-sentence.
   - Newly committed words sweep in left-to-right via `DictationPreview`'s `PreviewInk` glyph renderer.
   - On Stop/Send, the complete final transcript lands cleanly in the draft as before.

2. **Apple on-device (`apple`) and Remote MAI (`remote`) — highest-accuracy non-live dictation with 1-row folded composer:**
   - Keep Apple on-device as batch full-utterance `SpeechTranscriber(preset: .transcription)` after Stop (no live streaming, preserving highest accuracy).
   - Remove Remote MAI live preview end-to-end (phone + `voice-server`): `hasLivePreview = false`, drop `takeIncrementalPreviewAudio` / `PreviewStrategy` / unused `LiveWord` / remote `previewWords`, and ignore `X-Preview` on `POST /dictation/composer/remote` (updating `openapi.json` and tests) so identical retries hit the retry cache and no extra MAI calls are billed.
   - When dictating in any mode without live preview (`!dictation.hasLivePreview`):
     - **Empty draft:** keep the composer folded in **1-row mode** (`[✕] [DictationStream waveform] [Stop/Send]`), hiding the `TextField` placeholder and mounting no `DictationPreview`. Dim the waveform with `Metrics.Opacity.earlier` during `.writing` while waiting for the final transcript.
     - **Non-empty draft:** keep 2-row mode with the existing `TextField` draft visible on top (non-interactive while dictating, never replaced by `"Listening…"`) and `[✕] [DictationStream] [Stop/Send]` on the bottom row.
   - **Typing / focusing placeholder:** unchanged — focusing the placeholder still expands into 2-row typing mode.

## Affected Callers & Files

- `apps/ios/Kit/Sources/FieldDictation/Dictation.swift` — collapse `PreviewStrategy` into a single `hasLivePreview: Bool`; remove superseded `incrementalPreviewAudio`, `maxIncrementalPreviews`, `liveWords`.
- `apps/ios/Kit/Sources/FieldDictation/Dictation+Streaming.swift` — add `StablePreview` (LocalAgreement-2 append-only committer with `consumed` cursor, ±2 anchor alignment, and tail pause-punctuation stripping).
- `apps/ios/Kit/Sources/FieldDictation/DictationDestination.swift` — set `hasLivePreview = isComposer` for `.pairedHost` (450 ms cadence), `false` for `.appleOnDevice` and `.remote`.
- `apps/ios/Kit/Sources/FieldDictation/LiveWord.swift` — delete (superseded, unused by any view).
- `apps/ios/Kit/Sources/AudioPipeline/DictationRecording.swift` & `apps/ios/Life/Dictation/DictationCapture.swift` — remove superseded `takeIncrementalPreviewAudio()` / `incrementalPreviewAudio`.
- `apps/ios/Life/Dictation/Dictating.swift` — drop dead remote `previewWords` closure; wire `E2EComposer.mode`.
- `apps/ios/Kit/Sources/LifeThreadState/Thread/Composer.swift` — rename `Composer.isStacked(isDictating:...)` to `Composer.isStacked(showsDictationPreview:isFocused:text:)`.
- `apps/ios/Life/Field/AskComposer.swift` — stack on dictation only when `showsDictationPreview` (`isDictationShown && dictation.hasLivePreview`); hide `TextField` only when `showsDictationPreview || (isDictationShown && text.isEmpty)`; dim `run.stream` with `Metrics.Opacity.earlier` during `.writing`.
- `apps/voice-server/src/routes/field-dictation.ts`, `apps/voice-server/src/transcribe/field-dictation.ts`, `apps/voice-server/openapi.json`, `apps/voice-server/src/routes/composer-dictation.test.ts` — remove remote `X-Preview` path and update OpenAPI description/tests.
- `apps/ios/Life/E2E/E2EComposer.swift` & `apps/ios/LifeE2E/ComposerMotionTests.swift` — update live-preview stability test and add `testNoPreviewModeFoldsToOneRowWhenEmptyAndKeepsExistingDraft()` exercising the 1-row fold on a real iOS Simulator.
- Docs: `docs/voice/processing.md`, `docs/voice/SECURITY.md`, `docs/glossary.md`.

## Decisions & Plan Review Resolutions

- **Keep Apple on-device non-live (owner confirmed 2026-12-20):** Batch `SpeechTranscriber(.transcription)` after Stop gives higher accuracy than progressive streaming.
- **Preview punctuation is intentionally lossy:** `StablePreview` strips trailing pause punctuation (`.,;:`) at the hypothesis tail so thinking pauses never commit a stray mid-sentence period (`"the. blue"`). Real sentence-ending periods at pauses may therefore be omitted in the live preview until the complete final transcript lands on Stop and restores exact punctuation.
- **Fable plan-review rounds 1–2 — blockers resolved:**
  1. **Pause period:** `StablePreview` strips trailing pause punctuation (`.,;:`) on the hypothesis's final token at commit, covered by unit test.
  2. **Anchor drift + realistic hypothesis trace:** replaced `committed.count` offset with tracked `consumed` cursor so 3+ cumulative earlier merges never drift; tested with multi-tick pause/correction/3-merge sequence.
  3. **Checks & E2E proof:** fixed filter to `LifeConnectorTests`, updated `testLongPreviewGrowsAboveTheControlsAndFollowsTheLastLine` for append-only tail-punctuation expectations, and added `testNoPreviewModeFoldsToOneRowWhenEmptyAndKeepsExistingDraft()` verifying focus stacking, 1-row fold when dictating empty, 2-row restack when final lands, and existing-draft visibility (`field.value == final` above `stop.frame.minY`).
  4. **Voice-server parity:** removed `X-Preview` on `/dictation/composer/remote`, updated `openapi.json` and `composer-dictation.test.ts`, and dropped dead remote `previewWords` in `Dictating.swift`. Also folded in both Ponytail cleanups (`hasLivePreview: Bool`, `Metrics.Opacity.earlier`, and removing dead `composerRemote` check in `.pairedHost`).

## Verification Checks

1. `swift test --package-path apps/ios/Kit --scratch-path .build/kit --filter FieldDictationTests` & `--filter LifeConnectorTests` & `--filter AudioPipelineTests`
2. `bun test apps/voice-server/src/routes/composer-dictation.test.ts scripts/gates/phone-views-render.test.ts scripts/gates/design-decisions.test.ts`
3. `xcodebuild -project apps/ios/Life.xcodeproj -scheme Life -configuration Release -destination 'generic/platform=iOS Simulator' build -quiet`
4. `bun run e2e:phone ComposerMotionTests` (exercises stabilized live preview and 1-row no-preview fold on iOS Simulator)
5. Independent plan review pass by Fable (`claude-fable-5-2`), then independent PR review before landing on `main`.

## Milestones

- [x] Implement stabilized preview, 1-row fold, and voice-server cleanup · M01
- [x] Independent plan review pass by Fable · M02
- [x] Verify Kit tests, voice-server tests, gates, Release build, and ComposerMotionTests E2E · M03
- [ ] Open PR, run independent PR review, and land on main · M04
