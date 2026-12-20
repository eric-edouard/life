# Main session health context [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/main-session-host-update

The main session should know when Life needs attention and where to take action, including when asked to update the computer. Give the model fresh evidence and let it choose when to mention it. No change to global instructions, worker context, main-session wakes, turn authority or updater gates. No new polling, account refresh, network, disk or database reads to assemble health on a healthy ask.

## Milestones

- [x] Observe · Reuse the background T3 choices refresh for enabled installed accounts explicitly unauthenticated. Share the updater's local freshness validation, honor checks off and Later, expose only a newer actionable version and the verified desktop or phone destination. Reuse chat-sync's existing reach pass for enabled messaging networks signed out or down, distinguishing reads that still work. Stamp successful observations in the existing cursors table so stale or disabled rows never count. No migration or live data changes. Refresh compact expiring process-local facts outside asks. An absent, failed or stale source stays silent without blocking others.
- [x] Surface · Attach only active issues as bounded data with a conditional brief to the existing main-session ask message including voice and steers. No provider text, account identifiers, release notes, messages, credentials, command, offer ID or decision. Keep this out of owner words. Let the model decide relevance and avoid repeated reminders. Point to existing Settings or Inbox for phone confirmation when eligible, otherwise to the computer. No agent install, claim of success or bypass. The paired app owns approval and recovery. No new phone UI or out-of-turn wake.
- [x] Verify · Exercise empty, mixed, stale, deferred, malformed, recovered and disabled observations, partial network reach, both updater platforms and confirmation boundaries. Prove ordinary and steered messages only gain the conditional context on evidence and provider/bridge reads stay off the ask path. Update the agent and privacy docs. Run an independent strict review before landing.

The main session cannot answer if its own provider cannot start. Existing refusal guidance still applies. Phone offers still require the separately rehearsed recovery proofs. No release cut in this change.

## Proof

169 tests passed, with four optional checks skipped. Running the optional checks passed both prompt checks and flagged two existing repository-wide file and line length limits. The evaluation runner shrank from 906 to 858 lines. TypeScript and changed-file lint passed. Six live model cases passed with fabricated data across health, steers and setup. No installed host or physical phone was used.

## Windows linked-device correction

Windows uses the read-only WhatsApp helper instead of chat-sync. Its supervisor already observes the link and its failures. A text import can also enable the source, so source settings alone are insufficient evidence of a lost link.

- [x] Windows link · Publish only a fixed failure state and observation time from the supervisor's existing five-second tick while an active linked sync is retrying, or the helper explicitly reported a lost link during sync. Forget failures on success, user pause, cancel, relink, intentional unlink or disable. Do not equate failed setup, unknown errors, import-only use or no peer yet with being signed out. No QR, account ID, private reason, new timer, action or network call. Keep the ephemeral file in Life state, separate from the update and WhatsApp stores. A failed publication must not affect supervision. Reuse the background health refresh, enabled-source check and one-minute expiry on Windows, without a chat-sync database. Keep asks memory-only. Give the model the existing Windows setup destination, no new authority.
- [x] Windows proof · Exercise the real supervisor state machine, a synthetic publication and the main-session reader with no Mac reach store. Check stale, invalid, future, disabled, disconnected, deliberate pause and recovery paths, no QR content, and no effect on Mac or healthy asks. Document the two sources and verify the scoped tests and model cases. No installed Windows or personal accounts needed for this proof.

Windows proof used a fake helper peer and a temporary directory with no chat database. The test followed setup, lost connections, recovery, explicit logout, deliberate unlink and disabled sources. It checked the exact publication and rejected malformed data. 214 tests passed with four optional checks skipped. TypeScript, changed-file lint and two health model cases passed. No native Windows run or real account was used.

## Windows link restart and timeout follow-up

An unexpected logout during sync previously saved the same choice as an intentional unlink, so restarting the supervisor cleared the signed-out signal. A confirmed sync timeout stopped the helper quietly, and an archive exit before readiness left sync starting without reporting down.

- [x] Persisted link loss · Record an unexpected lost sync link separately from intentional off in the existing link choice file so an enabled restart keeps reporting signed out. Keep failed initial links, imports, deliberate pauses, unlinks, cancels and disabled sources quiet both live and after restart, clearing any saved lost choice on disable or intentional off.
- [x] Timeout and early archive failure · Treat a confirmed sync timeout or an archive exit before readiness when sync was requested as down, never signed out. Ignore stale peers, keep existing helper retries intact, and stop claiming automatic retry once a timed-out sync stops.
- [x] Follow-up proof · Exercise restarts, stale peers, early archive failures, sync and link timeouts, helper retries, stopped recovery wording and every clear path using synthetic peers and temporary state directories. No archive, migration, global brief or personal data changes.

Follow-up proof ran the Windows link, link health, main-session health, import and privacy gate tests (40 passed, 2 skipped), TypeScript, formatting and changed-file lint. No native Windows host or real account was used.

The integrated checks passed 218 tests with 4 skips. Three live model cases on fabricated data passed, including Windows tray relinking after a restart. No credentials were requested.
