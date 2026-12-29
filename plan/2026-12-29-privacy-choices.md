# Privacy choices and retention [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branches: t3/privacy-erasure-ux (merged #6581), t3/privacy-reporting

Keep every model, capture, reporting and recovery option available. Explain actual recipients before choices and distinguish a hidden record from erased bytes. No live data, deployments, paid calls or destructive operations.

## Milestones

- [x] Claims · Correct README, SECURITY and public privacy docs against actual send paths, AI inputs, speech, plaintext Live Activities, reporting defaults and restore limits. Compare source and copy, check links. No runtime change.
- [x] Reporting · Remove watcher auto-consent and setup Start auto-consent. Missing analytics, diagnostics and setup are off on fresh start and restore. Preserve existing false and UUID/time pairs exactly. Earlier automatic and deliberate on values are indistinguishable. Say so and keep separate controls. Mint only on confirmed enable through existing settings writer. Keep setup events after Start only. Check absent, false, valid, malformed, mixed, repeated enable, revoke, re-enable, stale queued uploads, failure and restore with synthetic settings and intercepted sends. Verify no pre-opt-in event, no startup work added and no old choices overwritten. No schema migration. Older binaries can re-enable missing defaults, so retain the opt-in fix on rollback.
- [ ] Community onboarding · Add one native screen before finishing the phone walkthrough. Show how optional reporting helps improve the open project for everyone, with a concrete example, a small accessible illustration, accurate fields and exclusions, and two independent switches. Reflect actual stored choices. Skip without writing or asking again, including offline. Verify saved, mixed, missing, failed, retry, resume and revoked states, narrow screens and large text. Design selection pending.
- [ ] Disclosure · Use existing setup and Privacy layouts on Mac, Windows, iPhone and Android. Check model, speech and reporting text against actual local and remote routes, keep all choices, inspect changed screens with synthetic fixtures and the shared Mac lock.
- [ ] Activity · After the paired aiOverview.privacy contract lands, show up to 50 direct AI events in Privacy, newest first. Show volatile window, recipient, categories and attempted, blocked or unknown. Never infer delivery. Test missing, unknown, empty, offline and full states. No new polling, persistence, or strict switch. Seek design selection before new UI.
- Out of scope: operating system disk encryption. No probes, status, settings, readiness checks or prompts. Describe only what Life itself stores and protects.
- [x] Retention · Warn at Forget preview and restore that older copies can return. Verify synthetic older restore with storage owner. Trace derived copies, thread cleanup, offline refresh, source stores, history, staging, snapshots and external copies. Preserve preview, digest, one writer and receipts. Owner scope decision: preserve hide-on-read and targeted cleanup. Permanent erasure, key destruction, snapshot rewriting and history replay are out of scope.

Land independently useful batches after focused synthetic tests, hosted static checks and independent review. Rebase before landing. Revert copy independently. No rollback can recall data already sent. Verify desktop hosts and shared clients separately and record gaps. Independent plan review cleared the claims, activity contract and retention warnings. Claims now describe the current behavior, including the readable push exception. Update reporting defaults with the behavior. Before implementing reporting, review the Start boundary, event timing and onboarding changes.

## Reporting review changes

- Mac and Windows keep a new setup opt-in in the welcome screen until Start. Deselect or leave before Start and no new enable is stored. Turn off an existing consent immediately via the existing writer, retain failure/retry, and never submit an enable on failed opt-out. At Start save only an explicit pending enable through settings set --setup, then report the computer step. Emit setup_started for that successful transition once, using the new ID. No ID or event from Start alone. Supervisor events and toggle saves before Start must produce zero captures. Test restart before and after Start, repeats, finish once, unavailable settings and busy lock. No new stored state.
- Gate optional phone analytics and diagnostics independently before tracking, queueing and sending. Retain operational local health and pairing functions. Pass event time captured before asynchronous delivery to the paired route. Drop missing, invalid, stale or future timestamps for forwarding. Check at the host against the current consent period, including delayed uploads across enable and revoke. Verify offline queues, failed reads, switching hosts, Android and Apple. No change to external report fields. Drop unprovable events rather than backfill.
- Implement the approved community invitation and collapsed AI activity layouts. Keep the native walk and accessible layout on iPhone, Mac and Android. Explain the open project, recipient, IP, random IDs, fields and exclusions. Verify large text, narrow layout, independent switches, skip, retry and no repeat. The coordinator handles the single visual selection.

## First answer across devices

- A fresh paired owner app settings read indicates reportingUnanswered only when both ongoing fields are absent. An explicit false, existing ID, or partial choice suppresses the invitation everywhere. Keep effective controls off by default. A missing capability, stale read, offline host or repeat walk skips this invitation without writing. Setup progress remains separate, only from Start to pairing.
- On explicit completion submit both booleans together, including false/false, through change_setting with an initialReporting flag restricted to a confirmed owner app tap. Reject other keys, duplicates, partial, null, agent, spoken and mixed writes. Under the existing settings lock check both raw fields again before creating IDs. If another device or Settings already answered, preserve that answer, create no receipt or event for the losing attempt and reread the actual choices. A retry after a lost response must not rotate IDs. Keep normal Settings edits unchanged. No new storage or separate writer.
- Test missing, partial, both off, independent enables, prior IDs, restore, old hosts, failed reads, simultaneous conflicting submissions, lost response retry and later manual changes. No backfill. Verify setup consent never sets either ongoing field and vice versa.

## Reporting timing

