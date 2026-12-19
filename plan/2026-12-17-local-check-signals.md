# Interrupted private promotion checks [REVIEWING]

Created: 2026-12-17
Updated: 2026-12-17
Branch: t3/local-signal-infra

Keep interrupted checks from starting code repair. The 17 December candidate recorded two exits of 143 around 123 seconds, consistent with the parallel preflight's 120 second Bun timeout. Keep that deadline and all publication requirements.

- In promotion checks only, use a distinct nonzero exit status for a signal without findings. Use child signal metadata in preflight and the decisive ordinary wave step. Allow empty output or only the exact Bun command echo and signal notice observed for the old linter. Any other output, normal failed sibling, slow-test failure or unknown failure stays a check failure. Keep listed gates and ordinary check callers unchanged. Never parse the combined log as authority.
- Handle a directly signalled outer check with no output too. In the promoter retry the same pinned local phase on the next step once, retaining verified hosted evidence and checking production again. Persist the retry on the candidate and reset it on a fresh pin. Escalate a second interruption as infrastructure without autofix, repair or publication. Leave install and hosted fault budgets unchanged. Older check code still fails closed.
- Test real synthetic signals and the recorded output shape, mixed findings, ordinary nonzero exits, wave delivery and ordinary callers. Rehearse retry, recovery, repeat escalation and real finding routing using synthetic promotion IO only. Run focused tests in the light lane. No live state changes.

## Milestones

- [x] Plan · Independent review
- [x] Build · Propagate signal-only outcomes
- [ ] Verify · Rehearsals and strict review
- [ ] Land · Merge and verify

Independent plan review passed. A synthetic Bun timeout reproduced the signal metadata and wrapper output. Preserve a sibling failure before fail-fast cancellation. The light lane passed 35 focused tests including recovery, repeat escalation, mixed findings and scope checks. Next, obtain strict review and verify the squash.
