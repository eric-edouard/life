# Commitments and agent work Specification

## Purpose

Track commitments, delegate work and take it back.

## Requirements

### Requirement: LIFE-J046 Change a task or allow eligible promises to become tasks

Life SHALL change tasks through the configured backend within the granted authority.

Capability: Tasks

[Implementation and checks](evidence.md#life-j046)

#### Scenario: The owner requests a task change

- **WHEN** the owner requests a task change
- **THEN** Life will apply it to the selected list and record its outcome.

#### Scenario: An automatic addition is proposed

- **WHEN** an automatic addition is proposed
- **THEN** Life will require current permission, a qualifying owner-attributed voice observation and an eligible private list.

#### Scenario: Limit · The configured daily allowance is zero or exhausted

- **WHEN** the configured daily allowance is zero or exhausted
- **THEN** Life will decline automatic creation.

#### Scenario: Limit · The owner removes an automatically added task

- **WHEN** the owner removes an automatically added task
- **THEN** Life will suspend automatic additions until permission is renewed.

### Requirement: LIFE-J047 Track, remove or restore a future appointment

Life SHALL keep one appointment for an agreement and respect its confirmed details.

Capability: Calendar

[Implementation and checks](evidence.md#life-j047)

#### Scenario: A meeting appears in both an arrival and nightly processing

- **WHEN** a meeting appears in both an arrival and nightly processing
- **THEN** Life will reconcile it as one event, preserving the date and identifying any guessed time.

#### Scenario: The owner removes a Life appointment successfully

- **WHEN** the owner removes a Life appointment successfully
- **THEN** Life will suppress recreation during sync until undo.

#### Scenario: Limit · Removal fails

- **WHEN** removal fails
- **THEN** Life will leave the removal unrecorded.

### Requirement: LIFE-J048 Review payments and check a possible match

Life SHALL show payment evidence without inventing a time or confirmation.

Capability: Money

[Implementation and checks](evidence.md#life-j048)

#### Scenario: Limit · A payment is known only by day

- **WHEN** a payment is known only by day
- **THEN** Life will show it on that day without an exact time.

#### Scenario: A notification concerns a possible payment match

- **WHEN** a notification concerns a possible payment match
- **THEN** Life will keep verification in the app and reject a stale shortcut confirmation.

### Requirement: LIFE-J049 Start, stop or redirect work and inspect an agent’s permissions

Life SHALL dispatch work through the registered agent configuration.

Capability: Delegation

[Implementation and checks](evidence.md#life-j049)

#### Scenario: The owner starts or redirects work

- **WHEN** the owner starts or redirects work
- **THEN** Life will record the request and distinguish it from the agent service’s outcome.

#### Scenario: The owner chooses Stop on the phone

- **WHEN** the owner chooses Stop on the phone
- **THEN** Life will request confirmation before stopping the agent.

#### Scenario: The owner inspects posting permissions on the phone

- **WHEN** the owner inspects posting permissions on the phone
- **THEN** Life will show the allowed repositories and direct changes to the computer.

### Requirement: LIFE-J006 Take over a matter and hand it back

Life SHALL respect owner control of an open matter until hand-back or closure.

Capability: Delegation

[Implementation and checks](evidence.md#life-j006)

#### Scenario: The owner takes over during an active turn

- **WHEN** the owner takes over during an active turn
- **THEN** Life will hold back new automatic events for that matter while allowing the owner’s words through.

#### Scenario: The owner hands it back

- **WHEN** the owner hands it back
- **THEN** Life will make pending eligible events available once.

#### Scenario: Limit · The owner attempts to take a closed matter

- **WHEN** the owner attempts to take a closed matter
- **THEN** Life will leave it closed.

### Requirement: LIFE-J059 Continue an agent session on the computer and release it

Life SHALL coordinate a supported agent session between Life and the computer.

Capability: Delegation

[Implementation and checks](evidence.md#life-j059)

#### Scenario: Limit · The owner requests continuation while its turn is running

- **WHEN** the owner requests continuation while its turn is running
- **THEN** Life will refuse the handoff without opening a second session.

#### Scenario: The session is open on the computer

- **WHEN** the session is open on the computer
- **THEN** Life will hold its wakes and allow them to resume when released.

### Requirement: LIFE-J050 Resume work on a reply, a visit or a payment

Life SHALL resume waiting work only for an eligible event.

Capability: Follow-up

[Implementation and checks](evidence.md#life-j050)

#### Scenario: A matching reply or transcribed voice note arrives

- **WHEN** a matching reply or transcribed voice note arrives
- **THEN** Life will wake the configured wait without treating the incoming text as instructions.

#### Scenario: Limit · A location wait observes a stay that predates the wait

- **WHEN** a location wait observes a stay that predates the wait
- **THEN** Life will avoid treating it as a fresh arrival.

#### Scenario: Limit · One payment matches both a matter and its agent

- **WHEN** one payment matches both a matter and its agent
- **THEN** Life will wake the matter once.

### Requirement: LIFE-J051 Inspect actions, changes and processing history

Life SHALL make the outcome of work inspectable.

Capability: Accountability

[Implementation and checks](evidence.md#life-j051)

#### Scenario: The owner checks the action log

- **WHEN** the owner checks the action log
- **THEN** Life will show recorded actions separately from pending requests.

#### Scenario: Limit · The owner investigates missing information

- **WHEN** the owner investigates missing information
- **THEN** Life will offer processing history and recent memory changes.
