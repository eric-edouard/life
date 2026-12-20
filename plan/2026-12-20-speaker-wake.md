# Verify spoken wakes [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/reject-other-speaker-wake

Owner approved replacing immediate unnamed wakes. In the shared host watcher, require owner attribution before handing any wake words or follow-up to Ask Life. Keep existing capture, press, typed and misheard paths. Verified requests incur no new wait. Drop other speakers. Hold unknown candidates up to 40 seconds from first sight using pending hearings, including split greetings, same-span speech and separate continuation polls. On expiry use the low-confidence direct retry outcome with no unverified content or agent turn. Never upgrade a timed-out request or bypass a blocked root through a tail. Keep marks owner-only. No migration. Speaker recognition can still be wrong.

## Milestones

- [x] Review the approved speaker rule and retry path
- [x] Implement and test wake and continuation checks
- [x] Prepare for independent review and landing

Prove immediate owner, delayed owner once, delayed guest, unknown timeout and late replay, mixed speech, split and marked wakes, continuation, direct retry and no agent turn with synthetic watcher and intake tests. Check queue timing, update policy docs and keep the private regression outside the source tree.

The shared watcher now gates complete candidates and later tails. Receipt time bounds naming even during new speech. Timeout uses the existing direct retry with an empty quote. A deliberate fresh button press retains its own policy.

Local synthetic watcher, queue and intake checks passed (83 tests). Type checking reported six errors outside the changed files. Review and delivery are tracked separately.
