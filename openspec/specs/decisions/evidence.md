# Ask Life and make decisions evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J032

Start or revisit a conversation and supply files or photos

Evidence: [AskComposer.swift](../../../apps/ios/Life/Field/AskComposer.swift), [ThreadScreen.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/ThreadScreen.kt), [LiveWordsText.swift](../../../apps/ios/Life/Dictation/LiveWordsText.swift), [AttachmentTray.swift](../../../apps/ios/Life/Field/AttachmentTray.swift), [OutsideThread.swift](../../../apps/ios/Life/Root/OutsideThread.swift), [ThreadTurnQuestion.swift](../../../apps/ios/Life/Thread/ThreadTurnQuestion.swift)

Related tests: [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [LinkActionTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/LinkActionTests.swift), [ThreadModelTest.kt](../../../apps/android/app/src/test/kotlin/com/ericedouard/life/ThreadModelTest.kt)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `LinkActionTests.swift`, `ThreadModelTest.kt`.

iOS examples: `testColdLaunchLandsOnLife`, `testEachFieldKeepsItsWords`, `testKeyboardAndLongAnswer`, `testTheTabsNeverCoverTheField`.

## LIFE-J033

Dictate into a field or address Life aloud

Evidence: [DictationPress.swift](../../../apps/ios/Kit/Sources/FieldDictation/DictationPress.swift), [hear-wake-words.ts](../../../apps/server/src/host/watcher/hear-wake-words.ts)

Related tests: [DictationPressTests.swift](../../../apps/ios/Kit/Tests/FieldDictationTests/DictationPressTests.swift), [hear-wake-words.test.ts](../../../apps/server/src/host/watcher/hear-wake-words.test.ts)

## LIFE-J058

Show a phrase to someone or play it in their language

Evidence: [PhraseBlock.swift](../../../apps/ios/Life/Blocks/PhraseBlock.swift)

Related tests: [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

iOS examples: `testPhraseFillsItsTurn`.

## LIFE-J034

Change direction during an answer or rate it afterwards

Evidence: [AskActionsSection.swift](../../../apps/ios/Life/Items/AskActionsSection.swift), [steer-running-turns.ts](../../../apps/server/src/agent-service/wakes/steer-running-turns.ts)

Related tests: [worker-steer.test.ts](../../../apps/server/src/agent-service/wakes/worker-steer.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `worker-steer.test.ts`.

iOS examples: `testRateTheAnswer`, `testSteerWhileAnswering`.

## LIFE-J005

Open or act on an alert under the right pairing

Evidence: [OwnerRequestNotification+Read.swift](../../../apps/ios/Kit/Sources/LifeTransport/OwnerRequestNotification+Read.swift), [NotificationService.swift](../../../apps/ios/NotificationService/NotificationService.swift), [NotificationRoute.swift](../../../apps/ios/LifeWire/Sources/LifeWire/Models/NotificationRoute.swift)

Related tests: [OwnerRequestNotificationPairingTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/OwnerRequestNotificationPairingTests.swift), [NotificationRouteTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/NotificationRouteTests.swift), [OwnerRequestNotificationTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/OwnerRequestNotificationTests.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `OwnerRequestNotificationPairingTests.swift`, `NotificationRouteTests.swift`, `OwnerRequestNotificationTests.swift`.

Case notes: [Reconciliation](../../../docs/research/2026-12-12-product-discovery/reconciliation.md#life-j005).

## LIFE-J002

Answer a current question and reject a superseded one

Evidence: [answer-owner-request.ts](../../../apps/server/src/memory/owner-requests/answer-owner-request.ts), [ThreadScreen.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/ThreadScreen.kt), [LifeAPI.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/connector/LifeAPI.kt), [owner-request-tools.ts](../../../apps/server/src/host/http/tools/owner-request-tools.ts), [LifeAPI.swift](../../../apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift)

Related tests: [answer-stale-revision.test.ts](../../../apps/server/src/host/owner-requests/answer-stale-revision.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [owner-request-tools.test.ts](../../../apps/server/src/host/http/tools/owner-request-tools.test.ts), [e2e-key-flows.test.ts](../../../scripts/e2e/e2e-key-flows.test.ts)

Case notes: [Reconciliation](../../../docs/research/2026-12-12-product-discovery/reconciliation.md#life-j002).

iOS examples: `testSeveralPicksInOneAnswer`, `testOutdatedWhileOpen`.

## LIFE-J035

Recover a queued answer after losing connectivity

Evidence: [ThreadRequests.swift](../../../apps/ios/Kit/Sources/LifeThreadState/Thread/ThreadRequests.swift), [LifeStore+Actions.swift](../../../apps/ios/Life/Connector/LifeStore+Actions.swift)

Related tests: [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [LifeActionsTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/LifeActionsTests.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `LifeActionsTests.swift`.

iOS examples: `testAnswerOffline`, `testFlushOnce`, `testFlushAfterOutdated`, `testQueueTiedToItsLife`.

## LIFE-J036

Put off a card or a matter

Evidence: [answer-owner-request.ts](../../../apps/server/src/memory/owner-requests/answer-owner-request.ts), [memory-correction-tools.ts](../../../apps/server/src/host/http/tools/memory-correction-tools.ts)

Related tests: [answer-owner-request-defer.test.ts](../../../apps/server/src/memory/owner-requests/answer-owner-request-defer.test.ts)

## LIFE-J037

Approve a specific paid agent run

Evidence: [owner-request-apify-run.ts](../../../apps/server/src/host/owner-requests/owner-request-apify-run.ts)

Related tests: [answer-result-doing.test.ts](../../../apps/server/src/host/owner-requests/answer-result-doing.test.ts)
