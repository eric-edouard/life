# Privacy choices and retention [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/privacy-erasure-ux

Keep every model, capture, reporting and recovery option available. Explain actual recipients before choices and distinguish a hidden record from erased bytes. No live data, deployments, paid calls or destructive operations.

## Milestones

- [x] Claims · Correct README, SECURITY and public privacy docs against actual send paths, AI inputs, speech, plaintext Live Activities, reporting defaults and restore limits. Compare source and copy, check links. No runtime change.
- [ ] Reporting · Remove watcher auto-consent and setup Start auto-consent. Missing analytics, diagnostics and setup are off on fresh start and restore. Preserve existing false and UUID/time pairs exactly. Earlier automatic and deliberate on values are indistinguishable. Say so and keep separate controls. Mint only on confirmed enable through existing settings writer. Keep setup events after Start only. Check absent, false, valid, malformed, mixed, repeated enable, revoke, re-enable, stale queued uploads, failure and restore with synthetic settings and intercepted sends. Verify no pre-opt-in event, no startup work added and no old choices overwritten. No schema migration. Older binaries can re-enable missing defaults, so retain the opt-in fix on rollback.
- [ ] Community onboarding · Add one native screen before finishing the phone walkthrough. Show how optional reporting helps improve the open project for everyone, with a concrete example, a small accessible illustration, accurate fields and exclusions, and two independent switches. Reflect actual stored choices. Skip without writing or asking again, including offline. Verify saved, mixed, missing, failed, retry, resume and revoked states, narrow screens and large text. Design selection pending.
- [ ] Disclosure · Use existing setup and Privacy layouts on Mac, Windows, iPhone and Android. Check model, speech and reporting text against actual local and remote routes, keep all choices, inspect changed screens with synthetic fixtures and the shared Mac lock.
- [ ] Activity · After the paired aiOverview.privacy contract lands, show up to 50 direct AI events in Privacy, newest first. Show volatile window, recipient, categories and attempted, blocked or unknown. Never infer delivery. Test missing, unknown, empty, offline and full states. No new polling, persistence, or strict switch. Seek design selection before new UI.
- [ ] Retention · Warn at Forget preview and restore that older copies can return. Verify synthetic older restore with storage owner. Trace derived copies, thread cleanup, offline refresh, source stores, history, staging, snapshots and external copies. Preserve preview, digest, one writer and receipts. Permanent erasure, replay and any new destructive UI remain blocked pending storage agreement, inventory, recovery proof, permission and separate plan review.

Land independently useful batches after focused synthetic tests, hosted static checks and independent review. Rebase before landing. Revert copy independently. No rollback can recall data already sent. Verify desktop hosts and shared clients separately and record gaps. Independent plan review cleared the claims, activity contract and retention warnings. Claims now describe the current behavior, including the readable push exception. Update reporting defaults with the behavior. Before implementing reporting, review the Start boundary, event timing and onboarding changes.
