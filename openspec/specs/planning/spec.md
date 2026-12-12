# Manage commitments Specification

## Purpose

Track commitments in the configured task list and distinguish future appointments from past events.

## Requirements

### Requirement: Change a to-do

Life SHALL apply it through the configured to-do backend.

Related sources: [change-todo-item.ts](../../../apps/server/src/host/acts/change-todo-item.ts), [todo-list-read.ts](../../../apps/server/src/host/watcher/todo-list-read.ts)

#### Scenario: Change a to-do

- **WHEN** the owner requests a task change
- **THEN** Life will apply it through the configured to-do backend

### Requirement: Track an appointment

Life SHALL preserve the agreed date without inventing a time.

Related sources: [arrival-appointments.ts](../../../apps/server/src/memory/appointments/arrival-appointments.ts), [appointments.ts](../../../apps/server/src/memory/appointments/appointments.ts)

#### Scenario: Track an appointment

- **WHEN** new messages establish an appointment
- **THEN** Life will preserve the agreed date without inventing a time

### Requirement: Review the past calendar

Life SHALL reconcile its own episode events without altering unrelated events.

Related sources: [past-events.ts](../../../apps/server/src/memory/reads/past-events.ts), [past-calendar.ts](../../../apps/server/src/host/outputs/past-calendar.ts)

#### Scenario: Review the past calendar

- **WHEN** past calendar sync is enabled
- **THEN** Life will reconcile its own episode events without altering unrelated events
