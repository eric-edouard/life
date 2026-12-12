# Conversations and sending Specification

## Purpose

Read conversations and control exactly what goes out.

## Requirements

### Requirement: LIFE-J038 Filter, search and reopen conversations or archived chats

Life SHALL find and reopen conversations through the available paths.

Capability: Inbox

[Implementation and checks](evidence.md#life-j038)

#### Scenario: The owner filters networks or searches message text

- **WHEN** the owner filters networks or searches message text
- **THEN** Life will show matching eligible conversations.

#### Scenario: A conversation is archived

- **WHEN** a conversation is archived
- **THEN** Life will keep it accessible outside the main list.

#### Scenario: The owner follows a chat reference from an answer, card or deep link

- **WHEN** the owner follows a chat reference from an answer, card or deep link
- **THEN** Life will open the corresponding chat.

### Requirement: LIFE-J039 Manage interruptions, unread state and network presence

Life SHALL keep local reading and notification choices distinct from network signals.

Capability: Inbox

[Implementation and checks](evidence.md#life-j039)

#### Scenario: The owner changes a pin, unread mark or mute

- **WHEN** the owner changes a pin, unread mark or mute
- **THEN** Life will update the Life view and let a timed mute lapse at expiry.

#### Scenario: Limit · Receipts and typing indicators are off

- **WHEN** receipts and typing indicators are off
- **THEN** Life will keep local reading progress without announcing it to the network.

#### Scenario: The owner removes a notification override

- **WHEN** the owner removes a notification override
- **THEN** Life will restore the default for its scope.

### Requirement: LIFE-J040 Play a voice note and follow its words

Life SHALL let the owner listen to a chat voice note.

Capability: Reading

[Implementation and checks](evidence.md#life-j040)

#### Scenario: Timed words are available

- **WHEN** timed words are available
- **THEN** Life will follow playback with the corresponding words.

#### Scenario: Limit · The audio route changes or playback is interrupted

- **WHEN** the audio route changes or playback is interrupted
- **THEN** Life will pause and preserve a usable position.

### Requirement: LIFE-J041 Copy content or return to the original app

Life SHALL let the owner use content outside Life.

Capability: Reading

[Implementation and checks](evidence.md#life-j041)

#### Scenario: The owner copies a supported text or photo

- **WHEN** the owner copies a supported text or photo
- **THEN** Life will place the selected content on the clipboard.

#### Scenario: The original app supports an exact link

- **WHEN** the original app supports an exact link
- **THEN** Life will try that thread first and use a supplied fallback on failure.

#### Scenario: Limit · Only an app link is available

- **WHEN** only an app link is available
- **THEN** Life will identify it as opening the app.

### Requirement: LIFE-J042 Reply, translate, refine wording or use a suggestion

Life SHALL keep message composition under the owner’s control.

Capability: Composition

[Implementation and checks](evidence.md#life-j042)

#### Scenario: The owner swipes right on a photo

- **WHEN** the owner swipes right on a photo
- **THEN** Life will start a reply without opening the image.

#### Scenario: A translation of incoming text is available

- **WHEN** a translation of incoming text is available
- **THEN** Life will show it below the message.

#### Scenario: Limit · Outgoing translation is pending

- **WHEN** outgoing translation is pending
- **THEN** Life will keep send unavailable until the outgoing text can be reviewed.

#### Scenario: Limit · A new message invalidates a suggested reply

- **WHEN** a new message invalidates a suggested reply
- **THEN** Life will remove the obsolete suggestion without sending it.

### Requirement: LIFE-J043 Forward content after reviewing the destination

Life SHALL require destination review before forwarding.

Capability: Composition

[Implementation and checks](evidence.md#life-j043)

#### Scenario: The owner selects another chat

- **WHEN** the owner selects another chat
- **THEN** Life will show the destination and proposed content before sending.

#### Scenario: The owner confirms the preview

- **WHEN** the owner confirms the preview
- **THEN** Life will send only the reviewed content to that destination.

#### Scenario: Limit · The source message is no longer available

- **WHEN** the original message has been deleted or cannot be found
- **THEN** Life will refuse to prepare the forward.

### Requirement: LIFE-J001 Review exactly what will go out and recover a lost result

Life SHALL deliver only the reviewed draft to the selected conversation at most once.

Capability: Delivery

[Implementation and checks](evidence.md#life-j001)

#### Scenario: The owner selects Send on a current draft

- **WHEN** the owner selects Send on a current draft
- **THEN** Life will use the displayed content and destination, including every outgoing attachment.

#### Scenario: Limit · The answer acknowledgement is lost

- **WHEN** the answer acknowledgement is lost
- **THEN** Life will reuse the answer key on a permitted retry and never repeat a possibly completed delivery.

#### Scenario: Limit · Android cannot display all outgoing content

- **WHEN** Android cannot display all outgoing content
- **THEN** Life will withhold the outgoing option while preserving eligible alternatives.

#### Scenario: Limit · A chat send may have gone through

- **WHEN** a chat send may have gone through
- **THEN** Life will direct the owner to check the conversation without offering a duplicate send.

### Requirement: LIFE-J044 React, remove a reaction or edit your own message

Life SHALL respect the network’s supported changes and time limits.

Capability: Changes

[Implementation and checks](evidence.md#life-j044)

#### Scenario: The owner taps an eligible reaction

- **WHEN** the owner taps an eligible reaction
- **THEN** Life will request that reaction and distinguish pending from confirmed.

#### Scenario: The owner taps an existing reaction of their own

- **WHEN** the owner taps an existing reaction of their own
- **THEN** Life will request its removal and surface a refusal.

#### Scenario: Limit · An outgoing message is outside its network’s editing window

- **WHEN** an outgoing message is outside its network’s editing window
- **THEN** Life will withhold the edit action.

### Requirement: LIFE-J045 Hide locally or request removal for everyone

Life SHALL distinguish local hiding from removal for everyone.

Capability: Changes

[Implementation and checks](evidence.md#life-j045)

#### Scenario: The owner chooses Delete for me

- **WHEN** the owner chooses Delete for me
- **THEN** Life will hide the item only in Life.

#### Scenario: The owner requests unsend of an eligible message

- **WHEN** the owner requests unsend of an eligible message
- **THEN** Life will ask for confirmation before requesting network removal.

#### Scenario: Limit · The network does not support undo

- **WHEN** the network does not support undo
- **THEN** Life will withhold that option.
