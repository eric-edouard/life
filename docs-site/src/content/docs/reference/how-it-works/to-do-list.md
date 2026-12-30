---
title: "To-do list"
description: "Syncs to-do items with Apple Reminders or Google Tasks and attributes each change to Life or the owner."
code:
  - apps/server/src/core/file-trigger.ts
  - apps/server/src/core/proc.ts
  - apps/server/src/host/acts/change-todo-item.ts
  - apps/server/src/host/http/tools/todo-list-tools.ts
  - apps/server/src/host/matters/correct-matter.ts
  - apps/server/src/host/watcher/todo-list-changes.ts
  - apps/server/src/host/watcher/todo-list-read.ts
  - apps/server/src/memory/identity/unit-names.ts
  - apps/server/src/memory/matters/matter-controls.ts
  - apps/server/src/records/ledger-entry.ts
  - apps/server/src/todo-list/README.md
  - apps/server/src/todo-list/apple-reminders.ts
  - apps/server/src/todo-list/backend.ts
  - apps/server/src/todo-list/contract.ts
  - apps/server/src/todo-list/google.ts
  - apps/server/src/todo-list/todo-items-from-ledger.ts
  - scripts/gates/todo-list-writers.test.ts
---

Syncs to-do items with Apple Reminders or Google Tasks and attributes each change to Life or the owner.

The owner continues using Apple Reminders or Google Tasks. An item that Life adds appears there, and an item that the owner ticks there is also done in Life. Nothing has to be entered twice.

The hard part is to know who changed what. A list app shows only the current state, answers late and sometimes not at all. If Life took its own change for the owner's, it could close something that nobody finished. So Life writes down what it is going to do before it does it. A difference that is not in this record comes from the owner.

The to-do list is off until the owner chooses an app. Connecting a Google account in setup chooses Google Tasks if nothing was chosen before. Apple Reminders works only on a Mac, through Life.app's bundled EventKit helper and Reminders' local store. Life uses one of the two at a time.

Life changes the list only on the owner's words or tap. Automatic adding is a separate permission and is off by default.

## Steps

