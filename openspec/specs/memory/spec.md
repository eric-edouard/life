# Find and correct memory Specification

## Purpose

Trace answers to records and control what remains visible.

## Requirements

### Requirement: Process a day

Life SHALL turn eligible sources into memory and refresh derived pages.

Related sources: [processing-steps.ts](../../../apps/server/src/host/night/processing-steps.ts), [pages.ts](../../../apps/server/src/memory/pages/pages.ts)

#### Scenario: Process a day

- **WHEN** nightly processing reaches a day with new material
- **THEN** Life will turn eligible sources into memory and refresh derived pages

### Requirement: Search memory

Life SHALL return matching evidence from eligible records.

Related sources: [search.ts](../../../apps/server/src/memory/search/search.ts), [chat-hits.ts](../../../apps/server/src/memory/search/chat-hits.ts)

#### Scenario: Search memory

- **WHEN** the owner searches for words in stored material
- **THEN** Life will return matching evidence from eligible records

### Requirement: Open a person

Life SHALL open the corresponding profile.

Related sources: [ProfileFullScreenView.swift](../../../apps/ios/Life/Profile/ProfileFullScreenView.swift), [testPersonAndMatterPages](../../../apps/ios/LifeE2E/Flows.swift#L551)

#### Scenario: Open a person

- **WHEN** the owner follows a person from an answer
- **THEN** Life will open the corresponding profile

### Requirement: Correct a fact

Life SHALL record the correction and apply its effect on subsequent reads.

Related sources: [record-corrections.ts](../../../apps/server/src/memory/corrections/record-corrections.ts), [visibility.ts](../../../apps/server/src/memory/corrections/visibility.ts)

#### Scenario: Correct a fact

- **WHEN** the owner supplies a correction
- **THEN** Life will record the correction and apply its effect on subsequent reads

### Requirement: Remove material from memory

Life SHALL preview the affected material and require a matching digest before recording deletion.

Related sources: [deletion-door.test.ts](../../../apps/server/src/host/acts/deletion-door.test.ts), [delete-from-memory.ts](../../../apps/server/src/memory/corrections/delete-from-memory.ts)

#### Scenario: Remove material from memory

- **WHEN** the owner requests deletion from memory
- **THEN** Life will preview the affected material and require a matching digest before recording deletion
