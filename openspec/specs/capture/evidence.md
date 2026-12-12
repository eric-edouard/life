# Record and bring in history evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J015

Connect a recorder or replace one with audio still outstanding

Evidence: [ReplaceSheet.swift](../../../apps/ios/Life/Pendant/ReplaceSheet.swift), [PairPendantSheet.swift](../../../apps/ios/Life/Pendant/PairPendantSheet.swift), [ConnectionMachine.swift](../../../apps/ios/Kit/Sources/Capture/ConnectionMachine.swift)

Related tests: [NotOnTheMacTests.swift](../../../apps/ios/Kit/Tests/UploadTests/NotOnTheMacTests.swift)

## LIFE-J016

Check recording status and respond to a warning

Evidence: [IncidentCards.swift](../../../apps/ios/Life/Pendant/IncidentCards.swift), [RecordingWidget.swift](../../../apps/ios/Widgets/RecordingWidget.swift), [PendantScreen.swift](../../../apps/ios/Life/Pendant/PendantScreen.swift), [LifeWatchApp.swift](../../../apps/ios/Watch/App/LifeWatchApp.swift), [PendantIntents.swift](../../../apps/ios/Life/Intents/PendantIntents.swift)

Related tests: [FreezeWatchTests.swift](../../../apps/ios/Kit/Tests/CaptureTests/FreezeWatchTests.swift)

## LIFE-J057

Resolve conflicting recorder copies or acknowledge an unreadable gap

Evidence: [PageSink.swift](../../../apps/ios/Kit/Sources/SourceStore/PageSink.swift), [IncidentCards.swift](../../../apps/ios/Life/Pendant/IncidentCards.swift)

Related tests: [SourceStoreTests.swift](../../../apps/ios/Kit/Tests/SourceStoreTests/SourceStoreTests.swift)

## LIFE-J017

Pause or resume from the phone, wrist or voice

Evidence: [FaceIntents.swift](../../../apps/ios/Watch/Shared/FaceIntents.swift), [PendantIntents.swift](../../../apps/ios/Life/Intents/PendantIntents.swift), [RecordingControl.swift](../../../apps/ios/Kit/Sources/Capture/RecordingControl.swift), [RecordingControl.swift](../../../apps/ios/Widgets/RecordingControl.swift), [PhoneLink.swift](../../../apps/ios/Watch/App/PhoneLink.swift), [WatchRelay.swift](../../../apps/ios/Life/Pendant/WatchRelay.swift), [DrainCoordinator.swift](../../../apps/ios/Kit/Sources/Capture/DrainCoordinator.swift)

Related tests: [RecordingControlTests.swift](../../../apps/ios/Kit/Tests/CaptureTests/RecordingControlTests.swift)

## LIFE-J018

Catch up after disconnection or a restart

Evidence: [speech.ts](../../../apps/voice-server/src/routes/speech.ts), [ServerClient+Upload.swift](../../../apps/ios/Kit/Sources/ServerAPI/ServerClient+Upload.swift), [Uploader.swift](../../../apps/ios/Kit/Sources/Upload/Uploader.swift), [PageSink.swift](../../../apps/ios/Kit/Sources/SourceStore/PageSink.swift), [BootReceiver.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/BootReceiver.kt), [Outbox.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Outbox.kt), [DrainCoordinator+Drain.swift](../../../apps/ios/Kit/Sources/Capture/DrainCoordinator+Drain.swift), [PendantIntents.swift](../../../apps/ios/Life/Intents/PendantIntents.swift), [Sheets.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Sheets.kt), [OmiDrain.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/OmiDrain.kt), [SyncService.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/SyncService.kt), [Uploader.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Uploader.kt)

Related tests: [DrainBackpressureTests.swift](../../../apps/ios/Kit/Tests/CaptureTests/DrainBackpressureTests.swift), [DrainResumeTimeoutTests.swift](../../../apps/ios/Kit/Tests/CaptureTests/DrainResumeTimeoutTests.swift), [PairingFenceTests.swift](../../../apps/ios/Kit/Tests/UploadTests/PairingFenceTests.swift), [BackgroundSyncTests.swift](../../../apps/ios/Kit/Tests/CaptureTests/BackgroundSyncTests.swift), [DrainedRunTest.kt](../../../apps/android/app/src/test/kotlin/com/ericedouard/life/DrainedRunTest.kt), [OutboxTest.kt](../../../apps/android/app/src/test/kotlin/com/ericedouard/life/OutboxTest.kt), [SyncSettingTest.kt](../../../apps/android/app/src/test/kotlin/com/ericedouard/life/SyncSettingTest.kt)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `DrainedRunTest.kt`, `OutboxTest.kt`, `SyncSettingTest.kt`.

