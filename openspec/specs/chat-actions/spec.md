# Act on messages Specification

## Purpose

Respect the selected chat, the sender and network-specific limits.

## Requirements

### Requirement: Reply to a photo

The phone SHALL start a reply without opening the photo.

Related sources: [SwipeToReply.swift](../../../apps/ios/Life/Messaging/SwipeToReply.swift), [testASwipeOnAPhotoRepliesAndNeverOpensIt](../../../apps/ios/LifeE2E/Flows.swift#L138)

#### Scenario: Reply to a photo

- **WHEN** the owner swipes a photo to reply
- **THEN** the phone will start a reply without opening the photo

### Requirement: Forward a message

Life SHALL show the destination and proposed content before sending.

Related sources: [ForwardSheet.swift](../../../apps/ios/Life/Messaging/ForwardSheet.swift), [ForwardPreview.swift](../../../apps/ios/Life/Messaging/ForwardPreview.swift)

#### Scenario: Forward a message

- **WHEN** the owner chooses a destination for forwarding
- **THEN** Life will show the destination and proposed content before sending

### Requirement: Change a reaction

Life SHALL request removal and surface a refusal.

Related sources: [ReactionBar.swift](../../../apps/ios/Life/Messaging/ReactionBar.swift), [MessageActStateTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/MessageActStateTests.swift)

#### Scenario: Change a reaction

- **WHEN** the owner taps an existing reaction of their own
- **THEN** Life will request removal and surface a refusal

### Requirement: Edit a message

Life SHALL limit editing to eligible outgoing messages within network limits.

Related sources: [MessageRow.swift](../../../apps/ios/Life/Messaging/MessageRow.swift), [MessageActsTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/MessageActsTests.swift)

#### Scenario: Edit a message

- **WHEN** the owner opens a message menu
- **THEN** Life will limit editing to eligible outgoing messages within network limits

### Requirement: Unsend a message

Life SHALL ask for confirmation before requesting removal for everyone.

Related sources: [MessageRow.swift](../../../apps/ios/Life/Messaging/MessageRow.swift), [chat-acts.ts](../../../apps/server/src/host/messaging/chat-acts.ts), [MessageActsTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/MessageActsTests.swift)

#### Scenario: Unsend a message

- **WHEN** the owner selects Unsend on an eligible message
- **THEN** Life will ask for confirmation before requesting removal for everyone

### Requirement: Suggest a reply

The suggestion SHALL remain text until the owner acts.

Related sources: [quick-suggestions.ts](../../../apps/server/src/host/messaging/quick-suggestions.ts), [SuggestionChips.swift](../../../apps/ios/Life/Messaging/SuggestionChips.swift)

#### Scenario: Suggest a reply

- **WHEN** Life generates a suggestion for an unanswered chat
- **THEN** the suggestion will remain text until the owner acts
