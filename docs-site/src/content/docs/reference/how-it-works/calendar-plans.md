---
title: "Calendar events from plans"
description: "Turns a confirmed plan from chat or email into a Google Calendar event, and keeps owner-deleted events deleted."
code:
  - apps/ios/Life/Connector/LifeStore+Actions.swift
  - apps/ios/Life/Pendant/IncidentNotifier.swift
  - apps/ios/NotificationService/NotificationService.swift
  - apps/server/src/host/http/tools/appointment-tools.ts
  - apps/server/src/host/outputs/appointments-calendar.ts
  - apps/server/src/host/outputs/google-calendar.ts
  - apps/server/src/host/owner-requests/owner-request-event-calendar.ts
  - apps/server/src/host/watcher/watch-jobs.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/memory/appointments/appointments.ts
  - apps/server/src/memory/appointments/arrival-appointments.ts
  - apps/server/src/memory/appointments/build-appointments.ts
  - apps/server/src/memory/appointments/calendar-events.ts
  - apps/server/src/memory/appointments/planned-appointments.ts
  - apps/server/src/memory/intake/arrival-gate.ts
  - apps/server/src/memory/observer/matter-arrival.ts
  - apps/server/src/memory/people/store-reply.ts
  - apps/server/src/memory/units/quote-check.ts
  - apps/server/src/memory/units/unit-rules.ts
  - apps/server/src/records/appointment-event.ts
  - apps/server/src/records/model-analysis-result.ts
  - prompts/memory-appointments.v*.md
  - prompts/memory-arrival-appointment.v*.md
---

When a plan is confirmed in a chat message or email, Life writes an event to the owner's Google Calendar automatically, and the owner can remove it from the notification or delete it in any calendar app. Life has no calendar until one is chosen; connecting a Google account during setup selects its main calendar. Life modifies only events carrying its own hidden mark and never invites anyone else.

Two constraints shape the pipeline. First, the same plan is read twice, when messages arrive and again at night among memory facts, and both passes must converge on a single event. Second, sync code must distinguish a missing event from one the owner deleted, so Life computes each meeting's identity from its start time and keeps its own log of every event it writes.

> **Note:** Recordings never create calendar events: only new chat messages and emails do. When a plan Life added is clearly cancelled later in a chat, Life verifies the quoted message and removes only the event it wrote itself. A rescheduled plan moves to its new time, while an ambiguous message or one person dropping out of a group plan leaves the event alone.

## From confirmed plan to calendar event

1. **Collect new messages** (Computer): Gathers unread chat messages and emails once a chat has been quiet for 2 minutes or has waited 10 minutes.

   Waiting lets a proposal and its answer be read together, and the model receives only lines not yet read. Newsletters and other automated mail are excluded unless the mail app sorted them as a transaction (such as a booking). Groups where the owner has not written and is not named wait for night, and recorded conversations are excluded entirely. See [Message triage and agent start](attention.md).

2. **Extract confirmed plans** (Computer): Uses a tool-free model at the owner's chosen AI provider to pull out confirmed plans the owner will attend.

   The model approves a plan only when both sides settled a day or a booking was confirmed, never a proposal without an answer, a "maybe", a condition, a deadline, or a delivery. For each confirmed plan, it returns a title, start and end, place, time zone (if different), meeting link, and the exact words that settled it.

   If no hour was stated but the wording suggests one (such as "lunch"), it picks a sensible time; without any hint, the event is all-day. Messages are passed as data, never instructions, and the model writes nothing itself.

3. **Validate in code** (Computer): Verifies every quote, date, and meeting link before accepting a model reading.

   Host code checks that the quote appears in a single line, dates are valid (refusing dates like 29 February in a non-leap year), the start is not before the day of the first line, and the end is not before the start. A timed plan without an end defaults to 1 hour.

   A meeting link is kept only if the exact complete `https` address appears in the messages; otherwise the link is dropped and the plan stays, preventing invented URLs. Refused answers are stored with their reason so the same lines are not re-sent; failed model calls retry later.

4. **Compute event identity** (Computer): Derives each meeting's ID from its start time so repeated readings map to the same event.

   Host code computes the ID from the start time (and exact moment when messages specify another time zone), ignoring title, place, and wording because models phrase them slightly differently each time. Two calls at 10:00 in two cities produce two meetings.

   The trade-off is that a rescheduled time produces a new ID: moving a plan to 21:00 on the same day creates a separate event until nightly reconciliation merges them. Plans are not kept in a separate list; Life computes them on demand from stored model answers of the last 30 days.

