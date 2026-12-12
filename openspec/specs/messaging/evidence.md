# Conversations and sending evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J038

Filter, search and reopen conversations or archived chats

Evidence: [PlatformFilterBar.swift](../../../apps/ios/Life/Messaging/PlatformFilterBar.swift), [ArchivedChats.swift](../../../apps/ios/Life/Messaging/ArchivedChats.swift), [ChatListScreen.swift](../../../apps/ios/Life/Messaging/ChatListScreen.swift), [ChatSearchResults.swift](../../../apps/ios/Life/Messaging/ChatSearchResults.swift), [ChatMarking.swift](../../../apps/ios/Kit/Sources/LifeMessaging/Messaging/ChatMarking.swift)

Related tests: [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [ChatSearchStoreTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/ChatSearchStoreTests.swift), [ChatResumeTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/ChatResumeTests.swift), [chat-marks.test.ts](../../../apps/server/src/host/messaging/chat-marks.test.ts), [chat-list.test.ts](../../../apps/server/src/host/messaging/chat-list.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `ChatSearchStoreTests.swift`, `ChatResumeTests.swift`, `chat-list.test.ts`.

## LIFE-J039

Manage interruptions, unread state and network presence

Evidence: [ChatInfoSheet.swift](../../../apps/ios/Life/Messaging/ChatInfoSheet.swift), [ChatMarking.swift](../../../apps/ios/Kit/Sources/LifeMessaging/Messaging/ChatMarking.swift), [ChatComposer.swift](../../../apps/ios/Life/Messaging/ChatComposer.swift), [MessagingSettings.swift](../../../apps/ios/Life/Settings/MessagingSettings.swift)

Related tests: [chat-marks.test.ts](../../../apps/server/src/host/messaging/chat-marks.test.ts), [chat-acts.test.ts](../../../apps/server/src/host/messaging/chat-acts.test.ts)

## LIFE-J040

Play a voice note and follow its words

Evidence: [PlaybackStore.swift](../../../apps/ios/Life/Playback/PlaybackStore.swift), [VoiceNoteBubble.swift](../../../apps/ios/Life/Messaging/VoiceNoteBubble.swift), [ReadAlong.swift](../../../apps/ios/Life/Messaging/ReadAlong.swift)

## LIFE-J041

Copy content or return to the original app

Evidence: [MessageRow.swift](../../../apps/ios/Life/Messaging/MessageRow.swift), [ChatOpenLink.swift](../../../apps/ios/Life/Messaging/ChatOpenLink.swift)

Related tests: [ChatOpenTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/ChatOpenTests.swift), [chat-open-link.test.ts](../../../apps/server/src/host/messaging/chat-open-link.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `ChatOpenTests.swift`, `chat-open-link.test.ts`.

## LIFE-J042

Reply, translate, refine wording or use a suggestion

Evidence: [TranslationRow.swift](../../../apps/ios/Life/Messaging/TranslationRow.swift), [SwipeToReply.swift](../../../apps/ios/Life/Messaging/SwipeToReply.swift), [ChatComposer.swift](../../../apps/ios/Life/Messaging/ChatComposer.swift), [SuggestionChips.swift](../../../apps/ios/Life/Messaging/SuggestionChips.swift), [DraftLandingPage.swift](../../../apps/ios/Life/Messaging/DraftLandingPage.swift)

Related tests: [quick-suggestions.test.ts](../../../apps/server/src/host/messaging/quick-suggestions.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

## LIFE-J043

Forward content after reviewing the destination

Evidence: [ForwardPreview.swift](../../../apps/ios/Life/Messaging/ForwardPreview.swift), [ForwardSheet.swift](../../../apps/ios/Life/Messaging/ForwardSheet.swift)

## LIFE-J001

Review exactly what will go out and recover a lost result

Evidence: [draft-send.ts](../../../apps/server/src/memory/decisions/draft-send.ts), [decision-send.ts](../../../apps/server/src/memory/decisions/decision-send.ts), [DraftChangeSection.swift](../../../apps/ios/Life/Items/DraftChangeSection.swift), [LifeAPI.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/connector/LifeAPI.kt), [ThreadScreen.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/ThreadScreen.kt), [NotSentBubble.swift](../../../apps/ios/Life/Messaging/NotSentBubble.swift)

Related tests: [send-crash.test.ts](../../../apps/server/src/memory/decisions/send-crash.test.ts), [LifeWireTest.kt](../../../apps/android/app/src/test/kotlin/com/ericedouard/life/connector/LifeWireTest.kt), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [e2e-key-flows.test.ts](../../../scripts/e2e/e2e-key-flows.test.ts), [ChatSendsTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/ChatSendsTests.swift), [LifeActionsTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/LifeActionsTests.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `LifeWireTest.kt`, `ChatSendsTests.swift`, `LifeActionsTests.swift`.

Case notes: [Reconciliation](../../../docs/research/2026-12-12-product-discovery/reconciliation.md#life-j001).

## LIFE-J044

React, remove a reaction or edit your own message

Evidence: [MessageRow.swift](../../../apps/ios/Life/Messaging/MessageRow.swift), [MessagesAutomationTile.swift](../../../apps/mac/Sources/LifeApp/MessagesAutomationTile.swift), [ReactionBar.swift](../../../apps/ios/Life/Messaging/ReactionBar.swift)

Related tests: [chat-acts.test.ts](../../../apps/server/src/host/messaging/chat-acts.test.ts)

## LIFE-J045

Hide locally or request removal for everyone

Evidence: [ChatMarking.swift](../../../apps/ios/Kit/Sources/LifeMessaging/Messaging/ChatMarking.swift), [MessageRow.swift](../../../apps/ios/Life/Messaging/MessageRow.swift), [ChatInfoContent.swift](../../../apps/ios/Life/Messaging/ChatInfoContent.swift)

Related tests: [chat-acts.test.ts](../../../apps/server/src/host/messaging/chat-acts.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [chat-marks.test.ts](../../../apps/server/src/host/messaging/chat-marks.test.ts)
