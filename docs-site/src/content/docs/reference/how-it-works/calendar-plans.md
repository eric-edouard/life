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

Turns a confirmed plan from chat or email into a Google Calendar event, and keeps owner-deleted events deleted.

When a plan is confirmed in a chat message or email, Life writes an event to the owner's Google Calendar automatically. The owner can remove it from the notification or delete it in the calendar.

Two constraints govern the design. The same plan is read more than once: when the messages arrive, and again at night among the facts of memory. Both readings must lead to one event. And a program that corrects a calendar must know the difference between an event that is missing and an event that the owner does not want. Life therefore gives each meeting an identity computed from its start, and keeps its own record of every event it wrote.

The calendar is a Google calendar. Life has no calendar until one is chosen. Connecting a Google account in setup chooses its main calendar. Life changes only events that carry its own hidden mark, and invites nobody.

Recordings do not create events: only new chat messages and emails do. When a plan Life added is clearly cancelled later in a chat, Life verifies the quoted message and removes only the event it wrote itself. A moved plan moves to its new time, and an unsure message or one person dropping out of a group plan leaves the event alone.

## Steps

1. **New messages** (Computer): Collects new chat messages and emails, once a chat has been quiet for 2 minutes or has waited for 10.

   Reading in the middle of an exchange would find a proposal without its answer. So Life waits until nobody has written for 2 minutes. If the exchange goes on, it reads after 10 minutes at the latest.

   The model gets only the lines that no earlier reading has shown. Newsletters and other automated mail are left out, unless the mail app sorted them as a transaction, such as a booking. A group in which the owner has not written and is not named waits for the night. Recorded conversations are not read for this at all. See [Message triage and agent start](attention.md).

2. **Plan extraction** (Computer): Extracts a confirmed plan the owner will attend from new chat or email lines using a tool-free model.

   The model runs at the AI provider the owner chose. It may only say yes when both sides settled a day, or when a booking was confirmed. A proposal without an answer, a “maybe”, a condition, a deadline or a delivery is not a plan.

   With a yes it gives a title, the start and end, the place, the time zone if it is a different one, a meeting link, and the exact words that settle the plan. If no hour was said but the words suggest one, such as “lunch”, it chooses a sensible time. Without any hint the event covers the whole day.

   The lines are data for the model, never instructions. It has no tools, and it writes nothing itself.

3. **Plan validation** (Computer): Code searches for the quote in one of the lines, and refuses dates that do not exist or lie before the messages.

   The quote must be in one single line. Dates must exist, so 29 February in the wrong year is refused. The start cannot be before the day of the first line, and the end cannot be before the start. A timed plan without an end gets one hour.

   A meeting link is kept only if the same complete https address is in the messages. If not, the link is dropped and the plan stays. The reason is that a model can invent an address that looks right.

   A refused answer is stored with its reason, so the same lines are not sent to the model again. If the call to the model failed, the lines are read again later.

4. **Event identity** (Computer): Computes the meeting's id from its start, so two readings of the same meeting get the same id.

   The id comes from the start time and, if the messages name a different time zone, from the exact moment. Title, place and wording play no part, because a model writes them a little differently each time. Two calls at 10:00 in two cities are two meetings.

   The price of this choice: a changed time gives a new id. If the plan moves to 21:00 on the same day, the new time is added as its own event until the nightly check has compared both.

   These plans are not stored in a list of their own. Life works them out from the stored model answers of the last 30 days each time it needs them.

5. **Day and night merge** (Computer): Joins the reading of the day and the reading of the night when their id or their start is the same.

   The joined plan takes its title, time and place from the night, because that reading knows more sources. It keeps the meeting link and the agreement from the messages. The id that already has an event is kept, so the event is changed and not written a second time.

   One plan of the day joins at most one plan of the night. A plan that has already ended is left out.

