# memory/matters/

Matters (ongoing topics/obligations), their SQLite index, lifecycle/folds, instructions, attention rules, protection, and bounded read helpers.

## What lives here

| Area | Key files |
| --- | --- |
| Core model & writer | `matters.ts`, `matter-writer.ts`, `matter-folds.ts`, `matter-events.ts`, `matter-document.ts`, `matter-titles.ts`, `matter-subject.ts`, `matter-direct.ts`, `matter-steps.ts`, `matter-due.ts`, `matter-asleep.ts`, `matter-support.ts`, `matter-look.ts`, `move-ended.ts`, `close-junked-matters.ts`, `held-matters.ts`. |
| Index & reads | `matter-index.ts`, `matter-index-reads.ts`, `matter-index-schema.ts`, `matter-match-keys.ts`, `matter-candidates.ts`, `matter-briefing-input.ts`, `matter-hidden-sources.ts`. |
| Attention, delivery & controls | `matter-attention.ts`, `matter-delivery.ts`, `matter-controls.ts`, `matter-protection.ts`, `matter-scope.ts`, `interruption-level.ts`, `approvals-preference.ts`. |
| Instructions & rules | `instructions.ts`, `instruction-schemas.ts`, `apply-instruction.ts`, `rule-matches.ts`, `convert-instructions-v2.ts`, `convert-daily-todo-limit.ts`. |

## Where to start

- Matter types and lifecycle: `matters.ts`, `matter-writer.ts`, `matter-folds.ts`.
- Querying matters fast: `matter-index.ts` and `matter-index-reads.ts`.
- Owner instructions and rule matching: `instructions.ts`, `apply-instruction.ts`, `rule-matches.ts`.
- Interruption and delivery rules: `matter-attention.ts` and `matter-delivery.ts`.