1. **Owner request** (You): The owner asks for a change in words, or marks a matter as done, dropped or open again.

   Life can add, change, tick, untick, remove and restore an item. Each change is stored with the owner's own words that asked for it.

   Ask Life and registered agents the owner gave work to (quoting the owner's words from that work) can pass on the owner's request to change the list. A connected app, including one paired as an agent, can also pass along the owner's words. An item that belongs to a matter is changed together with it: marking the matter as done ticks its items, and dropping it removes them. See [Matter tracking](matters.md).

2. **Backend capability check** (Computer): Refuses a change that the chosen app cannot store, before anything is written.

   Apple Reminders can set an alarm at a time, repeat an item, sort it into a section, move it to another list and bring back a removed one. Google Tasks keeps a day without a time, and has none of these.

   Life does not leave out the part that is missing. An item “tomorrow at 15:00” is refused for Google Tasks, because an item without its alarm would look like a success. The agent can then offer another way.

   A date that does not exist is refused too, and so is an hour that is skipped or happens twice when the clocks change.

3. **Duplicate check** (Computer): Adds nothing if an open item with the same title exists, or if an earlier try was never answered.

   Titles are compared without regard to capital letters and Latin accents, keeping letters and digits of every script. Life compares with its own record of the list and not with the app, because the app can be a few seconds behind.

   All programs of Life share one lock, so only one change is made at a time. This rule has a history: two parts of Life once wrote at the same time and made 147 copies of the same items. Today a single function may change the list, and an automatic test checks that.

4. **Pre-write intent log** (Stored on your computer): Adds one line to Life's record: this change is about to be made. Only then is the app called.

   If the computer stops in the middle, the record shows that a change was tried and that its end is unknown. Without this line, Life would later find an item it does not remember, and take it for the owner's.

   The same line answers the question of who did it. Any value that Life tried to write counts as Life's own until the app has shown what is really there.

5. **Backend write** (Computer): Sends the change to Reminders or Google Tasks through a small program, and stores the result.

   Life records the item's state before and after, or the error. For Reminders it also keeps a second, lasting identifier: an item moved to another list can get a new number, and would otherwise look like a new item.

   Some changes have several parts. If the item was created but its section failed, the result is “partly saved”. After a change with a date, Life reads the item once more and tells the owner which date and alarm it really found.

6. **External to-do app** (Outside service): Holds the items in Apple Reminders or Google Tasks, on all devices where the owner uses that app.

   The app is where the owner sees and changes items. For Life it is a way to write and to read back, not the only truth: Life's own record is enough to know every item, even when the list is turned off.

   With Google Tasks the titles are stored at Google. With Reminders they go where the owner's Reminders are kept.

7. **List polling** (Computer): Reads Reminders within seconds after a change, and Google Tasks every minute. Shared lists are never read.

   Reminders stores its items in files on the Mac. Every 5 seconds Life looks whether these files changed. It then waits 3 seconds and reads. A full reading every hour covers a change that was missed. Google Tasks has no such file, so Life asks each minute.

   A Reminders list that is shared with somebody is skipped, because its items are also another person's. If Life cannot tell whether a list is shared, it counts as shared. For Google Tasks no sharing is known.

8. **Change attribution** (Computer): Compares each item with what Life last wrote. A difference is the owner's, unless Life itself tried to write that value.

   An item that Life changed in the last 30 seconds is left alone, because Reminders shows a change about 2 seconds late. Life looks again when this time is over. A value from an unconfirmed try is accepted as it is now, and is not counted as the owner's act.

   An item that is ticked, or that is among the deleted ones, was closed by the owner. An item that is in neither place has only vanished: perhaps it was moved to a shared list. That ends nothing.

   The first reading takes the whole list over as the starting point. Otherwise every old item would count as a change made today.

9. **Append-only ledger** (Stored on your computer): Stores every change in one file to which lines are only added: Life's with the owner's words, the owner's without.

   A change read from the app has no quoted words. This difference is deliberate: a request always needs the words that asked for it, so no line from the list can ever be taken for a request.

   Life calculates the current list from this file. Agents and the daily overview read it from there, without waiting for the app.

10. **Matter step update** (Computer): When an item is ticked or removed, ends the step it stands for. The last one can close the matter.

   A ticked item ends its step as done, and a removed one as dropped. This happens at once and not in the nightly run. No AI model is needed, because the owner's act is the evidence.

   If another step is still open, the matter stays open. If the list only lost the item, the step stays. See [Matter tracking](matters.md).

## Other paths

- **Automatic adding** (Computer): If the owner allowed it, adds an important to-do that was said aloud in the owner's own voice. Off by default.

   The permission is narrow. The item must come from a current to-do or promise with the highest importance, in a recording where the voice was recognised as the owner's. Life uses the recorded sentence as the reason, never the words of an assistant. At most 20 items a day are added, and none to a shared list.

   The permission ends by itself. If the owner removes one item that was added this way, or if Life cannot confirm one, automatic adding stops until the owner turns it on again. See [Message triage and agent start](attention.md).

- **Unconfirmed write timeout** (Computer): After one minute without an answer the result is unknown, not failed. Life does not try again by itself.

   The app may have received the change and only the answer was lost. A second try could create the item twice. So the intention stays open in the record, and the agent is told that the change may have happened.

   For one hour, a new item with the same title is refused. As soon as the app answers again, reading the list shows whether the item is there.

- **Direct owner edit** (You): The owner ticks, edits, adds or removes an item directly in the app, without telling Life.

   This is the normal way to use a to-do list, and Life must not make it more difficult. Every such change is understood: title, note, day, list, priority and state.

   It is a statement about the list, and nothing more. An item titled “Reply to contact” that the owner adds in the app does not make an agent write a message.

Privacy and security: [To-dos, reminders and calendar](../../matters-and-plans/to-dos-reminders-and-calendar.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
