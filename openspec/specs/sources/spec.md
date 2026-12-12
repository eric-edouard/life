# Bring data into Life Specification

## Purpose

Connect sources and preserve evidence before building memory.

## Requirements

### Requirement: Connect a messaging network

Life SHALL present the network sign-in and report the connection state.

Related sources: [NetworkSignInView.swift](../../../apps/mac/Sources/LifeApp/NetworkSignInView.swift), [network-sign-in.ts](../../../apps/server/src/host/messaging/network-sign-in.ts)

#### Scenario: Connect a messaging network

- **WHEN** the owner starts network sign-in on Mac
- **THEN** Life will present the network sign-in and report the connection state

### Requirement: Import assistant chats

Life SHALL preserve the export and use the owner's eligible writing for memory.

Related sources: [assistants-exports.ts](../../../apps/server/src/sources/assistants/assistants-exports.ts), [assistants.ts](../../../apps/server/src/sources/assistants/assistants.ts)

#### Scenario: Import assistant chats

- **WHEN** the owner imports a supported ChatGPT or Claude export
- **THEN** Life will preserve the export and use the owner's eligible writing for memory

### Requirement: Read recorded conversations

Life SHALL read it through the voice server contract.

Related sources: [voice-server-conversations.ts](../../../apps/server/src/sources/voice-server/voice-server-conversations.ts), [voice-server-call.ts](../../../apps/server/src/sources/voice-server/voice-server-call.ts)

#### Scenario: Read recorded conversations

- **WHEN** the voice server makes a conversation available
- **THEN** Life will read it through the voice server contract

### Requirement: Read health data

The phone SHALL read and report supported health records.

Related sources: [AppleHealthReader.swift](../../../apps/ios/Life/Health/AppleHealthReader.swift), [HealthReporter.swift](../../../apps/ios/Life/Health/HealthReporter.swift)

#### Scenario: Read health data

- **WHEN** the owner permits Apple Health access
- **THEN** the phone will read and report supported health records

### Requirement: Keep source history

Life SHALL retain the captured historical version.

Related sources: [archive-store.ts](../../../apps/server/src/sources/archive/archive-store.ts), [sources.md](../../../docs/sources.md)

#### Scenario: Keep source history

- **WHEN** an archived message disappears or a tracked note changes
- **THEN** Life will retain the captured historical version
