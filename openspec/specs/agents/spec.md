# Work with agents Specification

## Purpose

Delegate work to registered agents and follow their decisions and progress.

## Requirements

### Requirement: Register an agent

Life SHALL use the registered configuration for dispatch.

Related sources: [change-registered-agent.ts](../../../apps/server/src/host/agents/change-registered-agent.ts), [registered-agents.ts](../../../apps/server/src/host/agents/registered-agents.ts)

#### Scenario: Register an agent

- **WHEN** the owner changes a registered agent
- **THEN** Life will use the registered configuration for dispatch

### Requirement: Ask by voice

Life SHALL surface the answer or a reason it could not complete the request.

Related sources: [hear-wake-words.ts](../../../apps/server/src/host/watcher/hear-wake-words.ts), [voice.md](../../../docs/use/voice.md)

#### Scenario: Ask by voice

- **WHEN** Life detects a supported spoken wake phrase
- **THEN** Life will surface the answer or a reason it could not complete the request

### Requirement: Follow ongoing work

Life SHALL show its progress and supporting evidence.

Related sources: [MatterFullScreenView.swift](../../../apps/ios/Life/Items/MatterFullScreenView.swift), [MatterEvidenceRow.swift](../../../apps/ios/Life/Items/MatterEvidenceRow.swift), [testUnderWayRowOpensItsMatter](../../../apps/ios/LifeE2E/Flows.swift#L576)

#### Scenario: Follow ongoing work

- **WHEN** the owner opens an underway matter
- **THEN** Life will show its progress and supporting evidence

### Requirement: Answer an agent question

Life SHALL route the answer to the associated question.

Related sources: [agent-question-card.ts](../../../apps/server/src/memory/decisions/agent-question-card.ts), [answer-agent-question.ts](../../../apps/server/src/memory/decisions/answer-agent-question.ts)

#### Scenario: Answer an agent question

- **WHEN** the owner answers a question card
- **THEN** Life will route the answer to the associated question

### Requirement: Authorize an Apify run

Life SHALL require the owner's explicit run option before starting it.

Related sources: [decision-apify-run.ts](../../../apps/server/src/host/cards/decision-apify-run.ts), [tasks.md](../../../docs/tasks.md)

#### Scenario: Authorize an Apify run

- **WHEN** an agent proposes a paid run
- **THEN** Life will require the owner's explicit run option before starting it
