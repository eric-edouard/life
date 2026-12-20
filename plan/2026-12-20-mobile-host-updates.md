# Update the paired computer from iPhone [READY]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/mobile-host-updates
PRs: pending

## Outcome

The owner sees the installed and offered versions, approved release notes and Update or Later in Life on iPhone. One explicit tap can update a normally installed, writable, unattended host. Losing the phone connection during a restart is expected. Success requires fresh evidence from the running replacement. If the replacement fails to start or stay up, the computer itself restores and verifies the previous working app. There is a brief interruption on a single computer. No claim of uninterrupted service during replacement, OS sleep or a power cut.

## Decisions

* Keep the existing GitHub feeds, updateChecks opt-out, normal check intervals, platform installers and desktop prompts. No second feed, push payload, agent tool or shell command from the phone. A host without this capability needs its first desktop upgrade. Portable, development and non-writable installs cannot offer remote installation. Keep checks independent from ordinary work.
* The connector and updaters run in distinct processes. Use a private, bounded, atomic file handoff under the host state directory, fixed filenames and typed data. Updater publishes current version, platform, phase, plain bounded notes, target, fresh random offer ID and heartbeat. Only the authenticated owner's paired phone (isHisPhone, no agent, no generic OAuth client, check current pairing) can GET /host-update or POST a strict small {offerId, action: update|later} to it. No path, URL, credentials or command arguments. No-store, bounded input, no logging secrets. POST acknowledges receipt only. Serialize admission, reject stale or competing decisions, expire commands, bind to the exact offer and current process, consume once. Invalidate on restart, supersession, opt-out and local decisions. Updater rechecks eligibility and idle conditions. Concurrent local and phone choices share one state machine.
* Show an inline request in the thread and a way back in Settings, using the existing paired connector. Fetch on foreground, periodic while active, faster during an attempt with bounded retry. Scope to the pairing, discard stale replies and never replay an install on timeout. Later quiets that offer until the next normal reminder. Retain the expected version across app exit. During loss say reconnecting, then show last confirmed state and recovery guidance if unreachable. Show the actual running version, failed update, verified recovery or manual action needed. No repeated bad-version prompts.
* Windows keeps the selected Full package and verifies exact filename, digest and size before Velopack. macOS uses the actual Sparkle item and a single reply path for either local or phone approval, retaining signing, notarization and the normal UI. Never simulate a click, auto-approve a different release, bypass an OS prompt or grant new privileges. Require a per-user writable installation and a tested recovery path before offering an unattended swap. Defer when busy, drain and stop the app's own workers, bound waits.
* Arm an independent per-user recovery process **before** allowing the installer to take over. Keep a verified last-good application outside the replacement tree and a crash-safe transaction under a single-writer lock. Verify source and target identity, trusted fixed install locations, free space and rollback eligibility first. Never restore or delete user data, pairings, settings, credentials or databases. No incompatible storage changes allowed in a rollback-capable release. No arbitrary path operations or killing unrelated processes. Never race an active installer. Ensure a login restart can resume interrupted recovery independently of the new binary.
* Require the expected version, live app and critical helpers including a local serving connector, correlated with this attempt, then a 90-second stable window within a bounded startup deadline (10 minutes). No dependence on Internet, phone reachability or cloud accounts. On failed launch, wrong version, crash loop or timeout, quiesce only this installation, restore the saved app once and check it the same way. Keep evidence and stop on failed restoration. Preserve a safe copy if interrupted, recover idempotently after restart, suppress automatic retries of failed releases. Fail closed before any swap if recovery cannot be armed. Document OS and power loss boundaries.

## Milestones

- [ ] Contract · Prove owner-phone-only reads and decisions, bounded validation, supersession, opt-out, racing approvals, replay, stale heartbeat, private state and crash recovery. Document authority and privacy.
- [ ] Windows · Exercise real installed acceptance, delayed idle, wrong digest, successful restart, failed replacement with verified rollback, survival of data and pairing, restart during recovery and failed rollback. Preserve desktop consent proof.
- [ ] Mac · Prove Sparkle handoff with one reply, invalid signer refusal, cancelled and blocked installs, healthy replacement and independent failed-launch restore in isolated bundles. Check signed release rehearsal where available.
- [ ] iPhone · Exercise Later, reopen, explicit acceptance, duplicate taps, lost responses, foreground after restart, stale pairing and accurate success/rollback display.
- [ ] Delivery · Independent Strict review, check both installed paths and failure injection, verify release artifacts and feeds and internal TestFlight access. No public remote update claim until native evidence exists. Keep the approved pilot release moving through normal gates without a duplicate cut.

Start with independent plan review. Revise any unsafe mechanism before implementing it.