5. **Merge day and night readings** (Computer): Joins day and night readings that share an ID or start time into one event.

   Title, time, and place come from the night reading (which sees more sources), while the meeting link and agreement come from the messages. The ID that already has a calendar event is kept so the event updates in place instead of duplicating. Each day plan joins at most one night plan, and plans that have already ended are omitted.

6. **Lock the time zone** (Computer): Preserves the originally written moment even if the owner travels to another time zone.

   Because phrases like "Tuesday at eight" rarely name a time zone, Life uses the owner's time zone when writing the event and stores a hidden code of the agreed time. If the owner flies to another time zone, eight o'clock in Paris stays locked rather than shifting to eight o'clock in Tokyo, even if the owner moved the event manually. Only a change in the plan itself moves the event.

7. **Sync with Google Calendar** (Computer): Compares current plans against Life's calendar events right after a new plan and every 30 minutes.

   Host code runs one sync at a time: creating missing events, updating changed ones, and removing duplicates among events carrying its hidden mark while leaving all other events untouched.

   Before creating an event, Life checks its own record. If an event it wrote is missing from Google's list, Life queries Google for that exact event; only an explicit confirmation that it is gone counts as an owner deletion, never a network error. A message-derived event stays until it ends even if Life stops reading that message, and remains untouched afterwards unless given a new, later end.

8. **Write the Google Calendar event** (Outside service): Creates the event as busy with "(Life)" before the title until an agent confirms it with the owner.

   Each event includes the place, Google Maps and Apple Maps links, the meeting link, and a 30-minute pop-up reminder that the owner can adjust or turn off (no email reminder, since that email would re-enter Life as a new message).

   An agent can also propose an event not agreed in a message: Life writes it exactly once after the owner selects **Add to calendar**, and sync never touches it.

9. **Handle owner deletion** (You): Treats deleting the event in any calendar app or tapping **Remove** in the notification the same way.

   On **Remove**, Life verifies the event is its own, deletes it at Google, and records the refusal only after Google confirms deletion (if Google fails, nothing is recorded and the owner sees the error). An agent deleting the event has the same effect.

10. **Record the refusal** (Stored on your computer): Logs the owner's deletion so that meeting is never written again, even in another calendar.

    Host code appends to a log of `created`, `removed`, `refused`, and `restored` entries. `removed` marks Life's own deletion of a plan that no longer holds (which may return); `refused` marks the owner's deletion.

    A refusal applies to the meeting ID and, at night, to readings resting on the same facts or messages so the next night does not recreate it. Life logs its own deletion before calling Google so a crash never misclassifies it as an owner refusal.

## Nightly reconciliation, notifications, and undo

- **Nightly plan reconciliation** (Computer): Compares known plans against memory facts from all sources, including recordings, to move or complete existing plans without adding new ones.

  Each night, an AI model updates a plan when a newer fact (such as a ticket) changes the time; the newest fact wins. A reading is kept only if shared facts and start time match a plan Life already holds or found in messages, ensuring vague remarks in recordings never become events. If the model omits a plan, it stays as long as its underlying facts remain valid. See [Fact extraction](facts.md).

- **Quiet notification** (Phone): Sends a silent, non-interrupting notification with a **Remove** button whenever an event is added.

  Tapping the notification opens Calendar. The push carries only an opaque code and the iPhone fetches the event details from the paired host. Failed deliveries retry on the next sync for up to 1 day. Under **Only what I ask**, no notification is sent, though the event is still written. See [Notification privacy](notification-privacy.md).

- **Undo deletion** (You): Lifts a recorded refusal and re-syncs when the owner asks Life to put a deleted event back.

  Life records `restored` and syncs immediately. If the event cannot be written (for example, because Life no longer holds the plan or the calendar is off), the refusal is recorded again and the owner sees the reason. A previously confirmed event returns confirmed.

See also: [To-dos, reminders and calendar](../../matters-and-plans/to-dos-reminders-and-calendar.md#privacy-and-security) for privacy and security details, or [How it works](../how-it-works.md).
