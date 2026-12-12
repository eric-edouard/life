# Use the Android client Specification

## Purpose

Pair, answer cards and transfer recordings from an Omi.

## Requirements

### Requirement: Pair Android

Android SHALL read the connection details for the offered services.

Related sources: [Pairing.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Pairing.kt)

#### Scenario: Pair Android

- **WHEN** the owner opens a supported pairing link
- **THEN** Android will read the connection details for the offered services

### Requirement: Use the Android thread

Android SHALL show the thread and allow questions and card answers.

Related sources: [ThreadScreen.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/ThreadScreen.kt)

#### Scenario: Use the Android thread

- **WHEN** the owner opens the paired Android client
- **THEN** Android will show the thread and allow questions and card answers

### Requirement: Sync an Omi recording

The phone SHALL retain records locally for upload to the voice server.

Related sources: [OmiDrain.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/OmiDrain.kt), [Outbox.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Outbox.kt), [Uploader.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Uploader.kt)

#### Scenario: Sync an Omi recording

- **WHEN** the Android phone drains an Omi
- **THEN** the phone will retain records locally for upload to the voice server
