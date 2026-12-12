# Record and bring in history Specification

## Purpose

Bring recordings, context and available history into Life.

## Requirements

### Requirement: LIFE-J015 Connect a recorder or replace one with audio still outstanding

Life SHALL connect or replace a recorder while making outstanding audio visible.

Capability: Recording

[Implementation and checks](evidence.md#life-j015)

#### Scenario: The owner opens pairing

- **WHEN** the owner opens pairing
- **THEN** Life will offer nearby supported recorders and show capture status after connection.

#### Scenario: The owner replaces a reachable pendant

- **WHEN** the owner replaces a reachable pendant
- **THEN** Life will attempt to upload remaining audio before forgetting it on this phone.

#### Scenario: Limit · The old pendant is lost

- **WHEN** the old pendant is lost
- **THEN** Life will explain what has not arrived before allowing replacement.

### Requirement: LIFE-J016 Check recording status and respond to a warning

Life SHALL report recording health with the age of the available evidence.

Capability: Recording

[Implementation and checks](evidence.md#life-j016)

#### Scenario: The owner asks for status through a shortcut

- **WHEN** the owner asks for status through a shortcut
- **THEN** Life will report the last observed state and its freshness.

#### Scenario: Limit · A recorder condition needs attention

- **WHEN** a recorder condition needs attention
- **THEN** Life will show the warning and any available recovery action.

### Requirement: LIFE-J057 Resolve conflicting recorder copies or acknowledge an unreadable gap

Life SHALL keep recorder recovery choices and their consequences explicit.

Capability: Recovery

[Implementation and checks](evidence.md#life-j057)

#### Scenario: Limit · The saved and replayed copies disagree

- **WHEN** the saved and replayed copies disagree
- **THEN** Life will let the owner select a copy and retain the other as evidence.

#### Scenario: Limit · The owner accepts an unreadable page as a gap

- **WHEN** the owner accepts an unreadable page as a gap
- **THEN** Life will mark the gap and allow sync to advance.

#### Scenario: Limit · The incident is a checksum mismatch

- **WHEN** the incident is a checksum mismatch
- **THEN** Life will offer neither a copy choice nor acceptance as a gap.

### Requirement: LIFE-J017 Pause or resume from the phone, wrist or voice

Life SHALL request an explicit recording state across supported controls.

Capability: Recording

[Implementation and checks](evidence.md#life-j017)

#### Scenario: The owner pauses through the phone, Watch or shortcut

- **WHEN** the owner pauses through the phone, Watch or shortcut
- **THEN** Life will request a pause while allowing existing audio to sync.

#### Scenario: Limit · The Watch cannot confirm a request

- **WHEN** the Watch cannot confirm a request
- **THEN** Life will report failure or uncertainty without claiming success.

#### Scenario: Limit · A live short press arrives while the pendant is paused

- **WHEN** a live short press arrives while the pendant is paused
- **THEN** Life will request recording again.

### Requirement: LIFE-J018 Catch up after disconnection or a restart

Life SHALL preserve captured material while transfers catch up.

Capability: Transfer

[Implementation and checks](evidence.md#life-j018)

#### Scenario: The phone reconnects or a sync automation runs

- **WHEN** the phone reconnects or a sync automation runs
- **THEN** Life will resume eligible recorder transfer and upload.

#### Scenario: Android drains an Omi page

- **WHEN** Android drains an Omi page
- **THEN** Life will persist the record before advancing and retain the file until its last page arrives.

#### Scenario: Limit · Android restarts

- **WHEN** Android restarts
- **THEN** Life will restart sync only when enabled and both required Bluetooth grants remain.

### Requirement: LIFE-J019 Keep dictation and audible playback out of transcripts

Life SHALL exclude recognized dictation and audible playback from conversation transcription.

Capability: Recording

[Implementation and checks](evidence.md#life-j019)

#### Scenario: The Mac reports a qualifying dictation interval

- **WHEN** the Mac reports a qualifying dictation interval
- **THEN** Life will exclude overlapping audio from searchable conversation text.

#### Scenario: The phone plays a voice sample aloud

- **WHEN** the phone plays a voice sample aloud
- **THEN** Life will mark the audible interval for exclusion.

#### Scenario: Limit · A call is present without a qualifying dictation source

- **WHEN** a call is present without a qualifying dictation source
- **THEN** Life will avoid treating the call itself as dictation.

### Requirement: LIFE-J003 Identify a speaker despite an earlier failed sample

Life SHALL let the owner name a voice without an earlier failed sample blocking fresh work.

Capability: Speakers

[Implementation and checks](evidence.md#life-j003)

#### Scenario: Limit · A new sample waits behind failed work

- **WHEN** a new sample waits behind failed work
- **THEN** Life will give unattempted samples a turn across restarts.

#### Scenario: Life accepts the selected name

- **WHEN** Life accepts the selected name
- **THEN** Life will advance to the next voice.

#### Scenario: Limit · Life refuses the name

- **WHEN** Life refuses the name
- **THEN** Life will show the reason on the voice card.

### Requirement: LIFE-J020 Include visits, sleep and workouts

Life SHALL use permitted location and health evidence with its recorded time.

Capability: Daily context

[Implementation and checks](evidence.md#life-j020)

#### Scenario: The phone has a usable location fix

- **WHEN** the phone has a usable location fix
- **THEN** Life will retain its measurement time and accuracy.

#### Scenario: Health is available and the owner requests access

- **WHEN** Health is available and the owner requests access
- **THEN** Life will request sleep and workouts and advance each type only through acknowledged data.

#### Scenario: Limit · Location is unavailable

- **WHEN** location is unavailable
- **THEN** Life will leave the missing measurement absent.

### Requirement: LIFE-J021 Review device use and call history

Life SHALL show activity at the detail supported by the source.

Capability: Daily context

[Implementation and checks](evidence.md#life-j021)

#### Scenario: The owner reviews Screen Time

- **WHEN** the owner reviews Screen Time
- **THEN** Life will use recorded app or Safari domain activity without inferring page contents.

#### Scenario: Limit · A call has only a group identifier

- **WHEN** a call has only a group identifier
- **THEN** Life will avoid inventing its participants.

### Requirement: LIFE-J022 Select sources and how far back to read

Life SHALL limit historical processing to eligible sources and the chosen range.

Capability: History

[Implementation and checks](evidence.md#life-j022)

#### Scenario: The owner selects historical depth

- **WHEN** the owner selects historical depth
- **THEN** Life will show the estimate and apply the selected range subject to available budget.

#### Scenario: Limit · No source is connected

- **WHEN** no source is connected
- **THEN** Life will start from today and allow later setup.

#### Scenario: Limit · A retired Git or GitHub source has stored history

- **WHEN** a retired Git or GitHub source has stored history
- **THEN** Life will retain prior material without starting a fresh collection.

### Requirement: LIFE-J023 Bring in exported assistant and messaging histories

Life SHALL keep imported history distinct from live sync.

Capability: History

[Implementation and checks](evidence.md#life-j023)

#### Scenario: The owner imports a supported assistant export

- **WHEN** the owner imports a supported assistant export
- **THEN** Life will preserve the original copy and use eligible owner writing in memory.

#### Scenario: Limit · Another export covers the same conversation

- **WHEN** another export covers the same conversation
- **THEN** Life will retain the separate input copies.

### Requirement: LIFE-J024 Recover earlier versions of notes and messages

Life SHALL preserve previously captured versions for later inspection.

Capability: History

[Implementation and checks](evidence.md#life-j024)

#### Scenario: A retained message has been edited

- **WHEN** a retained message has been edited
- **THEN** Life will make earlier texts available in order.

#### Scenario: A note changes after its earlier version was archived

- **WHEN** a note changes after its earlier version was archived
- **THEN** Life will keep the prior version available within the archive.
