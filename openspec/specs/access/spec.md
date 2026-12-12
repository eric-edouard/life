# Set up and control access Specification

## Purpose

Set up Life, control access and choose how it behaves.

## Requirements

### Requirement: LIFE-J007 Set up the computer and resume incomplete steps

Life SHALL guide setup according to the computer and completed steps.

Capability: Get started

[Implementation and checks](evidence.md#life-j007)

#### Scenario: The owner opens setup again on Mac

- **WHEN** the owner opens setup again on Mac
- **THEN** Life will offer the setup flow and integration status from the menu.

#### Scenario: Limit · A Windows setup request lacks a valid local key

- **WHEN** a Windows setup request lacks a valid local key
- **THEN** Life will refuse the request.

#### Scenario: Limit · A Windows setup step fails

- **WHEN** a Windows setup step fails
- **THEN** Life will show the reason without advancing.

### Requirement: LIFE-J008 Pair a phone and recover a failed attempt

Life SHALL pair a phone without losing a working connection on a failed replacement.

Capability: Get started

[Implementation and checks](evidence.md#life-j008)

#### Scenario: The owner scans or pastes a valid pairing link and completes pairing

- **WHEN** the owner scans or pastes a valid pairing link and completes pairing
- **THEN** Life will open the corresponding Life thread and bind new requests to that pairing.

#### Scenario: Limit · An iPhone replacement link is refused

- **WHEN** an iPhone replacement link is refused
- **THEN** Life will preserve the previous connection and show the refusal.

#### Scenario: Limit · Android receives an address reachable only through Mac Link

- **WHEN** Android receives an address reachable only through Mac Link
- **THEN** Life will explain the unsupported route.

### Requirement: LIFE-J009 Connect an assistant or withdraw its access

Life SHALL give connected clients only the approved access.

Capability: Get started

[Implementation and checks](evidence.md#life-j009)

#### Scenario: A paired assistant requests a tool

- **WHEN** a paired assistant requests a tool
- **THEN** Life will check its grant and role before handling the request.

#### Scenario: The owner opens paired apps

- **WHEN** the owner opens paired apps
- **THEN** Life will list the connected clients and require confirmation to revoke one.

#### Scenario: Limit · An agent attempts revocation

- **WHEN** an agent attempts revocation
- **THEN** Life will refuse the change.

### Requirement: LIFE-J010 Choose a remote address and diagnose connectivity

Life SHALL show how to reach the computer and distinguish silence from a phone outage.

Capability: Connectivity

[Implementation and checks](evidence.md#life-j010)

#### Scenario: The owner opens connection diagnostics

- **WHEN** the owner opens connection diagnostics
- **THEN** Life will show the connection state and available recovery steps.

#### Scenario: Limit · The running phone stays online while the computer is silent for two minutes

- **WHEN** the running phone stays online while the computer is silent for two minutes
- **THEN** Life will notify once and report recovery on the next answer.

#### Scenario: Limit · The phone itself goes offline

- **WHEN** the phone itself goes offline
- **THEN** Life will break the silence interval.

### Requirement: LIFE-J011 Recover a signed-out account or failed service

Life SHALL help the owner reconnect a source that needs attention.

Capability: Connectivity

[Implementation and checks](evidence.md#life-j011)

#### Scenario: Limit · A network needs sign-in

- **WHEN** a network needs sign-in
- **THEN** Life will offer its supported sign-in steps and report the resulting state.

#### Scenario: Limit · A Windows integration needs attention

- **WHEN** a Windows integration needs attention
- **THEN** Life will flag its status in the tray.

#### Scenario: Limit · The owner retries a failed Mac service

- **WHEN** the owner retries a failed Mac service
- **THEN** Life will report its status without treating the retry as proof of fresh data.

### Requirement: LIFE-J012 Choose profile details, language and reading preferences

Life SHALL apply the selected preference without rewriting unrelated choices.

Capability: Personalization

[Implementation and checks](evidence.md#life-j012)

#### Scenario: The owner changes a supported profile, language, appearance or spacing value

- **WHEN** the owner changes a supported profile, language, appearance or spacing value
- **THEN** Life will apply that value in its scope.

#### Scenario: Limit · The change requires confirmation

- **WHEN** the change requires confirmation
- **THEN** Life will show its effect before committing it.

#### Scenario: Limit · A setting needs the computer

- **WHEN** a setting needs the computer
- **THEN** Life will offer the corresponding computer step.

### Requirement: LIFE-J013 Set a rule for everything, a chat or a matter and restore a revision

Life SHALL let the owner inspect, change and restore scoped instructions.

Capability: Personalization

[Implementation and checks](evidence.md#life-j013)

#### Scenario: The owner adds a rule from a matter or chat

- **WHEN** the owner adds a rule from a matter or chat
- **THEN** Life will keep that subject fixed and distinguish broader rules.

#### Scenario: Limit · A rule would close matching matters

- **WHEN** a rule would close matching matters
- **THEN** Life will ask for confirmation before changing them.

#### Scenario: Limit · The owner restores a previous revision

- **WHEN** the owner restores a previous revision
- **THEN** Life will make that instruction available again.

### Requirement: LIFE-J014 Choose when Life starts, updates or stops

Life SHALL respect startup and maintenance choices.

Capability: Maintenance

[Implementation and checks](evidence.md#life-j014)

#### Scenario: The Windows login preference is disabled

- **WHEN** the Windows login preference is disabled
- **THEN** Life will remove Life’s startup entry.

#### Scenario: A newer full Windows package is available

- **WHEN** a newer full Windows package is available
- **THEN** Life will check its size and digest and wait until idle before installing.

#### Scenario: The owner chooses Quit from the menu

- **WHEN** the owner chooses Quit from the menu
- **THEN** Life will end the application session.
