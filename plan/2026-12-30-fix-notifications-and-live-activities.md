# Fix Notifications & Encrypted Live Activities [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/fix-life-notifications
Thread: df74f089-97db-4b52-949f-1156630e7965
PRs: #6553 (merged), #6724 (open)

Work-Outcome: Encrypted Live Activities work locally and remotely (start, update, end) on real iPhone
Work-Outcome: Incoming chat notifications show sender/group picture in front on real iPhone
Work-Outcome: NotificationService retries stay strictly within iOS's ~28 s extension budget

## Objective & Root Causes

1. **Encrypted Live Activities broken on real iOS hardware (two interacting causes):**
   - **iOS Keychain access group missing team prefix (`Strict` — signing/keychain/crypto):** `apps/ios/project.yml`, `apps/ios/Life/Info.plist`, and `apps/ios/Widgets/Info.plist` set `LifeActivityKeyGroup` to `$(AppIdentifierPrefix)$(PHONE_BUNDLE_ID).live-activity`. Xcode only expands `$(AppIdentifierPrefix)` in `.entitlements`, not `Info.plist`, so signed IPAs ship an unprefixed group while entitlements require `<TEAM_ID>.<PHONE_BUNDLE_ID>.live-activity` and `-enrollment`. Both `ActivityKeys.swift` and `ActivityEnrollment.swift` fail on real devices with `errSecMissingEntitlement` -> `ActivityFailure.unavailable`.
   - **Host/relay version skew:** When the Push Relay requires encrypted `SealedActivityPush` v2 while a host runs an older `Life.app` build prior to `#6655`, remote push-to-start returns `400 {"reason":"BadRequest"}` and token registration fails until the host upgrades to `1.8.0+`.
2. **Communication Notifications (sender/group photo in front) not yet in builds:**
   - Implemented in PR #6553 (`t3/notification-picture`). Merged to `main` (`fefca2caaf`) so the next signed phone build ships it alongside `L01` and `L05`.
3. **`NotificationService` retry deadline mismatch:**
   - `NotificationService.swift` previously allowed two 20 s read attempts plus 350 ms backoff inside iOS's ~28 s extension window, and `MCPClient.call` could additionally double its per-request timeout on an internal `ConnectionLost` or `Unauthorized` refresh retry. A stalled first attempt (e.g., cold Mac Link dial drop) exhausted the extension window and triggered `serviceExtensionTimeWillExpire`.
4. **Per-channel archive vs person-row inbox visibility (separate policy follow-up):**
   - In `messagingRows: "person"` mode, `chat-list.ts` (`isFoldedArchivedOf`) shows a person live in the inbox if any channel is unarchived, whereas `message-notify-decision.ts` suppresses notifications for an individually archived `chatRef`. Per-chat suppression is preserved until a separate UX/policy decision is made.

## Milestones (Ordered Rollout)

- [ ] Upgrade host `Life.app` to `1.8.0+` and verify encrypted host readiness · L02
- [x] Fix iOS Keychain prefix for Encrypted Live Activities (PR #6724) · L01
- [x] Fix `NotificationService` & `MCPClient` elapsed-time retry deadline (PR #6724) · L05
- [x] Merge PR #6553 (Communication Notifications) · L03
- [ ] Merge PR #6724, ship signed phone OTA build, and verify end-to-end on real iPhone · L06
- [x] Clear stale archive mark on the affected chat (operational; policy unchanged) · L04

## Approach & Verification

- **L01 (`Strict`):** Replace `$(AppIdentifierPrefix)` in `Info.plist` / `project.yml` with `$(DEVELOPMENT_TEAM).$(PHONE_BUNDLE_ID).live-activity`, normalize unsigned empty-team builds while rejecting unexpanded `$(...)` in `ActivityKeys` and `ActivityEnrollment`, and enforce both rules + Keychain entitlement isolation in `scripts/gates/platform-versions.test.ts`.
- **L05:** Share one elapsed-time deadline inside `MCPClient.call` across internal drop/refresh retries, and enforce a hard `NotificationReadRetry` ceiling (`11 s` first attempt, `22 s` total budget) in `NotificationService` so retries + PR #6553's `4 s` picture fetch fit within iOS's ~28 s window.
- **L02 & L06:** Upgrade host to `1.8.0+` (encryption mandatory), install the signed phone build, verify exact installed revisions + IPA `Info.plist`/entitlements match, exercise `ActivityConfirmationRow` if direct-HTTPS paired (or Mac Link auto-registration), and verify push-to-start token registration, local start, remote appearance + activity-specific token + encrypted `update`/`end` on the same activity, plus real person & group Communication Notifications.
