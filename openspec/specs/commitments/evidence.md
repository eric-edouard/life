# Commitments and agent work evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J046

Change a task or allow eligible promises to become tasks

Evidence: [preferences.ts](../../../apps/server/src/core/preferences.ts), [change-todo-item.ts](../../../apps/server/src/host/acts/change-todo-item.ts)

Related tests: [change-todo-item.test.ts](../../../apps/server/src/host/acts/change-todo-item.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `change-todo-item.test.ts`.

## LIFE-J047

Track, remove or restore a future appointment

Evidence: [appointment.ts](../../../apps/server/src/records/appointment.ts), [appointments-calendar.ts](../../../apps/server/src/host/outputs/appointments-calendar.ts), [appointment-tools.ts](../../../apps/server/src/host/http/tools/appointment-tools.ts)

Related tests: [appointments-calendar.test.ts](../../../apps/server/src/host/outputs/appointments-calendar.test.ts)

## LIFE-J048

Review payments and check a possible match

Evidence: [payment-slip.ts](../../../apps/server/src/memory/owner-requests/payment-slip.ts), [payments-read.ts](../../../apps/server/src/memory/reads/payments-read.ts), [OwnerRequestNotification.swift](../../../apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift)

Related tests: [payments-read.test.ts](../../../apps/server/src/memory/reads/payments-read.test.ts), [payments.test.ts](../../../apps/server/src/memory/reads/payments.test.ts), [OwnerRequestNotificationTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/OwnerRequestNotificationTests.swift)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `payments-read.test.ts`, `payments.test.ts`, `OwnerRequestNotificationTests.swift`.

## LIFE-J049

Start, stop or redirect work and inspect an agent’s permissions

Evidence: [registered-agent.ts](../../../apps/server/src/records/registered-agent.ts), [change-registered-agent.ts](../../../apps/server/src/host/agents/change-registered-agent.ts), [AgentPostRepos.swift](../../../apps/ios/Life/Settings/AgentPostRepos.swift), [AgentPage.swift](../../../apps/ios/Life/Settings/AgentPage.swift), [agent-tools.ts](../../../apps/server/src/host/http/tools/agent-tools.ts), [automatic-matter-assignment.ts](../../../apps/server/src/agent-service/wakes/automatic-matter-assignment.ts)

Related tests: [automatic-matter-assignment.test.ts](../../../apps/server/src/agent-service/wakes/automatic-matter-assignment.test.ts), [agent-post-repos.test.ts](../../../apps/server/src/host/agents/agent-post-repos.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `automatic-matter-assignment.test.ts`, `agent-post-repos.test.ts`.

## LIFE-J006

Take over a matter and hand it back

Evidence: [steer-running-turns.ts](../../../apps/server/src/agent-service/wakes/steer-running-turns.ts), [MatterControlBar.swift](../../../apps/ios/Life/Items/MatterControlBar.swift), [hand-back.ts](../../../apps/server/src/agent-service/wakes/hand-back.ts), [arrival-route.ts](../../../apps/server/src/agent-service/wakes/arrival-route.ts)

Related tests: [owner-holds.test.ts](../../../apps/server/src/agent-service/wakes/owner-holds.test.ts), [arrival-route.test.ts](../../../apps/server/src/agent-service/wakes/arrival-route.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `owner-holds.test.ts`, `arrival-route.test.ts`.

Case notes: [Reconciliation](../../../docs/research/2026-12-12-product-discovery/reconciliation.md#life-j006).

## LIFE-J059

Continue an agent session on the computer and release it

Evidence: [agent-tools.ts](../../../apps/server/src/host/http/tools/agent-tools.ts), [continue-on-mac.ts](../../../apps/server/src/agent-service/moves/continue-on-mac.ts)

Related tests: [continue-on-mac.test.ts](../../../apps/server/src/agent-service/moves/continue-on-mac.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `continue-on-mac.test.ts`.

## LIFE-J050

Resume work on a reply, a visit or a payment

Evidence: [wake-rule.ts](../../../apps/server/src/agent-service/wakes/wake-rule.ts)

Related tests: [wait-on-words.test.ts](../../../apps/server/src/agent-service/wakes/wait-on-words.test.ts), [content-is-data.test.ts](../../../apps/server/src/agent-service/wakes/content-is-data.test.ts), [wait-on-places.test.ts](../../../apps/server/src/agent-service/wakes/wait-on-places.test.ts), [wait-on-payments.test.ts](../../../apps/server/src/agent-service/wakes/wait-on-payments.test.ts)

## LIFE-J051

Inspect actions, changes and processing history

Evidence: [action-log.ts](../../../apps/server/src/host/agents/action-log.ts), [life-status-tools.ts](../../../apps/server/src/host/http/tools/life-status-tools.ts), [event-tools.ts](../../../apps/server/src/host/http/tools/event-tools.ts)

Related tests: [action-log.test.ts](../../../apps/server/src/host/agents/action-log.test.ts)
