---
title: "Private notifications"
description: "Ordinary notifications send ids, not words; the phone fetches the text over an encrypted link. iPhone Live Activities send readable text."
---

Ordinary notifications send ids, not words; the phone fetches the text over an encrypted link. iPhone Live Activities send readable text.

A useful notification shows the real question or the whole draft. On both iPhone and Android, remote pushes pass through Apple or Google and usually Life's push relay.

So ordinary pushes carry no words: only the phone token, a type, a priority level and an id that means nothing outside the owner's computer. The phone connects to the computer over the encrypted link, fetches the request with that id, and writes the text locally. If the computer cannot be reached in time, a general text is shown.

There is one exception on iPhone: the Live Activity. For a question the owner asked by “Hey Life” or typed in the app, its current state passes the relay and Apple as readable text, including working agents' titles, steps and providers. Turning off Live Activities hides them on the iPhone, though updates may still leave the computer for a while.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Anotification-privacy).

## Steps

1. **Notification decided** (Computer): The rules allowed a request to notify. Answers, new calendar events and failures use the same path.

   This path starts after the decision to notify. It accepts only a fixed list of notification types. The format has no field for a title, a name or a text, so a mistake elsewhere in the code cannot put words into an ordinary notification. See [When a request notifies the owner](notification-timing.md).

2. **Number without meaning** (Computer): Turns the request's internal id into 16 characters, using a secret key that stays on the computer.

   The number is a keyed hash (HMAC-SHA-256, shortened to 16 hexadecimal characters). Without the key, nobody can calculate which request it stands for, or test a guess. The same request always gives the same number, so a newer notification can replace the older one, and the phone can remove it later.

3. **Notification delivery** (Voice server): Sends type, loudness and number to each registered phone, through the push relay or directly to Apple.

   Apple accepts notifications for an app only when they are signed with the app developer's key. A normal installation does not have that key, and therefore uses the relay. An installation that has its own key signs and sends directly.

   The answer is recorded without any words. For an answer in the conversation, a failed notification is tried again for up to a day. For a request, it is not repeated.

4. **Push relay** (Outside service): Checks the format, adds a fixed general text, signs with the app's key and forwards to Apple. It stores no notification.

   This service exists so that the signing key never has to be on a user's computer. It refuses every message that is not exactly in the allowed format or is larger than 4 KB. It allows 300 notifications an hour per phone and 3,000 per sender.

   It sees the phone's token, the type, the number and the loudness, and the internet address of the sending computer. Its log contains the type and the first 8 characters of the token. Only counters, and which Apple server accepted a token, are kept in memory until it restarts.

   Its proof of identity towards Apple is a signed token, renewed every 30 minutes.

5. **Apple's push service** (Outside service): Delivers the notification to the iPhone with a general text, such as “Life needs your answer”.

   Apple sees which app is notified, when, the type and the general text, which is the same for every user of Life. The notification carries a mark that asks iOS to let the app rewrite it before showing it.

6. **Notification extension** (Phone): iOS starts a small part of the Life app, which has a limited time to replace the general text.

   The extension runs without the app being open. It first checks which computer this phone is paired with, and marks the notification with that pairing. So buttons on an old notification cannot act on another computer that was paired later.

   If the phone is not paired, the general text is shown without any attempt to read. Exact alerts keep a general text too: they only say that something matched.

7. **Words from the computer** (Computer): Returns only the request that has this number, over the end-to-end encrypted link and with the phone's own access.

   The extension uses the same encrypted link as the app, with its own key. It sends the number and receives the request, or nothing if it was already answered. The same reading returns the number of requests waiting on the owner for the app icon.

   One attempt may take 20 seconds, because a new connection to a computer at home can be slow. If the connection breaks, the extension tries once more. See [Private connection](private-connection.md).

8. **Real words on the phone** (Phone): Shows the question, or the whole draft with its recipient, and adds the buttons that fit the request.

   A draft is never shortened by Life, because the owner may approve it from the notification. The notification remembers the version it showed. If the draft changed since, its Send button is refused.

   iOS stores the visible text with the notification until it is removed. For a draft to a chat, Life adds only ids and a digest to it, and reads the request again when the owner taps. See [Draft, approval and one send](approved-send.md).

9. **Removal after the answer** (Phone): When a request is answered elsewhere, a silent push with the same number removes its notification.

   The push again contains only numbers, up to 100 at once. iOS may delay silent pushes, so the app also removes old notifications whenever it reads the list of requests. If the removal cannot be sent, the computer tries again for up to a day.

## Other paths

- **Phone address** (Phone): Gives the voice server the address that Apple assigned to the app on this iPhone, called a push token.

   iOS gives the app a push token. The app uploads it to the owner's own voice server and confirms it again about every 6 hours. The voice server stores the 10 most recent ones, so that several phones can be notified. When Apple reports a token as invalid, for example after the app was removed, it is deleted.

- **General text** (Phone): If the computer is off, offline or too slow, the notification still appears: “Life needs your answer”.

   Nothing is lost, only the words are missing. The notification still carries the number, so a tap opens the right request once the computer can be reached. It carries no version of a draft, so nothing can be sent from it.

   The owner can replace these general texts. That wording is stored on the phone and applied there, so the relay and Apple never receive it.

- **Live Activity in plain text** (Voice server): The exception: the question, Life's current step and the first line of the answer pass the relay and Apple as readable text.

   iOS updates a Live Activity directly from the push. No part of the app runs in between that could fetch the words, so they have to be in the push. The owner of Life accepted this for their own questions.

   It contains the question, the latest step, the first line of the answer or the reason it ended, and up to three working agents with task title, step and provider. Each text is cut at 300 characters, an agent's title and step at 80, a provider's name at 40. Questions from Siri or from other apps are not included.

   Updates are sent on changes and every 5 minutes as a sign of life. After about 11 minutes without news, the phone says “No news from your computer”. Before each push, the voice server checks that the phone is still paired; if it cannot check, it sends nothing. Turning off Live Activities in iOS hides them on the iPhone, though updates may still leave the computer for a while.

Privacy and security: [Notifications](../../matters-and-plans/notifications.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
