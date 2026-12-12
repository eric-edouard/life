# Verification on 12 December 2026

[Findings](index.md) · [Life 118a861c3](https://github.com/eric-edouard/life/tree/118a861c3ea659a7d6d77cdaeb43423b39b86498)

All runs below used synthetic inputs. Earlier [discovery runs](tests.md) and [four initial cases](reconciliation.md) overlap with this pass and are excluded from these counts. A passing file can test only part of a journey.

## Server and voice

Three isolated Bun batches passed 527 tests across 61 files, with zero failures. To repeat a batch, pass its listed paths to `bun test --isolate`.

### 260 passing tests

- [apps/server/src/host/cards/decision-push.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/cards/decision-push.test.ts)
- [apps/server/src/host/acts/change-todo-item.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/acts/change-todo-item.test.ts)
- [apps/server/src/host/messaging/network-sign-in.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/messaging/network-sign-in.test.ts)
- [apps/server/src/host/messaging/chat-list.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/messaging/chat-list.test.ts)
- [apps/server/src/host/messaging/chat-sync.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/messaging/chat-sync.test.ts)
- [apps/server/src/host/messaging/sign-in.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/messaging/sign-in.test.ts)
- [apps/server/src/host/outputs/past-calendar.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/outputs/past-calendar.test.ts)
- [apps/server/src/host/backups/export.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/backups/export.test.ts)
- [apps/server/src/desk/wakes/owner-holds.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/wakes/owner-holds.test.ts)
- [apps/server/src/desk/wakes/hand-out.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/wakes/hand-out.test.ts)
- [apps/server/src/desk/wakes/worker-steer.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/wakes/worker-steer.test.ts)
- [apps/server/src/desk/wakes/arrival-route.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/wakes/arrival-route.test.ts)
- [apps/server/src/memory/appointments/calendar-events.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/appointments/calendar-events.test.ts)
- [apps/server/src/memory/units/source-registry.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/units/source-registry.test.ts)
- [apps/server/src/memory/reads/past-events.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/reads/past-events.test.ts)
- [apps/server/src/sources/archive/archive-store.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/archive/archive-store.test.ts)
- [apps/server/src/sources/assistants/assistants.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/assistants/assistants.test.ts)
- [apps/server/src/sources/health/apple-health.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/health/apple-health.test.ts)
- [apps/server/src/sources/contacts/google-contacts.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/contacts/google-contacts.test.ts)
- [apps/server/src/sources/voice-server/voice-server-feed.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/voice-server/voice-server-feed.test.ts)
- [apps/server/src/sources/instagram/instagram-export.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/instagram/instagram-export.test.ts)
- [apps/server/src/sources/whatsapp/whatsapp-export.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/whatsapp/whatsapp-export.test.ts)
- [apps/server/src/host/http/tools/instruction-tools.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/http/tools/instruction-tools.test.ts)
- [apps/server/src/host/http/tools/setting-tools.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/http/tools/setting-tools.test.ts)
- [apps/server/src/host/http/tools/reads-cannot-write.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/http/tools/reads-cannot-write.test.ts)
- [apps/server/src/host/http/tools/messaging-tools.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/http/tools/messaging-tools.test.ts)
- [apps/server/src/host/http/tools/pairing-tools.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/http/tools/pairing-tools.test.ts)
### 155 passing tests

- [apps/server/src/payments/money.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/payments/money.test.ts)
- [apps/server/src/host/watcher/describe-photos.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/watcher/describe-photos.test.ts)
- [apps/server/src/host/cards/draft-files.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/cards/draft-files.test.ts)
- [apps/server/src/host/http/web-address.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/http/web-address.test.ts)
- [apps/server/src/host/windows/tray.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/windows/tray.test.ts)
- [apps/server/src/host/windows/update.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/windows/update.test.ts)
- [apps/server/src/host/windows/setup-server.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/windows/setup-server.test.ts)
- [apps/server/src/host/outputs/spending.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/outputs/spending.test.ts)
- [apps/server/src/host/outputs/appointments-calendar-time.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/outputs/appointments-calendar-time.test.ts)
- [apps/server/src/desk/moves/continue-on-mac.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/moves/continue-on-mac.test.ts)
- [apps/server/src/memory/ledger/instructions.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/ledger/instructions.test.ts)
- [apps/server/src/memory/ledger/apply-instruction.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/ledger/apply-instruction.test.ts)
- [apps/server/src/memory/reads/screen-blocks.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/reads/screen-blocks.test.ts)
- [apps/server/src/memory/reads/payments-read.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/reads/payments-read.test.ts)
- [apps/server/src/memory/reads/payments.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/memory/reads/payments.test.ts)
- [apps/server/src/sources/tests/chat-voice-notes.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/tests/chat-voice-notes.test.ts)
- [apps/server/src/sources/bridges/bridged.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/bridges/bridged.test.ts)
- [apps/server/src/sources/notes/notes.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/notes/notes.test.ts)
- [apps/server/src/sources/screen/screen.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/screen/screen.test.ts)
- [apps/server/src/sources/imessage/imessage-chats.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/imessage/imessage-chats.test.ts)
- [apps/server/src/sources/photos/photos.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/photos/photos.test.ts)
### 112 passing tests

- [apps/voice-server/src/routes/voice-notes.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/voice-server/src/routes/voice-notes.test.ts)
- [apps/voice-server/src/routes/apple-health.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/voice-server/src/routes/apple-health.test.ts)
- [apps/voice-server/src/routes/field-dictation.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/voice-server/src/routes/field-dictation.test.ts)
- [apps/voice-server/src/routes/speakers.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/voice-server/src/routes/speakers.test.ts)
- [apps/server/src/host/agents/agent-post-repos.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/agents/agent-post-repos.test.ts)
- [apps/server/src/host/windows/setup-state.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/windows/setup-state.test.ts)
- [apps/server/src/host/night/backfill.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/night/backfill.test.ts)
- [apps/server/src/host/night/processing-steps.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/night/processing-steps.test.ts)
- [apps/server/src/host/night/nightly.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/night/nightly.test.ts)
- [apps/server/src/host/messaging/chat-open-link.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/host/messaging/chat-open-link.test.ts)
- [apps/server/src/desk/moves/agent-moves.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/moves/agent-moves.test.ts)
- [apps/server/src/sources/mail/gmail-archive.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/mail/gmail-archive.test.ts)
- [apps/server/src/sources/tests/copier-passes.test.ts](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/sources/tests/copier-passes.test.ts)

## Running agent during takeover

An additional temporary Bun test passed 11 assertions. Use the fake running worker from [the steering tests](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/wakes/worker-steer.test.ts) and the [held-matter fixture](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/server/src/desk/wakes/owner-holds.test.ts). Bind its assignment to the seeded matter. Take control during the first open turn. Queue a chat arrival and run the steering step. Expect zero deliveries. Queue the owner's words and steer again. Expect the same open turn, one delivery of the words and the chat still unhanded. Hand back and steer twice. Expect the waiting chat handed once and two deliveries total. This was a one-off probe, outside the permanent suite.

## Client logic

- Swift on macOS · 734 tests passed across eight test runs. This exercises the shared packages. The simulator, notification system, physical recorder and Watch were not used.
- Android · 48 tests passed across nine JUnit reports, no failures, errors or skips. The Gradle unit-test task ran. A physical device, Bluetooth session and the installed Android UI were not exercised.

```sh
swift test --package-path apps/ios/Kit --jobs 6 --filter 'LifeConnectorTests|LifeOnboardingTests|MacReachTests|DictationPressTests|GlanceTests|PlaybackQuietTests|RecordingControlTests|BackupTests|PairingFenceTests|DrainResumeTimeoutTests|DrainBackpressureTests|BackgroundSyncTests'
(cd apps/android && ./gradlew --no-daemon --max-workers=4 testDebugUnitTest)
```

### Android suites

- [AttemptTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/AttemptTest.kt)
- [DrainedRunTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/DrainedRunTest.kt)
- [OmiTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/OmiTest.kt)
- [OutboxTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/OutboxTest.kt)
- [PairingTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/PairingTest.kt)
- [SyncSettingTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/SyncSettingTest.kt)
- [ThreadModelTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/ThreadModelTest.kt)
- [ConnectorTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/connector/ConnectorTest.kt)
- [LifeWireTest.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/test/kotlin/com/ericedouard/life/connector/LifeWireTest.kt)

## iPhone UI scenarios · source only

No UI test below ran. The gallery launch and two sample controls exercise development fixtures. Even a successful fixture run would leave the live service boundary open.

| Scenario                                                                                                                                                     | Related journey          | Scope      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ | ---------- |
| [PairByLink](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L8)                             | [J008](journeys.md#j008) | UI fixture |
| [BadPairingKeepsTheOld](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L22)                 | [J008](journeys.md#j008) | UI fixture |
| [NoTabBarUntilPaired](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L40)                   | [J008](journeys.md#j008) | UI fixture |
| [ColdLaunchLandsOnLife](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L51)                 | [J032](journeys.md#j032) | UI fixture |
| [AMessageLinkOpensEvidence](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L63)             | [J025](journeys.md#j025) | UI fixture |
| [TheListShowsItsRowsAndTheBadge](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L93)        | [J038](journeys.md#j038) | UI fixture |
| [AChatLinkInAnAnswerOpensTheChat](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L109)      | [J038](journeys.md#j038) | UI fixture |
| [AChatLinkInACardOpensTheChat](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L118)         | [J038](journeys.md#j038) | UI fixture |
| [AChatDeepLinkOpensTheChat](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L130)            | [J038](journeys.md#j038) | UI fixture |
| [ASwipeOnAPhotoRepliesAndNeverOpensIt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L138) | [J042](journeys.md#j042) | UI fixture |
| [EachFieldKeepsItsWords](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L153)               | [J032](journeys.md#j032) | UI fixture |
| [SettingsChangeOneSetting](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L179)             | [J012](journeys.md#j012) | UI fixture |
| [SettingsMacStepAndPairedApp](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L201)          | [J009](journeys.md#j009) | UI fixture |
| [SendADraft](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L215)                           | [J001](journeys.md#j001) | UI fixture |
| [TheDraftCardsRhythm](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L225)                  | [J001](journeys.md#j001) | UI fixture |
| [NotSent](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L243)                              | [J001](journeys.md#j001) | UI fixture |
| [DroppedMidSend](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L259)                       | [J001](journeys.md#j001) | UI fixture |
| [NoUndoOnAnIMessage](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L273)                   | [J045](journeys.md#j045) | UI fixture |
| [UndoThenDelete](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L289)                       | [J045](journeys.md#j045) | UI fixture |
| [RateTheAnswer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L306)                        | [J034](journeys.md#j034) | UI fixture |
| [SteerWhileAnswering](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L324)                  | [J034](journeys.md#j034) | UI fixture |
| [PersonAsTheAnswer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L355)                    | [J004](journeys.md#j004) | UI fixture |
| [SeveralPicksInOneAnswer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L373)              | [J002](journeys.md#j002) | UI fixture |
| [SkipAWhoCard](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L392)                         | [J004](journeys.md#j004) | UI fixture |
| [AQuoteSaysWhereItCameFrom](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L407)            | [J025](journeys.md#j025) | UI fixture |
| [OutdatedWhileOpen](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L428)                    | [J002](journeys.md#j002) | UI fixture |
| [AnswerOffline](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L444)                        | [J035](journeys.md#j035) | UI fixture |
| [FlushOnce](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L462)                            | [J035](journeys.md#j035) | UI fixture |
| [FlushAfterOutdated](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L480)                   | [J035](journeys.md#j035) | UI fixture |
| [QueueTiedToItsLife](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L499)                   | [J035](journeys.md#j035) | UI fixture |
| [TheFactLeadsAndItsWebSourceOpens](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L522)     | [J025](journeys.md#j025) | UI fixture |
| [APlaceOpensInTheMapsAppThePhoneHas](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L536)   | [J026](journeys.md#j026) | UI fixture |
| [PersonAndMatterPages](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L551)                 | [J026](journeys.md#j026) | UI fixture |
| [UnderWayRowOpensItsMatter](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L576)            | [J026](journeys.md#j026) | UI fixture |
| [DraftFileOpensFullPage](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L591)               | [J001](journeys.md#j001) | UI fixture |
| [PhraseFillsItsTurn](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L610)                   | [J058](journeys.md#j058) | UI fixture |
| [OutOfReachIsATurn](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L632)                    | [J010](journeys.md#j010) | UI fixture |
| [OpenAndCloseFromPaintbrush](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L653)           | Excluded                 | Gallery    |
| [KeyboardAndLongAnswer](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L669)                | [J032](journeys.md#j032) | UI fixture |
| [TheTabsNeverCoverTheField](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L710)            | [J032](journeys.md#j032) | UI fixture |
| [NamingAVoice](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L736)                         | [J003](journeys.md#j003) | UI fixture |
| [AFilterPillPressedByItsLabel](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L750)         | [J038](journeys.md#j038) | Gallery    |
| [TheHeadsOpenLinkTakesATap](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeE2E/Flows.swift#L767)            | [J041](journeys.md#j041) | Gallery    |
