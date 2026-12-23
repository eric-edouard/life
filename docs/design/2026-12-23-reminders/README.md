# Reminders and notifications

Approved by the owner on 23 December 2026, with the recommended choices. All data is made up. Behavior: `plan/2026-12-23-reminders.md` on `t3/rethink-proactive-life-thread`.

- `index.html`: the interactive design. Pick a story, play it, or use the phone: click a notification to open it, hold it for its answers, type in the field.
- `reference/`: every step, light and dark, named `<theme>-<story>-<step>`.

Life needs no reminders or to-do app. Every list is Life's own answer.

## Stories

| Story | What it shows |
|---|---|
| Asking | One sentence, one row that states what and when, Change, Stop, Undo |
| It rings | Lock Screen, Done, Later, own words; the same inside the chat |
| The tap | Lands on the message, a ready draft, a matter, or a fix |
| Three at once | One stack, one message, one row each; "done" asks which |
| Not answered | Benign, daily and important, side by side over days |
| Not a clock | A place, a person, a good moment with something ready |
| Already done | It stays silent and the row ticks itself |
| My reminders | "What are my reminders?", "What's waiting on me?", "I need tape", a matter's reminder |
| Woof | Every minute, and stopped with one tap or word |
| Life's own | How it reads next to a reminder he asked for |
| Broken setup | One notification, one line, the fix |

## New in the app

1. **The reminder row.** `ThreadItemRow` drawn for a reminder, through the `items` block. Its disc is an open circle while it rings and a green tick when done. A tap opens Change and Stop. One reminder is one row: a change moves it to the newest answer.
2. **Later, in place.** Later turns into three moments and "Another time", in the notification and in the chat.

Reused: messages, `question` answers, `place`, the draft, the matter page, the expanded notification and its reply, the field with quick-change chips, the glass toast (the setup line), `SettingsAlertMark`.

## Choices made

| Choice | Picked | Not picked |
|---|---|---|
| 1. What Later does | Asks when: two taps, never a wrong guess | "Later, at 12:30": one tap, wrong when Life guesses wrong |
| 2. Several in the chat | Together: see them all, tick in any order | One at a time: calmer, but hides what is left |

## Different from the plan

- Several waiting reminders share one message with a row each. The plan gives each its own message, which becomes a wall at three.
- One already done writes no message. Its row ticks itself and says why, with "Not paid?" if Life was wrong.
- A thing with no moment ("I need tape") gets a row saying when it will return. That row is what allows the later notification.
- Life's own notifications carry "Not things like this". Without it, the only way to quiet them is Settings.
- The setup line sits beside Pendant and Settings, so it covers nothing. Several problems read "2 things need you" and open Settings.

## To build as written here

- **Wording:** a reminder's title is what to do, in his words. Life's own title is what is happening. The second line is one useful fact, never a repeat.
- **Never:** a count of misses, a streak, or a reproach.
- **Haptics:** written under each step ("You feel").
- **Reduce Motion:** every movement becomes a short fade. The page has the switch.
- **Later in the notification:** the expanded view changes its actions without closing. The Watch and the plain notification can't, so there Later takes the first moment.
- **"Time Sensitive"** is iOS's own label and needs its entitlement. Only for the last day of something that costs him.
- **Computer asleep:** exact times still ring with the words prepared before. "Another time" is kept on the phone and answered once the computer is back.
- **Settings' card (#4907)** uses the same title, "WhatsApp is signed out". Its line there differs from the "43 messages are waiting" here; use one.
- iPhone Duo is the same view, wider. Not drawn.
