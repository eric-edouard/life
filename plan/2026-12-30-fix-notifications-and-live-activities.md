# Fix Notifications & Encrypted Live Activities [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/fix-life-notifications
Thread: df74f089-97db-4b52-949f-1156630e7965
PRs: #6553 (open), new PR for L01 (+ L05 if code fix confirmed)

Work-Outcome: Encrypted Live Activities work locally and remotely (start, update, end) on real iPhone
Work-Outcome: Incoming chat notifications show sender/group picture in front on real iPhone
Work-Outcome: NotificationService retries fit within iOS's ~28 s extension budget without premature timeout fallbacks

## Objective & Verified Root Causes

1. **Encrypted Live Activities broken on real iPhone (two interacting causes):**
   - **iOS Keychain access group missing team prefix (`Strict` — signing/keychain/crypto):** `apps/ios/project.yml`, `apps/ios/Life/Info.plist`, and `apps/ios/Widgets/Info.plist` set `LifeActivityKeyGroup` to `$(AppIdentifierPrefix)$(PHONE_BUNDLE_ID).live-activity`. Xcode only expands `$(AppIdentifierPrefix)` in `.entitlements`, not `Info.plist`. In the live signed IPA (`Life-20261230.0511.ipa`), both `Info.plist` files have `com.ericedouard.life.live-activity`, while signed entitlements have `FA22AU429R.com.ericedouard.life.live-activity` and `FA22AU429R.com.ericedouard.life.live-activity-enrollment`. Both `ActivityKeys.swift` and `ActivityEnrollment.swift` fail on real hardware with `errSecMissingEntitlement` -> `ActivityFailure.unavailable` (`life_activity {outcome: "refused", error: "unavailable"}` and `life_activity.token_failed`).
   - **Host/relay version skew:** The Push Relay updated at 03:19 (`9b93b4593`) to require encrypted `SealedActivityPush` v2, while the Mac mini host still runs `Life.app 1.7.9` (`49dcafc88e`, before `#6655` `d7590549ee`). Every remote push-to-start fails with `400 {"reason":"BadRequest"}` and token registration fails. `Life.app 1.8.0` (`8b487a51e0`) includes `#6655` and is already offered.
2. **Communication Notifications (sender/group photo in front) missing from latest update:**
   - Implemented in open **PR #6553** (`t3/notification-picture`, head `fe699fdf89c7`). Static checks are green, focused review is clear, and it merges cleanly with `origin/main`. Its own plan (`plan/2026-12-29-notification-faces.md`) holds F2 on verifying one real person message and one real group message on a real iPhone.
3. **`NotificationService` retry deadline mismatch (`unreachable` / 29 s `timedOut` fallbacks):**
   - 3 of 5 `requestForOwner.new` pushes this morning failed `read_pending_owner_requests` with `unreachable` (~18–21 s after push, with `09:03` hitting 29 s `notification.fallback timedOut`), plus 3 `read_chat_notification` `unreachable` failures in 24 h.
   - `NotificationService.swift:150-167` sets `readBudgetSeconds = 20` and retries once after 350 ms inside iOS's ~28 s extension window (PR #6553 retains this). A slow first failure (~20 s) leaves ~7.6 s for the retry and triggers `serviceExtensionTimeWillExpire`.
4. **Silenced active iMessage chat (policy decision — kept separate from urgent code fixes):**
   - One active iMessage chat has `archived: true` in `state/chat-marks.json`, while the owner uses `messagingRows: "person"`. Because the person's other channels are unarchived, `chat-list.ts` (`isFoldedArchivedOf`) shows the person live in the inbox, while `message-notify-decision.ts:116` suppresses notifications on that `chatRef` (24 messages today).
   - **Decision:** Preserve existing per-chat suppression until the owner confirms the desired policy (changing `message-notify` to fold person rows risks silently notifying archived/filtered sub-chats and conflicts with `message-notify.ts:490` partial chat loading).

## Milestones (Ordered Rollout)

- [ ] Upgrade Mac mini host `Life.app` `1.7.9` -> `1.8.0+` and verify encrypted host readiness · L02
- [ ] Fix iOS Keychain prefix for Encrypted Live Activities (Strict PR) · L01
- [ ] Trace & fix `NotificationService` retry deadline mismatch across chat and owner-request paths · L05
- [ ] Merge PR #6553 (Communication Notifications) on owner go-ahead & ship combined signed phone build · L03
- [ ] Verify Live Activities (registration, local, remote start/update/end) & Communication Notifications on real iPhone · L06
- [ ] Confirm owner intent on the archived iMessage chat (clear mark vs policy change) · L04

## Detailed Approach & Checks

### L02 · Upgrade Mac mini host first (`1.7.9` -> `1.8.0+`)
- **Action:** With owner approval, upgrade live `Life.app` on the Mac mini to `1.8.0+` (keeping encryption mandatory throughout; no plaintext fallback).
- **Check:** Verify installed `Life.app` version >= `1.8.0` and running voice-server bundle contains encrypted Live Activity support (`#6655`), and note that any later server-side fix (e.g. from L04/L05) will also require a host update before live verification.

