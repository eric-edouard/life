# Reserve quota for the nightly provider [DONE]

Created: 2026-12-12
Updated: 2026-12-13
Branch: t3/life-nightly-provider-reserve
Thread: 1b6802e9-32a7-40cb-87e8-b74a8d06103a
Worktree: t3-87834391-50324dc1313638d5

## Objective

Keep the nightly subscription reserve when work shares its provider. Let a separate provider run under its own limits.

## Decisions

D01 (2026-12-12, owner-approved). Compare the effective workload provider, including a test override, with the configured nightly provider. Preserve monthly spending checks and the 75% threshold.

## Milestones

- [x] D01. Prove separate and shared subscriptions, update operations guidance and land the fix.

## Current state

Merged in [#3110](https://github.com/eric-edouard/life/pull/3110). Synthetic checks covered shared and separate providers. The reserve applies only to work sharing the nightly provider. Monthly limits still apply.

## Debt plan

Size: medium
Risk: normal
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: schedule.ts owns the reserve. Imports and spendGuard use it. Monthly spending is checked first.
Shape: resolve the workload once at the reserve boundary and compare to the configured engine.
State: none
Deletes: the assumption that every workload uses the nightly subscription.
Behavior: imports, backfills and evaluations on another provider no longer wait for unrelated nightly capacity.
Net lines: expected +30 / −10
Regression case: nightly-reserve-shared-provider
