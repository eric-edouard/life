---
title: "When a request notifies the owner"
description: "Most requests appear in the app once Life checks them. Fixed rules decide whether the phone also notifies, and when."
---

Most requests appear in the app once Life checks them. Fixed rules decide whether the phone also notifies, and when.

An agent that needs the owner writes a request. Most requests appear in the app as soon as Life checks them, even if the notification waits; if the check cannot run, a request can take ten minutes to appear, and an inline Face ID check already on screen can stay out of the list. This page is about the notification: now, later, or never.

An agent cannot know that the owner is in a meeting, and it may think its own question is urgent. So the agent only states a wish, and fixed rules decide. No model takes part. The same facts always give the same result, each decision is stored with its reason, and yesterday can be replayed under another setting.

The default level is “Life decides”. A busy moment delays a notification by 12 hours at most, and a notification stops waiting 3 hours before the deadline (the owner can change this). There are no fixed quiet hours: Life reads the phone's Focus, so a sleep Focus counts as a busy moment.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Anotification-timing).

## Steps

1. **Request from an agent** (Computer): The agent submits its question or draft with a deadline and a wish: notify now, at a good moment, or not at all.

   An agent's new request must state its wish. The agent is told the owner's current level and what each wish does at that level, so it can choose honestly.

   A request without a stated wish, such as one of the Ask Life session, counts as “now” when its deadline is within 12 hours, and as “not at all” otherwise. See [How an agent works and waits](agent-work.md).

2. **One notification per news** (Computer): If the result of something the owner asked is already in the conversation, the request that brings the same news stays silent.

   When an agent finishes work the owner asked for, the news could arrive twice: as a request and as a message in the conversation with Life. Code links both to the original request and lets only one notify.

   If a request is still open when the work ends, that request brings the news. If it can no longer notify, because it was withdrawn or expired, the conversation brings it instead. The link is checked by code against the owner's own words: an agent cannot claim that a request answers something the owner never asked.

3. **Cases that never notify** (Computer): Keeps silent on sensitive subjects, after the deadline, and on matters the owner marked as not useful.

   A subject the owner marked as sensitive never notifies, whatever the other settings say. The same is true once the deadline has passed, because the agent has already continued without an answer.

   A matter the owner marked as not useful stays silent too, unless the owner has a rule to be interrupted about it, or the request follows what the owner just did.

4. **The owner's own rules** (Computer): “Keep this quiet” holds the notification, even at the deadline. “Always interrupt me about this” sends it at any level.

   A rule can cover a person, a chat, a project, a matter or everything, and can have an end. The narrower and newer rule decides, and quiet wins over interrupt when both still apply. When a quiet rule ends, the held notifications are decided again.

   A follow-up to what the owner just did also passes at once, at any level and moment: the owner answered a question, and the agent needs one more detail. Only a request whose agent asked for no notification stays silent. See [How Life decides what to do](attention.md).

5. **The owner's level** (Computer): “Only what I ask”, “Urgent only” or “Life decides”. The level sets which wishes of an agent are followed.

   At “Life decides”, the default, both “now” and “at a good moment” can notify. At “Urgent only”, “now” notifies, and “at a good moment” waits until the deadline is near. At “Only what I ask”, an agent's request does not notify, not even at its deadline.

   What the owner asked for still arrives at every level: a request that brings the result of a task the owner gave, checked by code, passes. Answers in the conversation and exact alerts are separate notifications and continue. At “Only what I ask”, the notices about a new calendar event and about an update of Life are not sent.

6. **Is this a good moment?** (Computer): Waits during a calendar event, a Focus, a phone call or a conversation, and until the time the owner usually answers that person.

   A calendar event counts until its end, if a calendar is chosen in the settings. A Focus or a call counts when the phone reported it in the last 20 minutes. A conversation counts when the pendant heard speech in the last 5 minutes. These last three are read again after 15 minutes. If the owner wrote to Life in the last 2 minutes, the moment counts as free.

   A signal that cannot be read is left out, never guessed. So if the phone cannot be reached, its Focus does not hold anything on Life's side, and iOS itself still applies the Focus.

   The owner can also group notifications at chosen times. For a reply that is not urgent, Life waits until the hour at which the owner usually answers that person, if it has seen such a habit. An urgent request skips a wait that would last past its deadline.

7. **Notification on hold** (Stored on your computer): Stores the decision, its reason and the time of the next look. A changed level or rule is applied to it at once.

   Each decision is one added line in the request history: hold or deliver, why, and until when. A restart of the computer loses nothing.

   A busy moment holds a request for 12 hours at most, counted from the first busy moment, so an all-day event cannot hide a question for days. When the owner changes the level or a rule, every held request is decided again.

8. **Deadline approaching** (Computer): Three hours before the deadline, the notification stops waiting for a better moment. Only a quiet rule and “Only what I ask” still hold it.

   A question is worth nothing after its deadline. So no wait for a good moment goes past 3 hours before it. The owner can set this margin from 0 to 48 hours. At 0, the notification still goes 5 minutes before the deadline.

   This margin is also what lets a request through at “Urgent only” when its agent only wished for a good moment.

9. **Loud or quiet** (Computer): Chooses how strongly iOS shows it: without sound, normal, or time-sensitive, which iOS can let through a Focus.

   A request within 3 hours of its deadline, or one the owner asked to be interrupted about, is time-sensitive. A draft for a chat set to quiet arrives without sound, except close to its deadline. A draft for a chat whose notifications are off is not notified at all.

   iOS has the last word: the owner can forbid time-sensitive notifications in the settings of the iPhone.

10. **Notification on the phone** (Phone): The phone shows the request once. When the request is answered anywhere or withdrawn, the notification is removed.

   Life remembers which requests were already notified, so a restart does not repeat them. That memory is written before the notification is sent. The price is that a request whose notification fails to leave the computer is not notified a second time; it stays visible in the app.

   If the owner edits the draft in the app, the old notification is removed too, because it shows the previous words. See [Private notifications](notification-privacy.md).

## Other paths

- **Request in the app** (Phone): Shows most requests once the rules check them (or after 10 minutes if the check cannot run); inline Face ID holds stay hidden.

   A hold delays only the notification. The owner who opens the app sees everything that waits.

   If the rules cannot run, for example because the agent service has stopped, the request appears after 10 minutes anyway, and its notification stays undecided. If the check of one request fails, that request is shown and checked again 15 minutes later.

- **Yesterday at each level** (Phone): Settings shows yesterday's real requests, and what each level would have done with them.

   Choosing a level from its name is a guess. So Life runs the same rules again on yesterday's stored decisions, once for each level, and shows which requests would have notified.

   It does not invent what it cannot know. After the first moment where a level would have decided differently, the rest of the day might have gone differently too, so the result is marked as approximate. If the stored facts no longer explain the real decision, no comparison is shown for that request.

Privacy and security: [Notifications](../../matters-and-plans/notifications.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
