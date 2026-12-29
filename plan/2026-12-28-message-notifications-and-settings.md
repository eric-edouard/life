# Incoming Message Notifications & Complete Settings Control [IMPLEMENTING]

Created: 2026-12-28
Updated: 2026-12-28 (rev 3 — Plan: passes R2 + Opus 5.6 UI/UX spec saved)
Branch: t3/messaging-notification-controls
Work-Outcome: Ask Life, workers, and CLI can read and amend all messaging notification settings and chat marks (including batch spam muting and recurring daily checks); Life delivers reliable, deterministic, rich incoming-message notifications with Quick Reply, Mark as read, and Mute across iPhone, Mac app, and Android.

## Goal

The owner is turning off notifications in all native messaging apps to stress-test Life as his primary messaging platform (28 Dec 2026, superseding D20 / `docs/product.md` "Messages themselves never notify").

Two coupled outcomes:
1. **Complete settings & chat-marks control (unhobble)**:
   - Every messaging/notification setting and Life-only chat mark (`notify`, `mutedUntil`, `archived`, `filters`) is readable and writable via CLI (`bun life settings`, `bun life chat-marks`), Ask Life (`main`), and owner-authorized workers (`worker`).
   - Preserves explicit 28 Dec 2026 privacy/trust invariants (`voice.keptVoices`/`voice.keptAudio` phone-tap only, `nightlyReportAccount` tap-only, `hiddenInLife` app-tap/CLI only, and `settings-gate.ts` `leaves`/`confirm`/`typed` rules).
   - Enables the exact deterministic + agent workflow: zero AI in the incoming-message hot path; Ask Life (or a daily recurring worker using existing `set_assignment_wake_conditions` wall-time schedules) inspects recent 30-day chats via `read_chat_list`, identifies spam contacts, and disables their notifications via `change_local_chat_state`.
