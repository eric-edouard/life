---
title: "Reading past months"
description: "Reads the owner's older messages and imported archives a week at a time, the newest month first, within the limits the owner set."
---

Reads the owner's older messages and imported archives a week at a time, the newest month first, within the limits the owner set.

Life is more useful when it knows what happened before it was installed. The owner chooses how far back it reads. Until then, nothing older is read for facts beyond the usual last 7 days.

Years of messages can use a large part of an AI subscription, and take days. Life therefore shows an estimate before the choice, reads one week at a time, and stops when a limit is reached. Today's news always comes first: older material is read only after the last nightly run succeeded.

The newest month is read first, because it is the most useful one. An interrupted week continues where it stopped, and nothing already read is paid for twice.

Exports from ChatGPT, Claude, WhatsApp and Instagram can be added too. They remain on the owner's computer as separate copies. Older facts come from an import only for the period the owner has chosen.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Ahistory).

## Steps

1. **Choice of how far back** (You): The owner chooses 3 months, a year, everything, or nothing older. Setup suggests a year. No choice means no reading.

   This choice is also the approval to use the AI provider for it. “Everything” is offered only if a source can say when its oldest item was written.

   The owner can choose an earlier date later. The weeks already read are kept.

2. **Estimate** (Computer): Counts the messages, recordings, emails and other items in the period and calculates the hours, and the price if there is one.

   Each kind of item has a fixed average, for example 600 tokens for a message and 9,000 for a recorded conversation. A token is a piece of a word, the unit in which AI use is measured. Life assumes 2 million tokens an hour.

   A price is shown only if the provider charges for each use. With a subscription, the text says that it is included. The result is a rough estimate, and it does not price what the model writes back.

3. **Check of the limits** (Computer): Before each part of the work, checks the monthly amount and the subscription. Pauses when more than 75% of the allowance is used.

   The 75% is a default the owner can change. It leaves a reserve for the owner's own use of the same subscription. A monthly amount in dollars applies only if the owner sets one.

   If the provider does not say how much is used, Life does only one part of the work and then waits for the next half hour. A pause loses nothing. The owner can also choose a separate AI provider for the past. See [AI accounts and models](ai-models.md).

4. **Choice of the week** (Computer): Takes the next unread week, the newest month first. Works for up to 20 minutes in each half hour.

   The period ends 7 days before today, because the daily work already covers the last days. Inside a month, the oldest week comes first, so that events are read in their order.

   A week that fails 3 times is skipped and shown as skipped. One damaged week therefore does not block years of others.

5. **Material of the week** (Computer): Cuts the week into days and makes it searchable. Chat voice notes follow the Speech to text setting and can use the cloud.

   The owner may have been in another country. Life finds the time zone of each past day from sent emails and photos. A day whose zone cannot be determined is left out, so that nothing is filed under a guessed date.

   Photos and files are only mentioned by name here. Voice recordings of the voice server are not collected again.

6. **Episodes and facts** (Outside service): Reads the week with the same steps and the same quote check as a normal day.

   There is no separate, cheaper method for old material, so a fact from last year is as reliable as one from today. With a subscription, only one model call runs at a time, and the memory is free for other work between two calls. See [From a day to cited facts](facts.md).

7. **Conversation summaries** (Outside service): When all weeks are read, writes short summaries of the older conversations, so that they can be found by topic.

   This comes last because a summary needs the whole conversation. The same limits apply. Pages about people take in the older facts during the nightly runs. See [Pages and situations](pages.md).

## Other paths

- **Export file** (You): The owner downloads an archive from another service and gives it to Life. Nothing is fetched from that service.

   ChatGPT and Claude exports are added in Life's window on a Mac: the downloaded file or its folder. WhatsApp's “Export chat” gives a text file, and Instagram gives a folder in the format JSON. All four can also be added with a command, and WhatsApp text files in the setup page on Windows.

   A file from outside is not trusted. Life unpacks only the conversation files, and refuses links, paths outside the folder and archives that would become abnormally large.

- **Selection of assistant chats** (Outside service): A fast model reads the title and the owner's first 3,000 characters, and decides if a conversation is about the owner's life.

   Many conversations with an assistant are about code or general questions and say nothing about the owner. Reading all of them for facts would cost much and add noise. The assistant's own answers are not given to the model. If the model is unsure, the conversation is kept.

   A preview first shows how many conversations are new and how many model calls are needed. Ten conversations are judged in each call. A conversation that is not kept gives no facts, but search can still find it. If the owner stops the import, “Continue” judges only the rest.

- **WhatsApp and Instagram** (Stored on your computer): Adds exported messages to the archive of the same network, and leaves out those it already has when the match is certain.

   A WhatsApp file does not say whether 03/04 is in March or April. Life looks for a number above 12 in the file, and otherwise reads the day first. If it is not sure that two messages are the same, it keeps both.

   For Instagram, Life finds the matching chat by its identifier, or by three messages sent at the same moments. A message within 2 seconds and with the same words counts as already known. See [Deletion and correction](deletion.md).

- **Unknown file format** (You): If Life cannot read an export, it can prepare an email to its developer that describes the structure without any content.

   Services change their formats without notice. The description contains patterns of file names, names of fields and counts, and no message. It is offered once as a draft, and leaves the computer only if the owner sends it. It needs a connected email account.

   An export that Life recognizes but cannot read is kept, and is tried again after an update. Any other unreadable file is refused and not kept. See [Updates without losing data](updates.md).

Privacy and security: [History and imports](../../sources/history-and-imports.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