### L01 · Fix iOS Keychain prefix (`Strict`)
- **Affected callers:**
  - `apps/ios/project.yml` (Life & LifeWidgets `info.properties`)
  - `apps/ios/Life/Info.plist`, `apps/ios/Widgets/Info.plist`
  - `apps/ios/Kit/Sources/Glance/ActivityKeys.swift` (`transact`)
  - `apps/ios/Kit/Sources/LifeTransport/ActivityEnrollment.swift` (`device`)
- **Proposed change (smallest complete fix):**
  - Replace `$(AppIdentifierPrefix)` in `Info.plist` / `project.yml` with `$(DEVELOPMENT_TEAM).$(PHONE_BUNDLE_ID).live-activity` (using `DEVELOPMENT_TEAM`, matching `FA22AU429R` in signed entitlements; no runtime Keychain prefix discovery needed).
  - Add one small shared resolver in `Glance` (used by both `ActivityKeys` and `ActivityEnrollment`) that strips a leading `.` only if `DEVELOPMENT_TEAM` was empty on unsigned simulator builds, so `.live-activity` and `.live-activity-enrollment` never drift.
  - **Do not assume automatic enrollment recovery:** `MCPClient.swift:549-592` distinguishes Mac Link pairings (auto-register on launch/reconnect once Keychain works) from direct HTTPS pairings (which require the existing `ActivityConfirmationRow` QR proof). Identify each paired iPhone's transport, exercise the existing confirmation flow if direct HTTPS, and preserve any existing keys or pending confirmations.
- **Checks:**
  1. Static/unit test failing if any `Info.plist` or `project.yml` `info.properties` contains `$(AppIdentifierPrefix)`.
  2. Unit tests covering resolved access group for signed (`TEAM.bundle.live-activity` / `-enrollment`) and unsigned/empty-team builds.
  3. Post-build signed-IPA check:
     - `Life.app/Info.plist` and `LifeWidgets.appex/Info.plist` `LifeActivityKeyGroup` match `codesign -d --entitlements -` `keychain-access-groups` (`FA22AU429R.com.ericedouard.life.live-activity`).
     - Entitlement isolation preserved: `LifeWidgets.appex` does **not** have `.live-activity-enrollment`, and `LifeNotificationService.appex` has **neither** `.live-activity` nor `.live-activity-enrollment`.

### L05 · Trace & fix `NotificationService` retry deadline mismatch
- **Trace first (client + host):** Inspect attempt timings in `archive.sqlite` (`maclink.*`, `life.call.failed`, `notification.*`) alongside host logs (`life-gateway.log`, `voice-server.log`) around `08:00`, `09:02`, `09:39` to distinguish cold MacLink dial / network stall vs host latency.
- **Fix (if slow-first-failure / exhausted-retry-budget is confirmed):**
  - Replace the fixed 20 s per-attempt budget (`NotificationService.swift:150-167`) with a deadline-aware budget so attempt 1 + 350 ms backoff + attempt 2 fit cleanly inside iOS's ~28 s extension window (and leave headroom for the 4 s picture fetch in PR #6553).
- **Checks:**
  1. Unit tests reproducing a slow first transient failure followed by a fast recoverable retry on **both** `chat.message` and `requestForOwner.new` paths.
  2. Verify exactly-once delivery/fallback when the deadline expires, preserved notification content, and zero sensitive data in relay payloads.

### L03 & L06 · PR #6553 + Combined Phone Build + Real-Device Verification
- **Action:** On owner approval to waive the pre-merge sideload hold on PR #6553 (`fe699fdf89c7`, already reviewed & green) — or after pre-merge verification if preferred — merge PR #6553 + `L01` (+ `L05` if ready), then build and install the signed phone OTA on the real iPhone.
- **End-to-end real-device verification (same host `1.8.0+` + same signed phone build):**
  1. Confirm exact installed host and iPhone revisions.
  2. Complete `ActivityConfirmationRow` QR confirmation if the phone is direct-HTTPS paired (or verify Mac Link auto-registration).
  3. Verify all 4 Live Activity states on real hardware: (a) push-to-start token registration (`life_activity.token_sent`), (b) local start succeeds (no `refused/unavailable`), (c) remote push-to-start actually appears on the phone (not APNs 200 alone) and registers its activity-specific token, and (d) encrypted `update` and `end` render cleanly on that same activity on the Lock Screen / Dynamic Island.
  4. Verify one real person chat notification and one real group chat notification show the picture in front (PR #6553).

### L04 · Archived iMessage chat (Owner Decision)
- Keep `message-notify` per-chat archive suppression unchanged for now.
- Ask owner:
  1. Should we remove the stale `archived: true` mark on the affected archived iMessage chat? *(Note: removing the mark restores default behavior without permanently overriding future filters, whereas setting `archived: false` permanently overrides filters.)*
  2. Separately, what should the intended UX/policy be when one channel of a person is archived in `messagingRows: "person"` mode (e.g., show an archived indicator on that channel, auto-unarchive on owner reply, or leave per-channel archive independent)?

## Approvals Needed from Owner Before Executing
1. Upgrade Mac mini `Life.app` to `1.8.0+` (`L02`).
2. Merge PR #6553 now and verify live on your iPhone in the combined phone OTA build (`L03`), vs sideloading first.
3. Clear the stale `archived: true` mark on the affected archived iMessage chat (`L04`), and whether you want a separate follow-up for person-row archive UX.
