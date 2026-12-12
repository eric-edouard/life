# Protect and recover Specification

## Purpose

Control costs, back up data and move between installations.

## Requirements

### Requirement: LIFE-J052 Check operating spend and choose providers or limits

Life SHALL report operating costs separately from personal payments.

Capability: Cost

[Implementation and checks](evidence.md#life-j052)

#### Scenario: The owner reviews monthly spending

- **WHEN** the owner reviews monthly spending
- **THEN** Life will distinguish billed usage from subscription usage.

#### Scenario: Limit · A guarded historical job would start after the billed amount is exhausted

- **WHEN** a guarded historical job would start after the billed amount is exhausted
- **THEN** Life will hold that job and explain the limit.

### Requirement: LIFE-J053 Export a phone recording library and restore a separate copy

Life SHALL make a separate recoverable copy of the phone recording library.

Capability: Recovery

[Implementation and checks](evidence.md#life-j053)

#### Scenario: The owner exports the library

- **WHEN** the owner exports the library
- **THEN** Life will include recordings, timeline, pending edits and checksums while excluding rebuildable playback and upload state.

#### Scenario: The owner selects an unpacked backup

- **WHEN** the owner selects an unpacked backup
- **THEN** Life will validate it before restoring into a separate folder.

#### Scenario: Limit · The selected archive is not a backup

- **WHEN** the selected archive does not identify itself as a backup
- **THEN** Life will reject it before restoring recordings.

### Requirement: LIFE-J054 Move voice recordings between computers

Life SHALL let the owner transfer recordings through the computer’s Voice menu.

Capability: Recovery

[Implementation and checks](evidence.md#life-j054)

#### Scenario: The owner chooses export recordings

- **WHEN** the owner chooses export recordings
- **THEN** Life will start a Voice export.

#### Scenario: The owner selects a Voice export for import

- **WHEN** the owner selects a Voice export for import
- **THEN** Life will use the recording import path separately from full Life recovery.

#### Scenario: Limit · The voice export fails verification

- **WHEN** a file differs from the exported copy
- **THEN** Life will refuse the import and leave existing recordings unchanged.

### Requirement: LIFE-J055 Back up the computer and recover a complete snapshot

Life SHALL support encrypted recovery of the computer’s stored Life data.

Capability: Recovery

[Implementation and checks](evidence.md#life-j055)

#### Scenario: The owner enables backups

- **WHEN** the owner enables backups
- **THEN** Life will provide the key and create encrypted snapshots of memory, state and archive.

#### Scenario: The owner restores a complete snapshot

- **WHEN** the owner restores a complete snapshot
- **THEN** Life will identify credentials and pairings that must be supplied again.

#### Scenario: Limit · The destination already contains protected data

- **WHEN** restoring a snapshot would overwrite an existing installation
- **THEN** Life will refuse the restore and preserve the existing data.

### Requirement: LIFE-J056 Move the whole installation to a new Mac

Life SHALL support relocation through an installation export.

Capability: Recovery

[Implementation and checks](evidence.md#life-j056)

#### Scenario: The owner exports the existing installation

- **WHEN** the owner exports the existing installation
- **THEN** Life will include a checksum manifest and identify omitted material.

#### Scenario: The owner restores on a new computer

- **WHEN** the owner restores on a new computer
- **THEN** Life will use the transferred data and require credentials to be reconnected.

#### Scenario: Limit · Installation transfer fails partway

- **WHEN** the import into a fresh installation fails partway
- **THEN** Life will remove the partial installation.
