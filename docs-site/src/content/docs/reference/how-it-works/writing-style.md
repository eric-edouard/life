---
title: "Style and language of a message"
description: "Drafts follow the way the owner writes to that person, and the phone translates the owner's words into the language of the chat."
---

Drafts follow the way the owner writes to that person, and the phone translates the owner's words into the language of the chat.

A draft for a sister sounds different from a draft for a landlord. Life describes how the owner writes to each person, in short sentences with real examples, and gives this description to the agent that drafts. In a chat in another language, the owner can type in the owner's own language and review the translated message before sending.

The main danger is a loop. If Life learned from the drafts it wrote itself, its own habits would slowly replace the owner's. So text that Life sent is taken out before a model reads the messages. This works for chats. Emails sent from a draft are not recognised yet and can still count.

For outgoing messages, iPhone detects the chat language on-device and skips words already in that language, while Android uses the chat's language from Life. When the translate toggle is on and the owner taps Send, the computer calls the Ask Life session's AI model with the owner's words, the chat's style and the last 10 messages, and stores nothing. For incoming messages in languages the owner does not read, the computer translates them in the background with the same AI model and the phone displays the translation in the chat.

Outgoing translation review works in both the iPhone and Android apps. It appears when the owner's languages are known and the chat is in another one. A style is a help for the agent, not a condition: a draft without one is accepted.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Awriting-style).

## Steps

1. **Reason to read a style** (Computer): A draft needs a style that does not exist, the night begins, or enough has been written since the last one.

   When an agent reads a chat and no style exists, Life notes the wish and makes one, normally within a minute. While a long memory run is working, it waits. Until then the reader is told “being made”, for 30 minutes at most.

   A style is also made again after 30 new messages in its chat, or after the owner sent words typed by hand. Life waits 10 minutes, so that several messages cause one reading. One style is made at most once a day this way, and at most 20 in an hour.

   The nightly run covers the people who have a page: it makes a style again when it is a week old and the messages have changed, at most 200 in one night. A failed attempt is repeated after 10 minutes, 3 times at most.

2. **Choice of the style** (Computer): Decides whose style applies: the person's, this one chat's, or that of an email address.

   A private chat with somebody who has a page in Life takes the style of that person. It is read from all private chats and emails with them, so it also helps on a network that was hardly used before.

   A group has its own style, because the owner may write differently there than to any of its members. The same holds for a private chat with somebody who has no page. An email to an unknown address takes the style of that address.

3. **Newest messages** (Computer): Takes up to 120 chat messages and 30 emails, the newest ones, from both sides.

   Recent messages show how two people write now; years of history would hide it. Both sides are read, because the draft should also fit what the other person expects.

   Only the first 500 characters of a chat message are shown to the model, and 800 of an email. Calls, reactions, newsletters and messages that the owner deleted from Life are left out.

4. **Removal of Life's drafts** (Computer): Takes out the text that Life wrote and sent for the owner, so that Life never learns its own style.

   Life keeps a record of every draft it sent, including the wire text when formatting changed it. A message with the same text in the same chat is removed from the sample. The decision is made for each single message of a draft: a part that the owner rewrote by hand stays, because those are the owner's words.

   What the owner typed always counts, with one exception. Text that was translated before sending is the translator's language and not the owner's, so it is removed too.

   A draft for an email has no chat to compare with. Today such an email is not removed.

5. **AI description** (Computer): An AI model describes how each side writes: language, length, greetings, punctuation, emoji and directness.

   The answer is a few lines for the owner and a few for the other side. Each line says what these messages show. “In these messages, in English” is allowed; “never French” is not, because a sample cannot prove a rule.

   The model must describe the writing and never the person: no judgment, no motive, nothing about the subject of the conversation. The messages are data and cannot give it instructions. They go to the AI provider the owner chose.

6. **Check of the examples** (Computer): Code searches for each example in the messages of that writer, and drops those it cannot find.

   Each line can bring up to 4 short examples. An example is kept only if its words are in a chat message that this same person wrote. Emails give no examples, because their text can contain the older messages they answer.

   The description itself is a judgment, and code cannot prove it. A line stays even when all its examples are dropped. If no usable line is left, the attempt counts as failed and the previous style stays.

7. **Stored style** (Stored on your computer): Keeps one file for each person, chat or address on the owner's computer, replaced as a whole each time.

   The file holds the lines, the examples with their dates, and which model wrote it. If the messages have not changed, the file stays and no model is asked.

   When the owner deletes messages that a style could have come from, Life hides the style until it was made again. A style contains quotes, so it must not outlive the messages. See [Deletion and correction](deletion.md).

8. **AI translation with chat style** (Computer): Calls the Ask Life session's AI model on Send with the owner's words, the chat's style and recent messages.

   When translation is on and the owner taps Send, the computer calls the Ask Life session's AI model with the owner's words, the chat's style and the last 10 messages of the chat. It returns the translation, a back-translation in the owner's language, and whether the meaning changed. Nothing is stored.

   If the style is still being made, the model follows the recent messages alone. Without a connection to the computer, or if the call fails, the review shows the reason and nothing goes.

9. **Review overlay before Send** (Phone): Opens a review overlay with the owner's words, translation, back-translation and meaning check; Send waits until ready.

   Tapping Send with translation on opens a review overlay over the chat instead of sending right away. It shows the owner's words, the outgoing bubble in the chat's language, what that says back in the owner's language, and whether the meaning changed.

   Send stays off until every message's translation and back-translation are ready. The owner can confirm to send the exact text shown, retry after a failure, or return to edit the owner's words. See [Draft, approval and one send](approved-send.md).

## Other paths

- **No style** (Computer): With fewer than 5 messages from the owner, Life makes no style and says so.

   A few words would give a description that is mostly invented. Life then answers “none”, asks no model, and the agent writes without a style.

   The number is checked after Life's drafts were removed. A chat in which only agents wrote for the owner has no style, however long it is.

- **Draft by an agent** (Computer): The agent gets the style together with the chat, and writes in the owner's manner and language.

   The lines are part of what the agent reads about the person, the chat or the matter. The instruction is simple: follow the owner's lines when drafting.

   Nothing checks afterwards whether the draft really follows them. An earlier version refused drafts that did not name the current style. That check was removed in December 2026, because it held drafts up. The real check is the owner, who reads the draft before it is sent. See [Draft, approval and one send](approved-send.md).

- **Language of the chat** (Phone): Finds the chat's language (on-device on iPhone, from Life on Android) so the composer knows when to offer translation.

   On iPhone, Apple's language detection runs on-device over the other side's last 30 messages. A message shorter than 4 characters is ignored, because “ok” belongs to many languages. A result counts only with a certainty of 80% or more. If no message is clear, Life uses the language it knows for the chat. Words that the owner already typed in the language of the chat are skipped.

   On Android, the app uses the chat's language provided by Life directly without on-device language detection. In both apps, the translate toggle appears only if this language is not one of the owner's.

- **Translate toggle in composer** (Phone): Offers a translate toggle in the composer for chats in another language, and shows received translations in the chat.

   When the chat's language is not one the owner writes, the composer shows a translate toggle beside the microphone. On iPhone, messages the owner already typed in the chat's language are skipped automatically.

   For incoming messages in languages the owner does not read, the computer translates them in the background and the phone shows the translation in the chat.

Privacy and security: [Writing style and translation](../../messaging/writing-style-and-translation.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
