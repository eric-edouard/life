# Phone and computer compatibility [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/mobile-backend-version-sync

Pilots need to know which side needs updating and when a newer iPhone build exists.
Use the paired GET /host-update, including 204, for two positive protocol range endpoints
in response headers. Both sides start at [1,1]. Disjoint ranges identify the older side.
Missing, malformed, disabled or unreachable information means unknown. Keep POST, permissions,
recovery, capture and pairing unchanged. No lockout. Keep the read stable across breaking changes.

With checks enabled, include the latest confirmed external TestFlight build from the host release
snapshot until its Apple expiry. Compare dotted UTC builds numerically on each foreground refresh.
App Store Connect confirms 20261218.1422 in external testing, newer internal builds do not qualify.
Document refreshing the snapshot at release. This can lag TestFlight until the host updates.
No new outbound requests or credentials. Point pilots to TestFlight for final availability and installation.
Show action in Inbox and details in Settings, keep host offers independent. Scope is the shipping
iPhone pilot on both desktop hosts, Android has no paired update flow.

## Milestones
- [x] Check existing compatibility and update paths and platform guidance
- [x] Implement version mapping, warnings and mobile update checks
- [ ] Verify, review and land

Exercise authenticated GET with and without updater, disabled and unpaired, expiry, overlap,
both mismatches, optional newer build, equal, ahead, invalid, stale responses and recovery.

## Amendment 2
Review found an installed snapshot misses independent phone releases. With owner approval,
replace it with a fixed public GitHub raw file on main updated only for confirmed external builds
by release maintainers through a PR. Paired, enabled GET starts a nonblocking, timeout and size
bounded read at most hourly using a local timestamp. No redirects, no secrets. Return cached unexpired metadata
on subsequent GETs. Test a new build on the same host, failure, expiry and coalescing. Compatibility
headers survive unknown host phases. Keep the existing desktop flow usable.

## Outcome
Implemented amendment 2. Eight focused Swift tests and ten host and privacy tests passed locally.
SwiftUI parsed with Swift 6. Installed device behavior and TestFlight handoff remain unverified.

## Verification correction
A phone-only notice left both Inbox badges empty. Count visible phone advice in the shared
badge total, plus a visible actionable computer offer unless both refer to the same computer
update. Check phone-only, computer-only, combined, deferred, disconnected and reset states.
A still-paired phone must also see the local protocol when remote checks are off. Return the
existing protocol-only 204 before reading offers or starting a lookup. Keep POST forbidden
and reject unpaired or non-phone callers before any protocol disclosure. Test those paths.
Keep the last unexpired pilot build during refresh and transport failure. A successful empty
manifest withdraws it and expiry always wins. Test both. No new outbound traffic.

Correction implemented on t3/mobile-update-notices. Nine focused Swift tests and eleven
host and privacy tests passed locally, including counts, opt-out and withdrawal.
