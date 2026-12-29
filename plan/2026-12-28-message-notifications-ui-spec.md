# Message Notifications: UI/UX Spec (iPhone, Mac, Android)

Authored by Opus 5.6 (`claude-opus-5-6`) under `.claude/skills/life-ui-ux-design/SKILL.md`, reconciled with Plan rev 2 (`messaging.groupNotifications`: `all` | `quiet` | `off` for v1; `mentions` deferred until `ChatMessage` carries `mentionsMe`).

## 0. Settled Decisions

1. **Network draft level (`sources[x].notify`) never silences incoming messages.**
   - **Messages precedence:** mute (`mutedUntil` / network mute unless explicit chat `notify: "on"`) -> network switch (`messaging.messageNotifications[source]`) -> chat pick (`chats[ref].notify`) -> person pick (`people[person].notify`, 1:1) -> group setting (`messaging.groupNotifications`, groups) -> else `on`.
   - **Drafts precedence:** unchanged (`chatNotifyOf`).
2. **Chat and person picks cover both messages and drafts.** They never override a network whose message switch is off.
3. **Action results use identifier `chat-result/<pushId>`** so `chat.messages.removed` never erases a "Not sent" or "May have gone" notice.
4. **Update "messages never notify"** in `.claude/skills/life-ui-ux-design/SKILL.md`, `docs/product.md`, and `docs/design/philosophy.md`.
5. **App icon badge unchanged** (counts agents' questions and broken setup only).

---

## 1. Settings

### 1.1 New page: "Message notifications"

Opens from:
- **Interruptions**, as a row above `NamedPlaceRow`.
- **Messaging networks**, as the first row (hidden while no network is connected).
- On Android, replaces the "Messages / Alerts from each app" row in `MoreRows` and moves onto `InterruptionsArea`.

Row detail:
- All on: `On for all apps`
- Some on: `On for 2 of 4 apps`
- None on: `Off`
- Not read: `Unknown`

Layout:
- Title: `Message notifications`
- Subtitle: `Which apps can Life notify you about?`
- `NotificationsOffRow` (shared) if OS notifications are off
- `All apps` switch (hidden with only 1 connected network; on iff every connected network is on; single atomic write; detail `On for N of M apps` when partial)
- One row per connected network: `ProductTile` + network name + `RowSwitch`; signed-out network keeps switch usable with `Signed out` in `Palette.flag`
- When >= 1 network is on (`Motion.appears`):
  - `Group chats` `ChoiceSelector` (`All` | `Quiet` | `Off`):
    - `all` -> `All`: `Every message in a group notifies you.`
    - `quiet` -> `Quiet`: `Group messages arrive with no sound.`
    - `off` -> `Off`: `Groups don’t notify you, unless you turn one on.`
  - Closing `SettingsAside`: `Getting a message twice? Turn off notifications in the other app.`
  - Mac only second aside: `On this Mac, Life notifies you while it’s open.`
- No connected networks: `Connect a messaging app first.` + quiet pill `Messaging networks`.
- Out of reach: disabled, last known values, existing `LastKnownLine`.

### 1.2 One network's page (`MessagingNetworkPage` & Android equivalent)

Replace "Draft notifications" block with one `Notifications` group:
- `New messages` switch (`messaging.messageNotifications[source]`):
  - On: `Life notifies you of WhatsApp messages`
  - Off: `Life doesn’t notify you of WhatsApp messages`
- `Drafts` (`ChoiceSelector`: `On` | `Quiet` | `Off`; accessibility label `"Draft notifications"`):
  - `On`: `A notification when a draft is ready`
  - `Quiet`: `Drafts arrive with no sound`
  - `Off`: `No notification for drafts. They still wait in Life`

### 1.3 Networks list detail line (when signed in)

| Messages | Drafts | Detail |
|---|---|---|
| on | On | `Notifies you of messages and drafts` |
| on | Quiet | `Notifies you of messages. Drafts arrive quietly` |
| on | Off | `Notifies you of messages only` |
| off | On | `Notifies you of drafts only` |
| off | Quiet | `Drafts arrive quietly` |
| off | Off | `No notifications` |

### 1.4 Chat Info

- `Notifications for this chat` detail:
  - Messages on: `Messages and drafts`
  - Messages off: `Drafts only. WhatsApp messages are off`
  - Merged chat, some on: `Messages and drafts. LINE messages are off`
- `Notifications for <Name>`: `In every chat with <Name>` (unchanged)
- `Mute`: `No notifications or reply drafts, unread not counted`
- `Default (…)` names the effective message level while messages are on, otherwise the draft level.

### 1.5 Interruptions & Notification wording

- Interruptions adds only the "Message notifications" row. Messages stay out of the "Yesterday" picture and out of Notification wording (check `scripts/gates/notification-wording.test.ts`).

---

## 2. Shared Notification Copy (All Three Apps)

- **Title:** `Nora on WhatsApp`, `Lake House on WhatsApp` (the owner's pick A, 29 Dec 2026: `2026-12-29-notification-faces.md`). No subtitle, no count.
- **Body:**
  - Text: `See you at 8` (1:1) / `Ben: See you at 8` (group)
  - Photo/Video/GIF: `Photo` or `Photo: At the beach` (group prefixed `Ben: `)
  - Voice (transcript ready): `Voice message: I’m running late`
  - Voice (no transcript): `Voice message, 0:24` (or `Voice message`)
  - Sticker: `😊 Sticker`
  - File: `File: Contract.pdf`
  - Link alone: `Link: Page title` (or site name)
  - Location: `Location`
  - Reaction to him: `Reacted ❤️ to “See you at 8”` / `Ben reacted ❤️ to “See you at 8”` (quote clipped at 60 chars)
  - Missed call: `Missed call` or `Missed video call` (group: `Ben: Missed call`)
  - Unavailable: `ChatMessage.Unavailable.line`
  - Several messages: the newest incoming one alone; the expanded view has the rest. An answered call is no news.
  - Translation ready: original line, then translation on next line.
  - Couldn't read: title `New message`, body `Open Life to read it.` (also relay fixed words).
  - Previews hidden: name + `New message`.

---

## 3. iPhone & Apple Watch

- **Categories:**
  - `life.chat.message.unread` (push arrives as this — zero actions; tap opens Life)
  - `life.chat.message` (`NotificationService` upgrades when `canSend == true`: `Reply`, `Mark as read`, `Mute for 1 hour`)
  - `life.chat.message.readonly` (`NotificationService` upgrades when `canSend == false`: `Mark as read`, `Mute for 1 hour`)
- All three actions require `.authenticationRequired` (unlocked device).
- `NotificationFace` attaches circular person / rounded-square org / group photo; `threadIdentifier = pushId`.
- Already read when fetched: `.passive`, no sound, no `Mark as read`.
- **Expanded view (`NotificationChatMessageView`):**
  - Fill background with `Palette.bg` (never clear).
  - Header: `Face(Metrics.disc)` + name (`.rowTitle`, `fg`) + `NetworkMark(16)` & network label (`.line`, `muted`) + `"3 new"` when > 1.
  - `"N more in Life"` (`ai` + `Glyph(.open)`) if > 6 messages.
  - Up to 6 messages using `MessageBubble` + `ChatLook.of(source)` (up to 2 earlier + centered `"New messages"` divider + new messages).
  - Foot when needed: already read (`Glyph(.tick)` in `ok` + `You’ve read this`), over 1000 chars (`Read the rest in Life`), or can't-reply reason (`WhatsApp is signed out. Sign in to reply.` / `WhatsApp is reconnecting. You can’t reply yet.` / `Life can’t send on WhatsApp right now.`).
  - Live append in `didReceive` only when identifier & pairing match the shown chat.
- **Post-action feedback (`chat-result/<pushId>`):**
  - Sent: `Sent` + his words (passive; cleared on chat's removal push)
  - Not sent: `Not sent` + exact reason + `You wrote: “…”` (active; tap opens chat with words in composer)
  - May have gone: `May have gone` + `It may have gone. <App> didn’t confirm it.` (active; no Reply)
  - Marked read: removes notification cleanly
  - Muted: `Muted until HH:MM` + `No notifications or reply drafts until then.` (passive, with `Unmute`)
- **Foreground:** that chat or Messaging list in front -> nothing; elsewhere -> `ToastHost` toast (`ToastKind.chatMessage`, dedupe includes newest message id); quiet messages -> no toast.

---

## 4. Mac App (Mac Catalyst)

- Driven by server-filtered `chat.changed` facts carrying `notify?: PushLevel` -> calls `read_chat_notification({ chat })`.
- Native `UNUserNotificationCenter` banner with section 2 words, `NotificationFace`, and 3.1 categories (`Reply`, `Mark as read`, `Mute for 1 hour`), identifier = `pushId`.
- Click brings Life window forward on that chat.
- Active window on that chat or Messaging list -> nothing; active elsewhere -> toast; background -> banner; read elsewhere -> remove banner; first launch -> no historical banners.

---

## 5. Android

- `SystemChatNotices.kt` using `NotificationCompat.MessagingStyle` (`Person("You")`, per-sender `Person` with circular avatar/initial, `setGroupConversation(true)` + `setConversationTitle(name)` for groups, `setSubText("<Network>")`, up to 6 chronological messages, `setLocalOnly(true)`, `VISIBILITY_PRIVATE`, tag `chat/<pushId>`, long-lived conversation shortcut removed on unpair/Hide in Life).
- Channels: `messages` (`Messages`, `IMPORTANCE_HIGH`), `messages-quiet` (`Messages, quietly`, `IMPORTANCE_LOW`).
- Actions in `ChatNoticeActionReceiver.kt`: `Reply` (`RemoteInput`, `setAllowGeneratedReplies(false)`, `setAuthenticationRequired(true)`), `Mark as read`, `Mute for 1 hour`.
- Post-action states: `Sending…` subtext, silent append on Sent, `chat-result/<pushId>` on failure/mute, dismissal on Mark as read.
- Foreground suppression via `ForegroundNotificationRouter.kt`; 8s timeout stand-in replaced under the same tag once read.
