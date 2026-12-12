# Decide and send Specification

## Purpose

Review proposals and recover safely when a connection fails.

## Requirements

### Requirement: Review a draft

Life SHALL use the displayed draft and its designated destination.

Related sources: [DraftChangeSection.swift](../../../apps/ios/Life/Items/DraftChangeSection.swift), [draft-send.ts](../../../apps/server/src/memory/decisions/draft-send.ts), [testSendADraft](../../../apps/ios/LifeE2E/Flows.swift#L215)

#### Scenario: Review a draft

- **WHEN** the owner selects the outgoing option on a draft
- **THEN** Life will use the displayed draft and its designated destination

### Requirement: Recover a lost acknowledgement

The retry SHALL reuse the original key so only one send occurs.

Related sources: [testDroppedMidSend](../../../apps/ios/LifeE2E/Flows.swift#L259)

#### Scenario: Recover a lost acknowledgement

- **WHEN** the connection drops after a send request and the owner retries
- **THEN** the retry will reuse the original key so only one send occurs

### Requirement: Hold an offline answer

The phone SHALL keep the answer bound to the Life that issued the card.

Related sources: [testAnswerOffline](../../../apps/ios/LifeE2E/Flows.swift#L444), [testQueueTiedToItsLife](../../../apps/ios/LifeE2E/Flows.swift#L499)

#### Scenario: Hold an offline answer

- **WHEN** the owner answers while disconnected
- **THEN** the phone will keep the answer bound to the Life that issued the card

### Requirement: Reconnect with a pending answer

The phone SHALL submit a current answer once and handle a superseded card separately.

Related sources: [testFlushOnce](../../../apps/ios/LifeE2E/Flows.swift#L462), [testFlushAfterOutdated](../../../apps/ios/LifeE2E/Flows.swift#L480)

#### Scenario: Reconnect with a pending answer

- **WHEN** connectivity returns with an answer waiting
- **THEN** the phone will submit a current answer once and handle a superseded card separately

### Requirement: Inspect a proposed file

Life SHALL show the file for inspection before a decision.

Related sources: [FilePage.swift](../../../apps/ios/Life/Items/FilePage.swift), [testDraftFileOpensFullPage](../../../apps/ios/LifeE2E/Flows.swift#L591)

#### Scenario: Inspect a proposed file

- **WHEN** the owner opens a draft attachment
- **THEN** Life will show the file for inspection before a decision