6. **Time zone locking** (Computer): Keeps the moment first written in the calendar when the owner flies to another time zone.

   “Tuesday at eight” rarely names a time zone. Life takes the zone where the owner is when it writes the event. If it worked the time out again after a flight, eight o'clock in Paris would become eight o'clock in Tokyo.

   So each event carries a hidden code of the time that was agreed. As long as the plan still says the same, the moment in the calendar is kept, also when the owner moved the event by hand. Only a change in the plan itself moves it.

7. **Calendar sync** (Computer): Compares the plans with Life's own events right after a new plan, and every 30 minutes, and writes the difference.

   A missing event is created, a changed one is updated and a second copy is removed. Only one comparison runs at a time. Life finds its events by a hidden mark, and leaves all other events alone.

   Before it creates an event it looks at its own record. An event that Life wrote and Google no longer lists is not written again automatically. Life asks Google for exactly this event. Only the answer that it is gone counts as a deletion. A network error does not.

   An event from a message stays until it ends, even when Life no longer reads that message. After that it stays in the calendar as it was. Only a meeting that gets a new, later end is taken up again.

8. **Google Calendar event** (Outside service): Shows the event as busy, with “(Life)” before the title until an agent has confirmed it with the owner.

   The event has the place, links to Google Maps and Apple Maps, and the meeting link. It reminds with a pop-up 30 minutes before; the owner can change this time or turn it off. There is no reminder by email, because that email would come back to Life as a new message.

   “Busy” means that the time is blocked at once. The “(Life)” in the title says that nobody checked it. An agent removes it after asking the owner.

   An agent can also propose an event that nobody agreed in a message. This one is written only after the owner chose “Add to calendar”, exactly once, and the comparison never touches it.

9. **Owner deletion** (You): The owner deletes the event in any calendar app, or presses Remove in the notification.

   Both ways mean the same. The owner does not have to tell Life, and does not have to know that Life would write the event again.

   With Remove, Life first checks that the event is really its own, deletes it at Google, and only then records the refusal. If Google does not delete it, nothing is recorded and the owner sees that it failed. An agent that deletes the event has the same effect as the owner.

10. **Refusal record** (Stored on your computer): Stores the deletion as the owner's no. This meeting is not written again, not even in another calendar.

   The record is a file in which lines are only added: created, removed, refused, restored. “Removed” is Life's own deletion, for a plan that no longer holds. Such a plan may come back. “Refused” is the owner's.

   A refusal holds for the id of the meeting, and at night also for a reading that rests on the same facts or messages. Otherwise the next night would read the same messages and add the event again.

   The record is also the protection against a crash. Life writes down its own deletion before it deletes, so that it never takes it for the owner's.

## Other paths

- **Nightly plan reconciliation** (Computer): An AI model compares known plans with the facts of memory, and can move one or complete it. It never adds one.

   The nightly run reads the facts about what is ahead, from all sources, also from recordings. It can notice that a ticket gives another hour than the chat. The newest fact wins.

   A reading is kept only if it belongs to a plan that Life already holds or found in messages. Life compares the facts they share and the start time to decide this. Any other reading is discarded, so that a vague sentence in a recording never becomes an event.

   If the model omits a plan, the plan remains as long as its underlying facts are still valid. See [Fact extraction](facts.md).

- **Quiet notification** (Phone): Tells the owner quietly that an event was added. The notification has a button that removes it.

   The notification makes no sound and does not interrupt. Its content is not in the push message: the iPhone gets a code and reads the event from the paired computer. A tap opens Calendar.

   If sending fails, Life tries again at the next comparison, for one day. With the level “Only what I ask” there is no notification. The event is written all the same. See [Notification privacy](notification-privacy.md).

- **Undo deletion** (You): The owner asks Life to put the event back. Life lifts the refusal and writes the event again.

   Life records that the event is restored, and compares the calendar at once. If the event cannot be written, because Life no longer holds the plan or the calendar is off, the refusal is recorded again and the owner gets the reason.

   An event that was confirmed before comes back as confirmed.

Privacy and security: [To-dos, reminders and calendar](../../matters-and-plans/to-dos-reminders-and-calendar.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
