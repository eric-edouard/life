---
title: To-dos, reminders and calendar
description: Connected to-do apps, local Life reminders, and optional calendar sync settings.
code:
  - apps/server/src/todo-list/*.ts
  - apps/server/src/host/acts/change-todo-item.ts
  - apps/server/src/host/outputs/appointments-calendar.ts
  - apps/server/src/host/outputs/past-calendar.ts
  - apps/server/src/host/setup/connect-google.ts
  - apps/server/src/agent-service/main-session/reminders.ts
  - apps/server/src/agent-service/main-session/change-reminder.ts
  - apps/ios/Kit/Sources/LifeThreadState/Thread/ReminderRinger.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/thread/ReminderRinger.kt
---

Life writes to-dos to one task app you choose, writes appointments to Google Calendar, and keeps its own reminders on your computer and phone. Nothing is written to external apps until you connect them.

## To-do list

Pick one task app in **Settings**, **Automation**, **Agents and apps**, **To-do list**:

- Mac: Apple Reminders (supports timed alarms) or Google Tasks (dates only).
- Windows: Google Tasks.

Connecting a Google account picks Google Tasks if you have not picked an app.

Life checks for duplicate titles before adding a to-do and avoids re-adding an item whose write timed out in the last hour.

By default, Life asks before adding a to-do. Turn on **New to-dos** in **Settings**, **Automation**, **Agents and apps** to let a connected assistant add to-dos and promises that Life heard you say, without asking. See [Automation level](../agents-and-ai/automation-level.md).

## Life reminders

Life reminders are separate from your to-do app. They can trigger at a set time, on an incoming event, or at a good moment.

Timed reminders ring locally on iPhone and Android even offline. A ringing reminder offers Done, Later and Reply. Later with no time given puts it off for one hour. On Android, local reminders wait until you unlock after a reboot, and timely ringing needs the Alarms and reminders permission.

## Calendar

Two optional calendar settings are in **Settings**, **Automation**, **Agents and apps**:

- **New appointments**: syncs agreed plans and approved event cards to your chosen Google Calendar. Connecting a Google account turns it on, with the account's main calendar.
- **Past days calendar**: off by default. Writes past conversations and places, about every 30 minutes, to a dedicated Apple Calendar (Mac) or Google Calendar (Mac and Windows).

## Privacy and security

- Reads: Your chosen to-do list, calendars, matters and voice observations.
- Stored: A log of to-do changes and Life reminders stay on your computer. Scheduled alarms are cached on your phone.
- Leaves your computer: Task titles and events go to Google or iCloud when those apps sync. Event-based reminders send context to your AI provider on a read-only turn. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, by asking Life, approving an event card, connecting a Google account, or turning on **New to-dos** or a calendar setting.
- Turn it off: Turn off **To-do list**, **New to-dos**, **New appointments** or **Past days calendar** in **Settings**, **Automation**, **Agents and apps**.
- Limits: With **New to-dos** on, a connected assistant can add spoken items without asking. If your task app refuses removal on a deletion or drop, the item stays there.

Next: [Notifications](notifications.md).
