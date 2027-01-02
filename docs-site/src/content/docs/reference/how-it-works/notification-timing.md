---
title: "Notification timing"
description: "Decides with deterministic rules whether and when an owner request triggers a phone notification: now, later or never."
code:
  - apps/ios/Life/Settings/Areas/Messaging/InterruptionsPage.swift
  - apps/server/src/agent-service/owner-requests/answered-ask.ts
  - apps/server/src/agent-service/owner-requests/gate.ts
  - apps/server/src/agent-service/owner-requests/owner-request-asks.ts
  - apps/server/src/agent-service/store/handed-results.ts
  - apps/server/src/core/preferences.ts
  - apps/server/src/host/messaging/chat-marks.ts
  - apps/server/src/host/messaging/message-notify.ts
  - apps/server/src/host/messaging/message-notify-decision.ts
  - apps/server/src/host/owner-requests/owner-request-push.ts
  - apps/server/src/host/owner-requests/owner-state.ts
  - apps/server/src/host/owner-requests/yesterday-at-levels.ts
  - apps/server/src/host/owner-requests/yesterday-notifications.ts
  - apps/server/src/host/updates/host-update-push.ts
  - apps/server/src/memory/matters/instructions.ts
  - apps/server/src/memory/matters/interruption-level.ts
  - apps/server/src/memory/needs-owner/submit-owner-request.ts
  - apps/server/src/memory/owner-requests/gate-verdict.ts
  - apps/server/src/memory/owner-requests/owner-request-delivery.ts
  - apps/server/src/memory/people/exchange-counts.ts
  - apps/server/src/phone-push/voice-server-push.ts
---

When an agent submits an owner request, most requests appear in the app as soon as Life checks them (or after 10 minutes if the check cannot run; inline Face ID holds stay out of the list). Deterministic code—never an AI model—decides whether the phone notifies immediately, waits for a better moment, or stays silent.

An agent provides only a delivery wish and a deadline. Identical inputs always yield the same verdict, every decision is logged with its reason, and yesterday's requests can be replayed under other interruption levels.

By default, the interruption level is **Life decides**, busy signals hold a notification for at most 12 hours, and waiting stops 3 hours before the deadline (configurable). Life has no fixed quiet hours and relies on the phone's Focus state instead.

## Steps

1. **Agent request submission** (Computer): Submits a question or draft with a deadline and a delivery wish: `now`, `at a good moment`, or `not at all`.

   Every new agent request must specify a wish; the agent is shown the owner's current interruption level and what each wish does at that level. Requests without an explicit wish (such as those from the Ask Life session) default to `now` when the deadline is within 12 hours, and `not at all` otherwise. See [Agent turns and waits](agent-work.md).

2. **Duplicate notification check** (Computer): Suppresses a request notification when the same owner-requested result has already been delivered in conversation.

   When an agent finishes work the owner requested, code links the result to the owner's original words so only one surface notifies. If a request is still open when the work finishes, the request delivers the news; if it was withdrawn or expired, the conversation delivers it instead. Code verifies the link against the owner's own words so an agent cannot claim it is answering something the owner never asked.

3. **Hard silence rules** (Computer): Suppresses notifications for sensitive subjects, expired deadlines, and matters marked not useful.

   Subjects marked sensitive never notify regardless of other settings, and expired requests stay silent because the agent has already moved on. A matter marked not useful also stays silent unless the owner has an interrupt rule for it or the request follows directly from the owner's latest action.

4. **Owner standing rules** (Computer): Applies **Keep this quiet** holds (even through deadlines) and **Always interrupt me about this** overrides.

   A standing rule can target a person, chat, project, matter, or everything, and can include an expiration time. Narrower and newer rules take precedence, and quiet beats interrupt when both still apply. When a quiet rule expires, held notifications are re-evaluated.

   An immediate follow-up to something the owner just did passes at once at any level and time—unless the agent explicitly wished for no notification. See [Message triage and agent start](attention.md).

