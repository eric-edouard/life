# Give agents the context to decide [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/unhobble-agents-layer-audit

Give workers enough evidence to choose their first action without changing authority. Keep events free of message content. Use the existing assignment receipt and check the visible origin before adding a separate data block. Show pending questions through the same deletion filter as prior questions. Keep outstanding work independent of conversation history. Supply platform facts at runtime for both main and workers.

## Milestones

- [x] Review · Independent plan review passed. Keep sibling notices free of quotes.
- [x] Implement · Cover fresh starts, resumes and steers, deleted and displaced requests, pending questions, empty history and host differences.
- [x] Verify · 218 focused checks passed, two style checks skipped. All 18 fabricated model cases and 45 prompt checks passed. Independent code review gates landing.

Recovery is a code revert. No migration or new permission.

## Outcome

Verification found that a follow-up Start on held work can have no conversation entry. Include the authorized quote in that case too. The regression failed before the correction and passed afterward.

The owner approved worker brief v17. Workers use the host named by the runtime, check access as needed and use a supplied quote without a redundant lookup. All 19 fabricated worker cases passed, including Windows access and both quote paths.