## LIFE-J019

Keep dictation and audible playback out of transcripts

Evidence: [quiet-dictation.ts](../../../apps/voice-server/src/mac/quiet-dictation.ts), [Helper.swift](../../../apps/voice-quiet/Sources/QuietCore/Helper.swift), [PlaybackStore.swift](../../../apps/ios/Life/Playback/PlaybackStore.swift)

Guides: [README.md](../../../apps/voice-quiet/README.md)

Related tests: [PlaybackQuietTests.swift](../../../apps/ios/Kit/Tests/AudioPipelineTests/PlaybackQuietTests.swift)

## LIFE-J003

Identify a speaker despite an earlier failed sample

Evidence: [voice-naming.ts](../../../apps/server/src/memory/people/voice-naming.ts), [VoicesFullScreenContent.swift](../../../apps/ios/Life/Items/VoicesFullScreenContent.swift)

Related tests: [excerpts.test.ts](../../../apps/voice-server/src/naming/excerpts.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

Case notes: [Reconciliation](../../../docs/research/2026-12-12-product-discovery/reconciliation.md#life-j003).

iOS examples: `testNamingAVoice`.

## LIFE-J020

Include visits, sleep and workouts

Evidence: [apple-health.ts](../../../apps/voice-server/src/routes/apple-health.ts), [AppleHealthReader.swift](../../../apps/ios/Life/Health/AppleHealthReader.swift), [LocationRecorder.swift](../../../apps/ios/Life/Pendant/LocationRecorder.swift), [voice-server-places.ts](../../../apps/server/src/sources/voice-server/voice-server-places.ts)

Related tests: [apple-health.test.ts](../../../apps/server/src/sources/health/apple-health.test.ts)

## LIFE-J021

Review device use and call history

Evidence: [screen.ts](../../../apps/server/src/sources/screen/screen.ts), [phone.ts](../../../apps/server/src/sources/phone/phone.ts)

Related tests: [activity-days.test.ts](../../../apps/server/src/memory/units/activity-days.test.ts)

## LIFE-J022

Select sources and how far back to read

Evidence: [FarStep.swift](../../../apps/mac/Sources/LifeApp/SetupSteps/FarStep.swift), [source-registry.ts](../../../apps/server/src/memory/units/source-registry.ts), [voice-server-feed.ts](../../../apps/server/src/sources/voice-server/voice-server-feed.ts), [github.ts](../../../apps/server/src/sources/github/github.ts), [backfill.ts](../../../apps/server/src/host/night/backfill.ts)

Related tests: [source-registry.test.ts](../../../apps/server/src/memory/units/source-registry.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `source-registry.test.ts`.

## LIFE-J023

Bring in exported assistant and messaging histories

Evidence: [assistants.ts](../../../apps/server/src/sources/assistants/assistants.ts), [assistants-exports.ts](../../../apps/server/src/sources/assistants/assistants-exports.ts)

Related tests: [assistants.test.ts](../../../apps/server/src/sources/assistants/assistants.test.ts), [instagram-export.test.ts](../../../apps/server/src/sources/instagram/instagram-export.test.ts), [whatsapp-export.test.ts](../../../apps/server/src/sources/whatsapp/whatsapp-export.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `assistants.test.ts`, `instagram-export.test.ts`, `whatsapp-export.test.ts`.

## LIFE-J024

Recover earlier versions of notes and messages

Evidence: [MessageVersions.swift](../../../apps/ios/Life/Messaging/MessageVersions.swift), [archive-store.ts](../../../apps/server/src/sources/archive/archive-store.ts)

Related tests: [archive-store.test.ts](../../../apps/server/src/sources/archive/archive-store.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `archive-store.test.ts`.
