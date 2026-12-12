# Remember and verify Specification

## Purpose

Reconstruct events, verify evidence and correct the record.

## Requirements

### Requirement: LIFE-J025 Search recorded words and memory, then check a citation

Life SHALL let the owner verify a result against its source.

Capability: Recall

[Implementation and checks](evidence.md#life-j025)

#### Scenario: The owner searches words or a topic

- **WHEN** the owner searches words or a topic
- **THEN** Life will return eligible matches within applicable source and time limits.

#### Scenario: The owner follows a citation

- **WHEN** the owner follows a citation
- **THEN** Life will open the referenced evidence and allow return to the original context.

#### Scenario: The answer cites a web page

- **WHEN** the answer cites a web page
- **THEN** Life will offer the linked source.

#### Scenario: Limit · Conversation summaries are unavailable

- **WHEN** the search cannot read conversation summaries
- **THEN** Life will say that summaries are unavailable so the owner knows the results are incomplete.

### Requirement: LIFE-J026 Review people, places and the matters they relate to

Life SHALL open the person, place or matter named by a reference.

Capability: Recall

[Implementation and checks](evidence.md#life-j026)

#### Scenario: The owner selects a person or matter

- **WHEN** the owner selects a person or matter
- **THEN** Life will show the corresponding page and available context.

#### Scenario: An underway row is selected

- **WHEN** an underway row is selected
- **THEN** Life will open that matter with its progress and supporting evidence.

#### Scenario: The owner opens a place

- **WHEN** the owner opens a place
- **THEN** Life will hand off to an available maps app.

### Requirement: LIFE-J027 Reconstruct a day and review the nightly report

Life SHALL turn eligible daily records into a reviewable day.

Capability: Daily review

[Implementation and checks](evidence.md#life-j027)

#### Scenario: Processing completes for a day

- **WHEN** processing completes for a day
- **THEN** Life will refresh derived pages with observations linked to evidence.

#### Scenario: A report is due and delivery is configured

- **WHEN** a report is due and delivery is configured
- **THEN** Life will use the configured delivery path and distinguish processing from delivery status.

### Requirement: LIFE-J060 Review available photos, descriptions and payment evidence

Life SHALL use eligible photos as context while keeping evidence distinct from confirmation.

Capability: Daily review

[Implementation and checks](evidence.md#life-j060)

#### Scenario: A photo has a description

- **WHEN** a photo has a description
- **THEN** Life will make the description available with its source facts.

#### Scenario: A possible payment slip is sought

- **WHEN** a possible payment slip is sought
- **THEN** Life will restrict candidates to relevant images matching the amount and time window without declaring payment confirmed.

### Requirement: LIFE-J028 See past episodes in a calendar without editing unrelated events

Life SHALL project past episodes separately from appointments.

Capability: Daily review

[Implementation and checks](evidence.md#life-j028)

#### Scenario: An episode changes

- **WHEN** an episode changes
- **THEN** Life will update its corresponding past calendar entry.

#### Scenario: Limit · An unrelated calendar event lacks Life’s identifying metadata

- **WHEN** an unrelated calendar event lacks Life’s identifying metadata
- **THEN** Life will leave it untouched.

### Requirement: LIFE-J029 Save a statement or correct a fact

Life SHALL record explicit statements and corrections for subsequent recall.

Capability: Corrections

[Implementation and checks](evidence.md#life-j029)

#### Scenario: The owner asks Life to keep a statement

- **WHEN** the owner asks Life to keep a statement
- **THEN** Life will record it as supplied information.

#### Scenario: The owner corrects an eligible fact

- **WHEN** the owner corrects an eligible fact
- **THEN** Life will apply the correction on subsequent reads while retaining history.

### Requirement: LIFE-J030 Preview and remove selected records or words

Life SHALL require a matching preview before removing material from memory.

Capability: Corrections

[Implementation and checks](evidence.md#life-j030)

#### Scenario: The owner selects records or words to remove

- **WHEN** the owner selects records or words to remove
- **THEN** Life will preview affected material without writing a deletion.

#### Scenario: Limit · The confirmed selection differs

- **WHEN** the confirmed selection differs
- **THEN** Life will preview it again instead of applying the previous confirmation.

#### Scenario: The selection and confirmation match

- **WHEN** the selection and confirmation match
- **THEN** Life will apply the removal on reads without implying all source copies were erased.

### Requirement: LIFE-J004 Identify a person, skip the question or dismiss it permanently

Life SHALL distinguish identifying someone, skipping and permanent dismissal.

Capability: Corrections

[Implementation and checks](evidence.md#life-j004)

#### Scenario: The owner selects a person on an identity question

- **WHEN** the owner selects a person on an identity question
- **THEN** Life will answer with that person.

#### Scenario: Limit · The owner taps Skip on the phone

- **WHEN** the owner taps Skip on the phone
- **THEN** Life will move on without answering.

#### Scenario: Limit · The owner explicitly dismisses Life’s own identity question

- **WHEN** the owner explicitly dismisses Life’s own identity question
- **THEN** Life will suppress that question by reference without extending dismissal to an agent’s card.

### Requirement: LIFE-J031 Maintain people, projects and areas in the directory

Life SHALL validate directory changes before replacing an entry.

Capability: Corrections

[Implementation and checks](evidence.md#life-j031)

#### Scenario: The owner requests a change to a person, project or area

- **WHEN** the owner requests a change to a person, project or area
- **THEN** Life will apply only the requested valid change.

#### Scenario: Limit · The change would make the directory inconsistent

- **WHEN** the change would make the directory inconsistent
- **THEN** Life will refuse it without changing the directory.
