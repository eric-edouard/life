# Ask Life and make decisions Specification

## Purpose

Ask questions, follow up and answer proposals on the right device.

## Requirements

### Requirement: LIFE-J032 Start or revisit a conversation and supply files or photos

Life SHALL keep the owner’s question and context together.

Capability: Ask

[Implementation and checks](evidence.md#life-j032)

#### Scenario: The owner asks with files or photos

- **WHEN** the owner asks with files or photos
- **THEN** Life will include the chosen attachments with that request.

#### Scenario: The owner returns to a field after switching context

- **WHEN** the owner returns to a field after switching context
- **THEN** Life will preserve that field’s words.

#### Scenario: Limit · A question fails to go through

- **WHEN** a question fails to go through
- **THEN** Life will show its failure with the available retry.

### Requirement: LIFE-J033 Dictate into a field or address Life aloud

Life SHALL support both field dictation and spoken requests.

Capability: Ask

[Implementation and checks](evidence.md#life-j033)

#### Scenario: The owner taps the mic to dictate

- **WHEN** the owner taps the mic to dictate
- **THEN** Life will show arriving words until the next tap stops dictation.

#### Scenario: Limit · The owner holds the mic and releases without arming send

- **WHEN** the owner holds the mic and releases without arming send
- **THEN** Life will stop dictation without sending.

#### Scenario: A recognized owner wake phrase starts a spoken request

- **WHEN** a recognized owner wake phrase starts a spoken request
- **THEN** Life will surface the request and its answer or the reason it could not be completed.

#### Scenario: Limit · Another identified speaker uses the phrase

- **WHEN** another identified speaker uses the phrase
- **THEN** Life will avoid starting an owner request.

### Requirement: LIFE-J058 Show a phrase to someone or play it in their language

Life SHALL present a phrase for another person to see or hear.

Capability: Communication

[Implementation and checks](evidence.md#life-j058)

#### Scenario: The owner enlarges a phrase

- **WHEN** the owner enlarges a phrase
- **THEN** Life will show the phrase prominently within the turn and return on another tap.

#### Scenario: The owner chooses playback

- **WHEN** the owner chooses playback
- **THEN** Life will speak the phrase in its language.

### Requirement: LIFE-J034 Change direction during an answer or rate it afterwards

Life SHALL keep follow-ups and feedback tied to the intended turn.

Capability: Ask

[Implementation and checks](evidence.md#life-j034)

#### Scenario: The owner adds words during an answer

- **WHEN** the owner adds words during an answer
- **THEN** Life will accept the follow-up for the ongoing turn.

#### Scenario: The owner rates an answer

- **WHEN** the owner rates an answer
- **THEN** Life will associate the rating with that answer.

### Requirement: LIFE-J005 Open or act on an alert under the right pairing

Life SHALL resolve notification actions within their issuing pairing.

Capability: Notifications

[Implementation and checks](evidence.md#life-j005)

#### Scenario: Limit · A decision alert explicitly names a different pairing at the same address

- **WHEN** a decision alert explicitly names a different pairing at the same address
- **THEN** Life will reject it before reading or answering the card.

#### Scenario: Limit · The phone cannot retrieve alert details in time

- **WHEN** the phone cannot retrieve alert details in time
- **THEN** Life will keep the generic alert and its destination.

#### Scenario: Limit · A chat draft differs from the alert preview

- **WHEN** a chat draft differs from the alert preview
- **THEN** Life will withhold the send and direct the owner to the chat.

#### Scenario: Limit · A removal notice names withdrawn cards

- **WHEN** a removal notice names withdrawn cards
- **THEN** Life will clear those notifications silently.

### Requirement: LIFE-J002 Answer a current question and reject a superseded one

Life SHALL accept a decision only while the selected action is valid.

Capability: Decisions

[Implementation and checks](evidence.md#life-j002)

#### Scenario: The owner makes several permitted selections

- **WHEN** the owner makes several permitted selections
- **THEN** Life will submit the choices as one answer to that question.

#### Scenario: Limit · A replacement supersedes an open proposal

- **WHEN** a replacement supersedes an open proposal
- **THEN** Life will remove obsolete choices and refuse an obsolete guarded action without carrying it out.

### Requirement: LIFE-J035 Recover a queued answer after losing connectivity

Life SHALL keep queued answers bound to the issuing Life.

Capability: Decisions

[Implementation and checks](evidence.md#life-j035)

#### Scenario: Limit · An eligible answer is submitted offline

- **WHEN** an eligible answer is submitted offline
- **THEN** Life will retain it across a restart without sending it while unreachable.

#### Scenario: Limit · The original connection returns

- **WHEN** the original connection returns
- **THEN** Life will submit a current answer once and drop an obsolete one.

#### Scenario: Limit · The phone pairs with a different Life

- **WHEN** the phone pairs with a different Life
- **THEN** Life will never forward the old queue to it.

### Requirement: LIFE-J036 Put off a card or a matter

Life SHALL let the owner put off a decision or an ongoing matter.

Capability: Decisions

[Implementation and checks](evidence.md#life-j036)

#### Scenario: The owner selects a supported future return time

- **WHEN** the owner selects a supported future return time
- **THEN** Life will defer the item until that time.

#### Scenario: Limit · A matter is deferred until something changes

- **WHEN** a matter is deferred until something changes
- **THEN** Life will keep it off the active list until a qualifying change.

### Requirement: LIFE-J037 Approve a specific paid agent run

Life SHALL require explicit approval for a paid agent run.

Capability: Decisions

[Implementation and checks](evidence.md#life-j037)

#### Scenario: The owner chooses the paid run option

- **WHEN** the owner chooses the paid run option
- **THEN** Life will start only the specified actor with the shown input and spending limit.

#### Scenario: Limit · Starting the run fails

- **WHEN** starting the run fails
- **THEN** Life will record the failure without automatically retrying.
