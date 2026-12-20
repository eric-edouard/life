# Honor the agent provider chosen in setup [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/onboarding-agent-defaults

An explicit Mac or Windows AI pick should let the first ask run on that subscription without another model pick.
The coordinator cleared the plan. Keep the provider intent with the setup write, separate from later memory changes.
Use the primary Codex or Claude Code account only after live T3 authentication and safety checks.
Combined setup chooses Claude. OpenRouter alone grants no agent account.
Keep existing overrides and scope restrictions. Never infer consent from an old engine value.
Prove the setup write, first ask selection, live model and auth refusal, recovery and preserved settings with fixtures.

Implemented the setup intent and live subscription check. The pinned T3 revision uses the driver id for the
primary instance. Accept its catalog-validated Life model or a single declared T3 default. An old main session
cannot answer on another account while setup waits for sign-in. Existing installations can explicitly pick again.
The first synthetic “hey” received a reply through Codex. TypeScript and 200 focused checks passed, with two
style checks skipped. Both Mac views parsed. Live accounts and installed hosts remain untested.
Next, the coordinator reviews and lands the change.