5. **Interruption level** (Computer): Filters agent delivery wishes according to the owner's chosen interruption level.

   | Level | `now` wish | `at a good moment` wish |
   | --- | --- | --- |
   | **Life decides** (default) | Notifies | Notifies when available |
   | **Urgent only** | Notifies | Waits until the deadline margin |
   | **Only what I ask** | Silent (even at deadline) | Silent (even at deadline) |

   Code-verified results of tasks the owner asked for still notify at every level, and conversation answers and exact alerts continue separately. Under **Only what I ask**, notices about new calendar events and Life updates are suppressed.

6. **Availability check** (Computer): Holds notifications during calendar events, Focus, calls, live speech, or outside typical reply hours.

   A calendar event holds notifications until it ends (when a calendar is configured). Phone Focus or a call counts when reported within the last 20 minutes, and pendant speech counts within the last 5 minutes; those three signals re-check after 15 minutes. Writing to Life in the last 2 minutes marks the moment as free.

   Unreadable signals are omitted rather than guessed—if the phone is unreachable, Life does not hold notifications for Focus, while iOS still enforces Focus locally. The owner can also batch notifications at chosen times. For non-urgent replies, Life waits until the hour the owner typically replies to that person if enough history exists. Urgent requests skip any wait that would extend past their deadline.

7. **Hold state log** (Local storage): Appends each hold decision, reason, and next check time to request history, re-evaluating immediately on rule or level changes.

   Because decisions persist to disk, computer restarts lose nothing. Busy holds are capped at 12 hours from the first busy signal so an all-day event cannot bury a question for days. Changing the interruption level or any standing rule immediately re-evaluates all held requests.

8. **Deadline margin override** (Computer): Releases held notifications 3 hours before the deadline by default, unless blocked by a quiet rule or **Only what I ask**.

   The owner can set this margin from 0 to 48 hours; at 0, the notification still fires 5 minutes before the deadline. This margin is also what releases `at a good moment` requests under **Urgent only**.

9. **Priority selection** (Computer): Chooses silent, normal, or time-sensitive delivery from deadline proximity, interrupt rules, and chat mute state.

   Requests within 3 hours of their deadline or covered by an interrupt rule deliver as time-sensitive. Drafts for a chat set to quiet arrive silently unless near their deadline; drafts for a chat with notifications turned off do not notify at all. iOS still has the final word if the owner disables time-sensitive notifications in iPhone Settings.

10. **Phone notification dispatch** (Phone): Sends each notification, retries failed deliveries while open, and removes it when answered, edited, or withdrawn.

    Life marks a request as notified only after the push leaves the computer, retrying failed sends on later checks while the request stays open. Editing a draft in the app removes the previous notification so stale wording does not linger. See [Notification privacy](notification-privacy.md).

## Other paths

- **In-app request display** (Phone): Shows checked requests in the app regardless of notification holds; inline Face ID holds remain hidden.

  Holds delay only push notifications—opening the app always shows waiting requests. If the timing rules cannot run (for example, because the agent service stopped), the request appears after 10 minutes with its notification left undecided. If checking a single request fails, it appears in-app and retries 15 minutes later.

- **Level replay preview** (Phone): Replays yesterday's logged decisions across all three interruption levels in Settings so the owner can see what would have notified.

  After the first point where another level would have decided differently, subsequent decisions are marked approximate because the rest of the day might have unfolded differently. Requests whose stored facts no longer explain the actual decision are omitted from comparison.

- **Incoming message notifications** (Computer): Evaluates new chat messages and reactions with deterministic rules (no AI) and coalesces bursts per chat over 3 seconds.

  Precedence is fixed: the per-network switch in **Settings → Interruptions → Message notifications**, then hidden, archived, filtered, and muted state, then chat, person, and group defaults (**All**, **Quiet**, **Off**), then standing quiet and interrupt instructions. Reading, muting, archiving, hiding, or disabling a chat sends a silent removal push (`chat.messages.removed`) to clear notifications on other devices.

## Next steps

- [Notifications](../../matters-and-plans/notifications.md#privacy-and-security): privacy and security details for notifications
- [How it works](../how-it-works.md): overview of every subsystem in Life