- Apply the same rule to Mac and Windows helper and browser reporting. Carry the original occurrence time, or start of the measured interval for sessions, dwell and latency, through asynchronous boundaries. Refuse missing, invalid, future and prior-period captures locally. Check Mac sessions spanning opt-in and Mac and Windows failures delayed through revoke and re-enable. Preserve unrelated local operational diagnostics.
- Check the earliest contributing observation, including retry counters, previous screens, permission and network transitions, accumulated durations and session kind. Reset optional tracking state at each consent change or omit stale fields. Where the period is unknown, discard the report. Test a new retry after opt-in and after re-enabling, plus a network interval spanning enable, on both desktop paths and phone equivalents. The first new retry must not reveal a prior count or surface.

## Privacy details

Show the approved collapsed direct AI attempts row in Privacy above Data sources on iPhone, Mac and Android. No new screen, polling or setup step.

- Strip aiOverview.privacy before the Apple settings cache write and on hydration. Invalidate the cached version for a fresh read. Preserve other offline settings. Android keeps settings in memory. Show activity only after a live settings refresh for this opening and pairing, using the existing request. Cached, pending, cancelled or failed reads never establish current activity. Show up to 50 direct attempts in this connector process with recognized labels, valid times and unknown fallbacks. Attempted does not imply delivery. Empty events with unknown coverage and null since mean no direct attempts recorded here. Other processes, agents, speech and subscriptions are outside this view. Since means oldest retained event.
- Exercise synthetic stale, failed and empty settings, cache round trips, pairing changes and owner-only access. Review captures before landing.

## Verification

- The first saved reporting pair wins under the settings lock. Synthetic tests covered refusals, simultaneous answers, retries, restored switches, opted-out startup, revoked periods and Windows Overview authentication.
- A fresh Mac shows sharing off. Check the native switch value before capturing a fresh view because AppKit’s bitmap cache can retain the original thumb position.
- The historical restore fixture in #6584 confirms a fresh restore can bring back content hidden after that snapshot. No replay or new deletion writer.

## Android Privacy reconnect

The synthetic Android walkthrough reached activity in light and wide layouts. Dark showed retry and large text scrolled past it. On a connection change, Privacy discards its freshness flag but the foreground reader still writes to the original flag. Refresh on reconnect while Privacy is visible. Keep expansion and scroll position, clear stale activity immediately, cancel obsolete reads and do not poll. Preserve all other Settings reads and the current pairing guard. Reuse the existing picture test with a wait for the disclosure to load before scrolling to its entries. Check light, dark, 200% and wide on the hosted emulator, including successful expansion after the fixture changes hosts. No wire, storage or permission changes. Reverting restores the manual retry path.

- Privacy alone supplies a retry callback to SettingsFrame instead of its optional refresh override. Other pages keep the default WhileInFront read. Use one Privacy foreground reader under the existing pairing key. Key only that reader on connectivity and retry count, keeping the page mounted. Both cold-error and disclosure retry increment the same counter. WhileInFront uses the latest read callback on each STARTED transition. Cancel obsolete reads on stop, dismissal, key change or retry. Invalidate freshness on stop and disconnect. Only a successful uncancelled read for this pairing while online may reveal activity. Skip automatic offline reads when settings are held, but allow a cold read for the normal error state. Reconnect in the background waits for STARTED.
- Drive the reader directly in a deterministic Compose JVM test with controlled replies and lifecycle. Cover offline clearing, a cancelled read, retry, background reconnect, next foreground and pairing replacement. In pictures scroll to Data sources before tapping Recent AI activity to clear the floating bar, then bring the first explanation into view before the second entry, including at 200%.

## Apple foreground return

On iPhone and Mac, backgrounding Privacy and restarting Life on the computer can leave old attempts visible on return even if the connection never reported an outage. Match Android. Hide the list immediately when the scene leaves active use, invalidate the completed read and cancel pending work. Reuse the same settings task on active return, retry, pairing change and reconnect. A successful current read alone may restore activity. Preserve the existing cold settings read while offline, the expanded row and scroll position. No new polling, cache, permissions or UI.

Check a synthetic lifecycle sequence with current, inactive, reactivated, cancelled, failed and changed-pairing reads. Verify shared Apple build and hosted static checks. Reverting affects only the Apple foreground refresh.

## Setup reporting recovery

Updated: 2026-12-30
Branch: t3/privacy-setup-recovery

- [ ] Start · Windows Start advanced once on success, never on a failed or pending opt-in. Move forward synchronously and issue the explicit choice once through the existing bounded setup command without touching another page's busy or error state. Disable only the switch during a write. Keep an independent unconfirmed warning on the computer step across navigation, with a deliberate retry. No automatic replay, rollback, late navigation, or reporting steps from before consent. Mac already advances immediately. Keep its explicit retry and suppress events after uncertain writes, including subsequent status reads. Explain that a failed off pauses locally but may still be on after restart. Never claim a lost reply proves failure or success. Preserve separate ongoing choices and setup completion.
- [ ] Transition · Both desktops use settings set --setup. Replace the stale pre-lock check with the actual absent/off to on transition under setSettings. Emit setup_started only after persistence and only for that same still-active consent. Keep helper output unchanged. On Windows pause the shared setup reporter on an off request before running the helper, including command, supervisor, step and finish sends. Resume only on a confirmed explicit enable. Keep cleanup at finish. Guard page sends on pending/refused choices even if the request never reaches the host. A disconnected page cannot guarantee host state. Do not silently restore a failed off.
- [ ] Evidence · Synthetic command race, failure, unanswered and committed-but-lost writes, repeated Start, retry, failed off and fresh process read, no pre-consent sends, completion and normal success. Check existing Mac and Windows controls and tests. Triage Android lost-response settings reconciliation and Apple off/on between reads separately against host period rejection. No bypass for missing timestamps. No new settings, wire contract, deployment, live data or migration. Review material changes first, run hosted static and verify affected intent after merge.
