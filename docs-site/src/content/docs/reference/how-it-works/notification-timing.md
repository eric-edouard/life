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

Decides with deterministic rules whether and when an owner request triggers a phone notification: now, later or never.

When an agent submits an owner request, most requests appear in the app as soon as Life checks them (or after 10 minutes if the check cannot run; inline Face ID holds stay out of the list). Deterministic rules decide whether the phone notifies immediately, waits or stays silent.

An agent states only a delivery wish and deadline; no AI model participates in the timing decision. Identical inputs always produce the same verdict, every decision is logged with its reason, and yesterday's requests can be replayed under other interruption levels.

The default level is “Life decides”. Busy signals delay a notification by at most 12 hours, and waiting stops 3 hours before the deadline by default (configurable). Life has no fixed quiet hours and uses the phone's Focus state instead.

## Steps

1. **Agent request submission** (Computer): Submits a question or draft with a deadline and delivery wish: now, at a good moment, or not at all.

   An agent's new request must state its wish. The agent is told the owner's current level and what each wish does at that level, so it can choose honestly.

   A request without a stated wish, such as one of the Ask Life session, counts as “now” when its deadline is within 12 hours, and as “not at all” otherwise. See [Agent turns and waits](agent-work.md).

2. **Duplicate notification check** (Computer): Suppresses a request notification when the same owner-requested result was already delivered in conversation.

   When an agent finishes work the owner asked for, the news could arrive twice: as a request and as a message in the conversation with Life. Code links both to the original request and lets only one notify.

   If a request is still open when the work ends, that request brings the news. If it can no longer notify, because it was withdrawn or expired, the conversation brings it instead. The link is checked by code against the owner's own words: an agent cannot claim that a request answers something the owner never asked.

3. **Hard silence rules** (Computer): Suppresses notifications for sensitive subjects, expired deadlines and matters marked not useful.

   A subject the owner marked as sensitive never notifies, whatever the other settings say. The same is true once the deadline has passed, because the agent has already continued without an answer.

   A matter the owner marked as not useful stays silent too, unless the owner has a rule to be interrupted about it, or the request follows what the owner just did.

4. **Owner standing rules** (Computer): Applies “Keep this quiet” holds (even at deadlines) and “Always interrupt me about this” overrides.

   A rule can cover a person, a chat, a project, a matter or everything, and can have an end. The narrower and newer rule decides, and quiet wins over interrupt when both still apply. When a quiet rule ends, the held notifications are decided again.

   A follow-up to what the owner just did also passes at once, at any level and moment: the owner answered a question, and the agent needs one more detail. Only a request whose agent asked for no notification stays silent. See [Message triage and agent start](attention.md).

5. **Interruption level** (Computer): Applies “Only what I ask”, “Urgent only” or “Life decides” to determine which agent wishes can notify.

   At “Life decides”, the default, both “now” and “at a good moment” can notify. At “Urgent only”, “now” notifies, and “at a good moment” waits until the deadline is near. At “Only what I ask”, an agent's request does not notify, not even at its deadline.

   What the owner asked for still arrives at every level: a request that brings the result of a task the owner gave, checked by code, passes. Answers in the conversation and exact alerts are separate notifications and continue. At “Only what I ask”, the notices about a new calendar event and about an update of Life are not sent.

6. **Availability check** (Computer): Holds notifications during calendar events, Focus, calls, live speech or outside typical reply hours.

   A calendar event counts until its end, if a calendar is chosen in the settings. A Focus or a call counts when the phone reported it in the last 20 minutes. A conversation counts when the pendant heard speech in the last 5 minutes. These last three are read again after 15 minutes. If the owner wrote to Life in the last 2 minutes, the moment counts as free.

   A signal that cannot be read is left out, never guessed. So if the phone cannot be reached, its Focus does not hold anything on Life's side, and iOS itself still applies the Focus.

   The owner can also group notifications at chosen times. For a reply that is not urgent, Life waits until the hour at which the owner usually answers that person, if it has seen such a habit. An urgent request skips a wait that would last past its deadline.

7. **Hold state log** (Stored on your computer): Logs the hold decision, reason and next check time, and re-evaluates immediately on rule or level changes.

   Each decision is one added line in the request history: hold or deliver, why, and until when. A restart of the computer loses nothing.

   A busy moment holds a request for 12 hours at most, counted from the first busy moment, so an all-day event cannot hide a question for days. When the owner changes the level or a rule, every held request is decided again.

8. **Deadline margin override** (Computer): Releases held notifications 3 hours before the deadline by default, unless blocked by a quiet rule or “Only what I ask”.

   A question is worth nothing after its deadline. So no wait for a good moment goes past 3 hours before it. The owner can set this margin from 0 to 48 hours. At 0, the notification still goes 5 minutes before the deadline.

   This margin is also what lets a request through at “Urgent only” when its agent only wished for a good moment.

9. **Priority selection** (Computer): Selects silent, normal or time-sensitive delivery based on deadline proximity, interrupt rules and chat mute settings.

   A request within 3 hours of its deadline, or one the owner asked to be interrupted about, is time-sensitive. A draft for a chat set to quiet arrives without sound, except close to its deadline. A draft for a chat whose notifications are off is not notified at all.

   iOS has the last word: the owner can forbid time-sensitive notifications in the settings of the iPhone.

10. **Phone notification dispatch** (Phone): Sends each request notification and retries failed deliveries until the push leaves the computer or the request closes, removing it when answered, edited or withdrawn.

   Life records a request as notified only after the push is accepted, so a request whose notification fails to leave the computer is retried on later checks while the request remains open.

   If the owner edits the draft in the app, the old notification is removed too, because it shows the previous words. See [Notification privacy](notification-privacy.md).

## Other paths

- **In-app request display** (Phone): Shows checked requests in the app regardless of notification holds; inline Face ID holds remain hidden.

   A hold delays only the notification. The owner who opens the app sees everything that waits.

   If the rules cannot run, for example because the agent service has stopped, the request appears after 10 minutes anyway, and its notification stays undecided. If the check of one request fails, that request is shown and checked again 15 minutes later.

- **Level replay preview** (Phone): Replays yesterday's logged decisions under each interruption level in Settings to show what would have notified.

   Choosing a level from its name is a guess. So Life runs the same rules again on yesterday's stored decisions, once for each level, and shows which requests would have notified.

   It does not invent what it cannot know. After the first moment where a level would have decided differently, the rest of the day might have gone differently too, so the result is marked as approximate. If the stored facts no longer explain the real decision, no comparison is shown for that request.

- **Incoming message notifications** (Computer): Evaluates new chat messages and reactions with deterministic rules (no AI) and coalesces bursts per chat over 3 seconds.

   Precedence is fixed: per-network switch in **Settings**, **Interruptions**, **Message notifications**, then hidden, archived, filtered and muted state, then chat, person and group notification defaults (**All**, **Quiet**, **Off**), then standing quiet and interrupt instructions. Reading, muting, archiving, hiding or disabling a chat sends a silent removal push (`chat.messages.removed`) to clear the notification on other devices.

Privacy and security: [Notifications](../../matters-and-plans/notifications.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
