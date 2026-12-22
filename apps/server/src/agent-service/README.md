# agent-service/

Reference: what starts and wakes the owner's agents.

Life does not think for its agents. It decides when one wakes, tells it what happened, hands it tools, and keeps the
record of what it did. A folder uses only the folders above it.

| Folder                    | What it does                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `store/`                  | The one place that writes what the agents were given and what they did.              |
| `runtimes/`               | Runs an agent on T3, and stops it from sending by itself.                            |
| `owner-requests/`         | An agent's question to the owner: asking, waiting, bringing back the answer.         |
| `assignments/`            | A piece of work: who has it, and what a new agent is told about it.                  |
| `agent-turns/`            | One turn of an agent, from start to end, and picking up after a crash.               |
| `moves/`                  | Moving an agent, or one matter, to another account, program or agent.                |
| `wakes/`                  | When an agent wakes, and what for.                                                   |
| `main-session/`           | Ask Life: the owner's own conversation, its questions to the other agents.           |
| `registered-agent-tools/` | The tools an agent can call, by role.                                                |
| `test-support/`           | A made-up agent service for the tests.                                               |

Two files sit lower than their folder, because the others need them: `runtimes/contract.ts`, what running an
agent means, comes first of all, and `wakes/wake-rule.ts`, the rule that says when to wake, comes right after `store/`.

The files at the root put it together: `agent-service.ts` starts it, `agent-service-cycle.ts` is what it does every five
seconds, in order, `agent-tool-port.ts` says who answers each request, `life-entry.ts` is its command.

## Where to start

- Everything one tick does, in order: `agent-service-cycle.ts`.
- Which tools an agent gets: `registered-agent-tools/work-tools.ts`. Ask Life's own are in
  `registered-agent-tools/main-session-tools.ts`.
- What each event means for waking: `../agent-service-reads/wake-policy.ts`.
- What an agent may do, and what stops it: `runtimes/send-guard.ts`, and [the agents' limits](../../../../SECURITY.md).
- The rules before changing anything here: `.claude/rules/agent-service.md`.