2. **Primary-platform incoming message notifications (iPhone, Mac app, Android)**:
   - Deterministic, sub-second, zero-AI notification engine in `chat-sync` covering 1:1 chats, group chats, media/voice notes, replies, reactions to owner's messages, and missed calls.
   - Strict **ids-only** push invariant preserved (`life-push.fly.dev`, APNs, FCM never see message text, sender names, handles, or counts).
   - Rich notifications on all three apps: sender/group name, avatar, network badge, conversation context strip, inline Quick Reply (via owner's existing typed-card send path, device unlocked), Mark as read (`act_in_chat` `read`), Mute 1h (`change_local_chat_state`), tap straight into that chat, on-device foreground suppression when that chat is already open, and cross-device auto-dismissal when read elsewhere.

## Affected Callers & Contracts

- **Settings & Chat Marks**:
  - `apps/server/src/core/settings-schema.ts`, `apps/server/src/wire/settings/setting-rows.json`, `apps/server/src/host/settings/settings-gate.ts` (validate `messaging.messageNotifications` source names in `checkedOf`), `apps/server/src/host/setup/settings-view.ts`, `apps/server/src/host/http/tools/setting-tools.ts`
  - `apps/server/src/host/http/tools/messaging-tools.ts`, `apps/server/src/host/messaging/chat-marks.ts` (`ChatMarksBy` adds `"agent"`), `apps/server/src/agent-service/registered-agent-tools/agent-tool-caller.ts` (`byOf` emits `from: "agent"` when `word === "agent"`), `apps/server/src/agent-service/registered-agent-tools/agent-tool-mcp.ts` (`NARROW_ROLE_EXCLUDED_READS` adds `"read_chat_list"`), `apps/server/src/host/commands/chat-marks-command.ts` (adds `show` while preserving `<change> --said <words>`), `apps/server/src/agent-service/registered-agent-tools/shared-write-digests.json`
  - Gates: `scripts/gates/settings-complete.test.ts`, `apps/server/src/agent-service/registered-agent-tools/agent-tool-server-roles.test.ts`, `apps/server/src/agent-service/registered-agent-tools/shared-writes.test.ts`
- **Push Relay & Voice Server**:
  - `apps/push-relay/push.ts`, `apps/push-relay/apns-request.ts` (`chat.messages.removed` includes `kind: "chat.messages.removed"`), `apps/push-relay/fcm-request.ts` (`isNews` excludes `chat.messages.removed` so dismissals use `NORMAL` priority), `apps/push-relay/relay.ts`, `apps/push-relay/WIRE.md`, `apps/push-relay/*.test.ts`
  - `apps/voice-server/src/push/apns.ts`, `apps/server/src/phone-push/voice-server-push.ts` (add `chat.message` and `chat.messages.removed` to relay-behind allowlist)
- **Server Message Notify Engine & Rich Read**:
  - New `apps/server/src/host/messaging/message-notify.ts` (+ `.test.ts`)
  - `apps/server/src/host/messaging/chat-sync.ts` & `chat-changes.ts` (triggers notify pass on `changedPass` AND `inPlace`-changed chats; watches `CHAT_READ_THROUGH` & `CHAT_MARKS` plus receipt advances for dismissal; emits `notify?: PushLevel` on `chat.changed` facts for Mac Catalyst; bounded 5-min startup catch-up; non-blocking side work)
  - `apps/server/src/host/http/tools/messaging-tools.ts` (`read_chat_notification` read-only owner-app connector tool accepting `{ pushId }` or `{ chat }`)
  - `SECURITY.md`, `.claude/rules/acts-and-sends.md`, `docs/product.md`, `docs/glossary.md`
- **iPhone & Mac App (`apps/ios/`)**:
  - `apps/ios/project.yml`, `apps/ios/LifeWire/` (`ChatMessageNotification`), `apps/ios/NotificationService/NotificationService.swift`, `apps/ios/NotificationContent/NotificationViewController.swift` + `NotificationChatMessageView.swift`
  - `apps/ios/Life/Pendant/IncidentNotifier.swift`, `apps/ios/Life/Root/LifeApp.swift`, `apps/ios/Life/Connector/LifeStore*.swift`, `apps/ios/Life/Messaging/` (Mac Catalyst local notifications driven by server-filtered `chat.changed` `notify` field), `apps/ios/Life/Settings/Areas/` (MessagingNetworksPage, InterruptionsPage, ChatInfoContent, ChatNotifyWords)
- **Android (`apps/android/`)**:
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/push/Push.kt`, `PushWake.kt` (handles `CHAT_MESSAGE` & `CHAT_MESSAGES_REMOVED` before `!push.kind.isInThread` with generic 8s timeout stand-in), new `SystemChatNotices.kt` + `ChatNoticeActionReceiver.kt` (`MessagingStyle` + `RemoteInput` Direct Reply + Mark as read + Mute 1h)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/settings/` & `messaging/ChatInfo.kt`

## Key Design Decisions

1. **Settings shape (`SETTING_DEFINITIONS`)**:
   - `messaging.messageNotifications`: `z.partialRecord(SourceName, z.boolean()).default({})` (exact same pattern as `messaging.readReceipts` and `messaging.typing`, with source-name validation in `settings-gate.ts` `checkedOf`). Default empty (`false` per network) so existing installs never suffer surprise double-buzzes; owner (or Ask Life / CLI / worker) enables one network or all networks at once. No `leaves`, `confirm`, or `typed` rule because pushes remain strictly ids-only. `setting-rows.json` documents explicitly that `change_setting` replaces the full map (read current values first before toggling one network).
   - `messaging.groupNotifications`: `z.enum(["all", "quiet", "off"]).default("all")`. Deterministic default for group chats without an explicit per-chat `notify` override (`ponytail` ultra: no fake `@name` text heuristic since `ChatMessage` has no incoming `mentions` field yet; `shortcut:` deferred until source readers populate `mentionsMe`). Explicit per-group `chats[ref].notify` (`on` / `quiet` / `off`) always overrides the group default.
   - `read_settings` (for `notifications`, `messaging`, or unfiltered reads) surfaces a compact `chatNotifications` summary (per-network `notify`, override/mute counts, and active chat filters), and `bun life chat-marks show` reads the full `chat-marks.json` state from CLI while preserving `bun life chat-marks '<change>' --said '<words>'` backward compatibility and `OWNER_WRITES` enforcement.
2. **Agent unhobble (`read_chat_list` + `change_local_chat_state`)**:
   - Add `"reads"` to `read_chat_list`'s `surfaces` with three mandatory safeguards:
     1. Refuse `includeHidden: true` to agents via `refuseHiddenToAgent(caller, a.includeHidden)`.
     2. When `caller.isBudgeted`, pass `last.preview`, `draft?.preview`, `reaction?.preview`, and `filter.why` through `redact()`, cap `limit` (default `25`, max `30`), and strip UI-only fields (`open`, `picture`, `takes`, `signals`) so every page fits cleanly inside `READ_BUDGET` (`30_000`) with zero unredacted OTPs/passwords/IBANs.
     3. Exclude `"read_chat_list"` from narrow roles via `NARROW_ROLE_EXCLUDED_READS` in `agent-tool-mcp.ts`.
   - Add `"worker"` to `change_local_chat_state`'s `allowedAgentRoles`:
     1. Add `"agent"` to `ChatMarksBy` in `chat-marks.ts`, and update `agent-tool-caller.ts` `byOf(said)` to return `{ from: "agent", said: hisWords(said) }` when `word === "agent"` so `owner-changes.jsonl` attributes worker writes accurately (never `"typed"`).
     2. Enforce a strict worker field allowlist in `CHANGE_LOCAL_CHAT_STATE.run` when `caller.can.word === "agent"`: allow ONLY `notify`, `mutedUntil`, `archived`, and `filter`; refuse `pinned`, `markedUnread`, `hide`, `unhide`, `readInLifeThrough`, `hiddenInLife`, and `matter` with a clear `notDone(...)`. `main` keeps its existing `change_local_chat_state` capabilities (everything except `hiddenInLife` and `matter`).
3. **Ids-only push contract & collapse-by-chat**:
   - New push kinds: `chat.message` (`{ kind: "chat.message", pushId: <16-hex HMAC of canonical chatRef>, level?: PushLevel }`) and `chat.messages.removed` (`{ kind: "chat.messages.removed", removed: pushId[] }`).
   - `apns-request.ts`: `chat.messages.removed` uses `backgroundOf(topic, { kind: "chat.messages.removed", removed: push.removed })` so iOS distinguishes chat dismissals from card dismissals.
   - `fcm-request.ts`: `isNews(push)` excludes `chat.messages.removed` so Android dismissals go at `NORMAL` priority.
   - `voice-server-push.ts`: add `chat.message` and `chat.messages.removed` to the relay-behind allowlist so an un-updated relay never raises false "notifications don't reach your phone" repair banners during rollout.
   - `apns-collapse-id = pushId` collapses bursts per chat into one live, updated conversation card while re-alerting on new active messages.
   - Server burst coalescing: first message in an idle chat pushes immediately (0ms); follow-ups in the same chat within 3s coalesce into one trailing push.
   - Raise `life-push` hourly rate limits (`300 -> 1000`/hr per token, `3000 -> 6000`/hr per IP) in `apps/push-relay/relay.ts` + `WIRE.md`.
4. **Deterministic message notification engine (`message-notify.ts`)**:
   - Pure `messageNotifyDecisionOf` (network's draft level `sources[source].notify` never silences incoming messages per UI/UX spec §0):
     - Precedence for incoming messages: mute (`mutedUntil` in Life or network unless explicit chat `notify: "on"`) → network switch (`messaging.messageNotifications[source]`) → chat pick (`chats[ref].notify`) → person pick (`people[person].notify`, 1:1) → group setting (`messaging.groupNotifications`, groups) → else `"on"`. Drafts keep `chatNotifyOf` unchanged.
     - Never notify: `fromMe`, `deleted`, `kind === "system"` (missed `call` DOES notify), already read (`readThrough.mine` or `readInLifeThrough`), `messaging.messageNotifications[source] !== true`, `hiddenInLife` (chat, person, or group sender), archived (Life or network, unless explicitly unarchived `archived: false` in Life), caught by an active chat filter (`cf_ads` etc., unless unarchived in Life or explicit chat `notify: "on"`), muted in Life (`mutedUntil`) or muted on network (`readThrough.network.mutedUntil`, unless explicit chat `notify: "on"`), or effective message notify level === `"off"`.
     - Group default (`messaging.groupNotifications`: `all` | `quiet` | `off`) applies to groups with no explicit `chats[ref].notify`.
     - Push loudness: `quiet` instruction → `passive`; `interrupt` instruction → `time-sensitive`; `chatNotify === "quiet"` or group `"quiet"` → `passive`; else `active`.
     - Reactions: new incoming `reactionsToHim` on owner's messages notify when the chat notifies (caught from both `changedPass` AND `inPlace`-changed chats in `inPlacePass`, so iMessage/WhatsApp reactions work identically to Matrix!).
   - Crash-safe state (`WATCH/seen-chat-messages.json`):
     - First run seeds cursors without historical flood.
     - Persists last notified cursor per chat **only after** a push is accepted (never before a 3s coalescing timer fires).
     - Runs one bounded startup catch-up pass (chats active in the last 5 minutes with unread incoming messages newer than `seen-chat-messages.json`) so a `chat-sync` restart during a 3s coalesce window never silently drops a message and never floods history.
   - Cross-device dismissal (`chat.messages.removed`):
     - Triggered from `chat-sync.ts` watching `CHAT_READ_THROUGH` and `CHAT_MARKS` (for reads in Life, notification "Mark as read", new mutes/archives), plus receipt advances in `inPlacePass` and Matrix `m.receipt`.
   - Foreground suppression: strictly on-device (`willPresent` on iOS/Mac, foreground router on Android) — never server-side via 60s `chat-leases.json`.
5. **Rich notifications & send invariant**:
   - `read_chat_notification` (`ownerAppOnly: "phoneOrMac"`, read-only connector tool) accepts `{ pushId }` or `{ chat }`, resolves `pushId` → chat ref in memory, and returns compact conversation context (up to 6 recent/unread messages, sender/group names, face ids, media labels, reply snippets, translations, `canSend`, `isAlreadyRead`, `unreadCount`).
   - Quick Reply from iPhone, Apple Watch, Mac app, and Android sends strictly through the owner's existing **typed card** send path (`isOwnersApp`), never auto-retried, showing `"Sent"` or the exact server failure reason.
   - On iOS/Watch: `.authenticationRequired` is mandatory on Quick Reply (and Mark as read / Mute), and `NotificationService` stamps receipt-time `(life, client)` and verifies pairing before any action (matching `OwnerRequestNotification`).
   - iPhone uses `NotificationFace` + rich SwiftUI `NotificationContent` expanded view (zero new Apple entitlements required for TestFlight/OTA; `INSendMessageIntent` deferred as optional follow-up if Apple Developer Portal entitlement is added later).
   - Mac app (Mac Catalyst, no APNs): `chat-sync` attaches `notify?: PushLevel` to `chat.changed` facts when `messageNotifyDecisionOf` approves an incoming message/reaction; Mac Catalyst calls `read_chat_notification({ chat })` only on facts carrying `notify` (zero filter duplication in Swift!) and posts native macOS `UNUserNotificationCenter` rich notifications when that chat is not frontmost in the active window.
   - Android: `PushWake.kt` handles `CHAT_MESSAGE` and `CHAT_MESSAGES_REMOVED` before `!push.kind.isInThread`, with a generic stand-in ("New message — Open Life to read it") if `read_chat_notification` times out at 8s; renders native `NotificationCompat.MessagingStyle` with `Person` avatars, `RemoteInput` Direct Reply (unlocked only), Mark as read, and Mute 1h.
6. **UI/UX design**:
   - Settings UI and Rich Notification view specs delegated to Opus 5.6 (`claude-opus-5-6`) under `.claude/skills/life-ui-ux-design/SKILL.md` before building UI in M3/M4.

## Verification Strategy (Checks That Expose Real Failures)

- **M1:** Contract tests covering every input class on `read_chat_list` (owner vs agent, `includeHidden` refused, OTP/IBAN/password redacted on `/reads`, page size capped within `READ_BUDGET`, excluded from narrow roles), `change_local_chat_state` (`main` vs `worker` vs `reader`, `from: "agent"` in `owner-changes.jsonl`, worker field allowlist enforced), `messaging.messageNotifications` source validation in `settings-gate.ts`, `bun life chat-marks show` + legacy write + `OWNER_WRITES` refusal, and end-to-end spam triage scenario (read 30d chats → batch `notify: "off"` → unknown new senders keep notifying).
- **M2:** Pure unit tests for every branch of `messageNotifyDecisionOf` (including `inPlace` reactions, missed calls, network mutes, chat filters, group defaults, `hiddenInLife`, instructions); `chat-sync` integration tests for `CHAT_READ_THROUGH` / `CHAT_MARKS` dismissal triggers, 3s burst coalescing, and restart catch-up recovery (no lost coalesced push, no historical flood); `push-relay` tests (`apns-request.test.ts`, `fcm-request.test.ts`, `relay.test.ts`) verifying `kind: "chat.messages.removed"` on APNs, `NORMAL` priority on FCM, and ids-only enforcement; `voice-server-push.test.ts` verifying relay-behind allowlist.
- **M3 & M4:** Swift tests (`Kit` / `LifeWire` / Mac Catalyst build on Mac mini) verifying pairing stamp, `.authenticationRequired`, Quick Reply typed-card send, foreground suppression, and `chat.changed` `notify` dispatch; Android unit tests verifying `PushKind`, `PushWake` 8s stand-in fallback, `MessagingStyle` formatting, and `RemoteInput` reply.

## Rollout & Dependencies

- Live `settings.json` and owner data stay read-only during development/testing.
- `apps/push-relay` changes require deploying `life-push.fly.dev` (`fly deploy apps/push-relay -a life-push --remote-only`) for TestFlight/Android phones using the relay to accept `chat.message` / `chat.messages.removed`; older installs remain 100% compatible (`push-relay-public-versions`).
- Local verification: targeted Bun unit/contract tests; `Static checks (Linux)` on PRs; Swift builds via Mac mini (`mini` skill) and Android unit tests/assemble on hosted CI.

## Milestones

- [x] Plan & Design Review · M0: Independent plan review passed (`Plan: passes`, R2) and Opus 5.6 UI/UX spec saved (`plan/2026-12-28-message-notifications-ui-spec.md`)
- [x] Settings & Agent Unhobble (PR 1) · M1: `messaging.messageNotifications` + `messaging.groupNotifications`, `read_chat_list` on `reads` (redacted, budgeted, narrow-excluded), `worker` role on `change_local_chat_state` (`from: "agent"`, allowlisted fields), `read_settings` chat-notifications summary, `bun life chat-marks show`, tests & docs (merged PR #6396, `6b30d240b`)
- [x] Push Relay & Server Message Notify Engine (PR 2) · M2: `chat.message` + `chat.messages.removed` in push-relay/voice-server, deterministic `message-notify.ts` wired into `chat-sync.ts` (including `inPlace` reactions, `CHAT_READ_THROUGH`/`CHAT_MARKS` dismissals, 5-min restart catch-up, `chat.changed` `notify`), `read_chat_notification` tool, tests & `SECURITY.md` (merged PR #6399, `0173007c5`)
- [ ] iPhone & Mac App Rich Notifications & Settings UI (PR 3) · M3: `NotificationService` (pairing-stamped), `NotificationContent` rich view, Quick Reply (`.authenticationRequired`) / Mark as read / Mute, Mac Catalyst local notifications via `chat.changed` `notify`, foreground suppression, Settings & Chat Info UI
- [x] Android Rich Notifications & Settings UI (PR 4) · M4: `PushKind`, `PushWake` (8s stand-in fallback), `MessagingStyle` + `RemoteInput` Direct Reply / Mark as read / Mute, foreground suppression, Settings & Chat Info UI (merged PR #6408, `809b2487d`)
- [ ] Push Relay Deploy & End-to-End Verification · M5: Deploy `life-push.fly.dev` (with owner confirmation if needed) and verify end-to-end delivery & closeout via `intent-verifier`
