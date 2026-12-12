# Record and identify voices Specification

## Purpose

Control capture and connect recordings to speakers.

## Requirements

### Requirement: Pair a pendant

The phone SHALL offer pairing and display capture status.

Related sources: [PairPendantSheet.swift](../../../apps/ios/Life/Pendant/PairPendantSheet.swift), [PendantScreen.swift](../../../apps/ios/Life/Pendant/PendantScreen.swift)

#### Scenario: Pair a pendant

- **WHEN** the owner selects a pendant for recording
- **THEN** the phone will offer pairing and display capture status

### Requirement: Replace a pendant

The phone SHALL open the replacement flow.

Related sources: [ReplaceSheet.swift](../../../apps/ios/Life/Pendant/ReplaceSheet.swift), [testPhraseFillsItsTurn](../../../apps/ios/LifeE2E/Flows.swift#L610)

#### Scenario: Replace a pendant

- **WHEN** the owner chooses Replace from the pendant sheet
- **THEN** the phone will open the replacement flow

### Requirement: Control recording from a watch

The watch SHALL relay the request to the phone and show failures.

Related sources: [LifeWatchApp.swift](../../../apps/ios/Watch/App/LifeWatchApp.swift), [WatchRelay.swift](../../../apps/ios/Life/Pendant/WatchRelay.swift)

#### Scenario: Control recording from a watch

- **WHEN** the owner requests a recording change on Apple Watch
- **THEN** the watch will relay the request to the phone and show failures

### Requirement: Control recording with Shortcuts

The phone SHALL expose recording status, pause and resume controls.

Related sources: [PendantIntents.swift](../../../apps/ios/Life/Intents/PendantIntents.swift), [RecordingControl.swift](../../../apps/ios/Widgets/RecordingControl.swift)

#### Scenario: Control recording with Shortcuts

- **WHEN** the owner invokes a pendant shortcut
- **THEN** the phone will expose recording status, pause and resume controls

### Requirement: Exclude computer dictation

Life SHALL exclude that interval from searchable voice transcripts.

Related sources: [README.md](../../../apps/voice-quiet/README.md)

#### Scenario: Exclude computer dictation

- **WHEN** the Mac helper identifies an overlapping dictation
- **THEN** Life will exclude that interval from searchable voice transcripts

### Requirement: Name a speaker

Life SHALL accept the selected speaker for that voice.

Related sources: [VoicesFullScreenContent.swift](../../../apps/ios/Life/Items/VoicesFullScreenContent.swift), [testNamingAVoice](../../../apps/ios/LifeE2E/Flows.swift#L736)

#### Scenario: Name a speaker

- **WHEN** the owner identifies a voice in a card
- **THEN** Life will accept the selected speaker for that voice
