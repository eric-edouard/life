---
title: "How Life keeps a matter true"
description: "Records what is open for the owner, from the words that prove it, and corrects it until it ends."
---

Records what is open for the owner, from the words that prove it, and corrects it until it ends.

A matter is one outcome that can be recognised as finished: a deposit paid, a repair done, a reply given. It holds the reason Life follows it, its next steps, its people, and what it waits for. The owner sees it with the messages and recordings it rests on.

The main problem is that a model can misread a message, or read it before the end of the story is known. So the model only proposes. Code checks each proposal against the original words, and one part of the program writes it. Later, matters are compared with finished episodes during the day and looked at again at night.

The owner's word counts more than any reading by Life. A matter about money, legal affairs, health or a promise cannot be dropped by Life without evidence. Limits remain: code can confirm that a quote exists, not that the model understood it.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Amatters).

## Steps

1. **New words to read** (Computer): Collects new messages, emails and recordings, with the open matters they may concern.

   Code chooses when something is read and which open matters are shown beside it. The next step decides what the words mean.

   Messages and recordings are read soon after they arrive, often before the outcome is known. The comparison with episodes exists for this reason. See [How Life decides what to do](attention.md).

2. **Proposed change** (Outside service): A model without tools proposes to open, change or close a matter, with exact quotes from the sources.

   The model runs at the AI provider the owner chose. Each proposal names 1 to 6 sources and copies the words it rests on. It must also say what can move the matter forward: a step for the owner, or something to wait for.

   The model cannot write anything itself. It returns text, and code decides what to do with it. See [How Life decides what to do](attention.md).

3. **Check of the evidence** (Computer): Searches for each quote in the source itself, and refuses amounts or references the source does not contain.

   Code reads the cited source and searches it for the quote. At least one source must be original: someone's words, or a record such as a payment. A summary written by Life is not enough on its own.

   A number of 3 digits or more, such as an amount, a year or a reference, must appear in the sources or already be in the matter. Shorter numbers, such as “two weeks”, are left to the model.

   Refused parts go back to the model once, with the cause. Accepted parts continue.

4. **Check of protected matters** (Computer): Refuses to drop a matter about money, legal affairs, health or a promise without evidence.

   A matter that was never judged is protected too. Life cannot drop a protected matter, close it as quiet, remove its last step, or give it a less serious reason just because it seems old.

   The change needs the owner's word, or an original line other than the one that opened the matter. A to-do item the owner ticked or removed also counts. With evidence that it is done, the matter can close as done.

   The check uses the matter as it was before the whole set of changes. A set cannot first lower the reason and then drop the matter.

5. **Single writer** (Computer): Writes accepted changes together, unless the matter changed after it was read.

   All changes go through the same code. They are first tried on a copy. If the matter changed while the model was reading, for example because the owner answered, the write is refused and the material is read again.

   Each change records who made it: the owner, a model or code. A field set by the owner stays as set until the owner changes it. After the owner reopens a matter, only evidence newer than the reopening can close it.

6. **Log of changes** (Stored on your computer): Stores every change to every matter in order. A line is added, never edited.

   The log on the computer is the original record. It holds each opening, step, correction, owner control and ending, with its sources. The current state of a matter is calculated from these lines, so a wrong change is corrected by another line and the history stays readable.

7. **Current matters** (Stored on your computer): Holds the current state of each matter, calculated from the log. It can be deleted and built again.

   The app and the agents read this database, because reading the whole log each time would be slow. It normally adds only the log's new lines.

   It is rebuilt completely when it is damaged, when its format changes, or when the owner deletes something a matter cites. After a deletion, changes that rest on the deleted words no longer count. See [Deletion and correction](deletion.md).

8. **Waiting for an event** (Computer): Compares new messages, payments and other events with what each matter waits for, without a model.

   A matter can wait for a message from a person, a payment within a range, or a date. Code checks this about once a minute.

   A precise match, such as a payment between two amounts, can close the matter directly, and one payment settles only one matter. Any other match only informs the agent: who, when and where, not the words.

   Messages that arrived while Life was disconnected are checked afterwards. See [How an agent works and waits](agent-work.md).

9. **Matter closed** (Stored on your computer): Stores the matter as done or dropped. The owner can reopen it.

   A matter closes on evidence that it is done, on the owner's word, or when its last step to do ends. If all steps were dropped, the matter counts as dropped.

   Ticking the linked item in the to-do list ends its step. A closed matter keeps its history and sources. See [The to-do list](to-do-list.md).

## Other paths

- **Comparison with episodes** (Computer): Compares open matters with newly finished episodes, about every half hour, and names those no longer correct.

   An episode tells a whole exchange, including how it ended. One call to a fast model compares up to 20 matters with the new episodes and names each matter that has a line no longer true.

   A named matter is not changed here. It is looked at again against the original words, because an episode is written by Life and is never accepted as evidence. This look can correct an existing matter, but cannot open a new one.

   During the day the comparison is skipped when the last nightly run did not succeed, the subscription's reserve is reached, or the provider cannot be reached. Unfinished comparisons are done in the next pass. See [From a day to cited facts](facts.md).

- **Nightly review** (Computer): Looks again at matters whose date has come, and closes those that have been quiet for 7 days.

   The review can start from 05:00, with up to 3 attempts a day. It judges single steps left open and matters whose next look is due. Code also closes matters that rest only on mail the owner moved to junk or trash.

   A matter closes as quiet when it has no step to do, waits for nothing, and had no news for 7 days. This does not apply when it is protected, put off with Later, or handled by the owner.

   A matter judged unimportant for the first time cannot be dropped in the same look. Only a later look can drop it.

- **The owner's controls** (You): Lets the owner handle a matter, put it off with Later, correct a step, drop it, or reopen it.

   “I'm handling it” stops Life from starting work or notifying on that matter. Its agent then starts only on the owner's own words or answer. Writing in the draft's chat, or editing a draft by hand, has the same effect. “Let Life handle it” gives the matter back; time alone never does.

   “Later” takes a matter off the list until the chosen time. Without a time, it comes back when something changes, such as new evidence or an earlier deadline.

- **Probably finished** (Stored on your computer): Holds a matter that seems finished without direct evidence, and looks at it again later.

   An indirect clue is not enough to close a matter. Life holds it quietly and looks for better evidence.

   The owner is asked only when the matter is about money, legal affairs, health or a promise, and nothing else can settle it.

Privacy and security: [Matters](../../matters-and-plans/matters.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
