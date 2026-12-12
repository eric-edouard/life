# Ask Life Specification

## Purpose

Ask questions, inspect evidence and steer a running answer.

## Requirements

### Requirement: Ask with attachments

The composer SHALL include the chosen attachments in the request.

Related sources: [AttachmentTray.swift](../../../apps/ios/Life/Field/AttachmentTray.swift), [AskComposer.swift](../../../apps/ios/Life/Field/AskComposer.swift)

#### Scenario: Ask with attachments

- **WHEN** the owner submits a question with supported files
- **THEN** the composer will include the chosen attachments in the request

### Requirement: Dictate a question

The phone SHALL show the words as they arrive.

Related sources: [DictationCapture.swift](../../../apps/ios/Life/Dictation/DictationCapture.swift), [LiveWordsText.swift](../../../apps/ios/Life/Dictation/LiveWordsText.swift)

#### Scenario: Dictate a question

- **WHEN** the owner speaks into the dictation field
- **THEN** the phone will show the words as they arrive

### Requirement: Steer an answer

Life SHALL accept the follow-up during the ongoing turn.

Related sources: [testSteerWhileAnswering](../../../apps/ios/LifeE2E/Flows.swift#L324)

#### Scenario: Steer an answer

- **WHEN** the owner adds direction while Life is answering
- **THEN** Life will accept the follow-up during the ongoing turn

### Requirement: Open supporting evidence

Life SHALL open the referenced evidence.

Related sources: [testAMessageLinkOpensEvidence](../../../apps/ios/LifeE2E/Flows.swift#L63)

#### Scenario: Open supporting evidence

- **WHEN** the owner follows a message reference in an answer
- **THEN** Life will open the referenced evidence

### Requirement: Follow a web source

Life SHALL make the source available from the answer.

Related sources: [FetchedLinkBody.swift](../../../apps/ios/Life/Thread/FetchedLinkBody.swift), [testTheFactLeadsAndItsWebSourceOpens](../../../apps/ios/LifeE2E/Flows.swift#L522)

#### Scenario: Follow a web source

- **WHEN** the owner selects a web citation
- **THEN** Life will make the source available from the answer

### Requirement: Rate an answer

Life SHALL associate feedback with that answer.

Related sources: [RatingRow.swift](../../../apps/ios/Life/Thread/RatingRow.swift), [testRateTheAnswer](../../../apps/ios/LifeE2E/Flows.swift#L306)

#### Scenario: Rate an answer

- **WHEN** the owner rates an answer
- **THEN** Life will associate feedback with that answer
