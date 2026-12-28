---
title: Who is who
description: How does Life know that a number, a chat name, an address and a voice are one person?
---

Life checks four sources in a fixed order, and the first one that knows a name decides. The result is worked out when something is read. It is not written into old facts.

<!-- visual: who-is-who -->

## The order of trust

| Source | File | Written by |
| --- | --- | --- |
| Owner's word | `memory/corrections.jsonl` | The owner's answers and corrections |
| Directory | `truth/` | The owner, or Life on the owner's words |
| Contact card | `memory/people-contacts.jsonl` | Code, at night, only for cards the messages need |
| Model's guess | `memory/people-inferred.jsonl` | The model that reads the day, after a quote check |

The owner's word can also rule a person out. Life then tries the next source.

A guess is used from confidence 0.5. From 0.85, Life no longer asks about it. A guess never enters the directory.

## What joins two records

- Phones join when the last 9 digits are equal.
- Email addresses join when they are equal, ignoring capital letters.
- Any other account id must be equal, ignoring capital letters. A Telegram id never matches a phone number.
- A contact card also joins the directory by full name, or by first name and birthday together.

If a card's name points to one person and its number to another, it joins neither, and Life asks. A name shared by two people in the directory decides nothing.

## Same name, nothing shared

A guess below 0.85 can have the same full name as someone else. Life asks about the pair only if a fact or an open matter depends on it. A surer guess stays apart without a question. The answer only adds lines:

| Answer | Line in `corrections.jsonl` |
| --- | --- |
| Same person | `same-person`, from one record to the other |
| Different | `not-this-person`, for each number or id of the guess |

## Why old facts follow

A fact keeps the person it was filed under and the name or number it came from. Each read passes both through the current sources. The list of people is cached until one of these files changes, so the next read uses the correction.

This does not make a model read the conversations again. A page already written keeps its text until its next update.

## In the code

- `apps/server/src/memory/people/name-reading.ts`: the order of trust
- `apps/server/src/memory/people/who.ts`: joining records
- `apps/server/src/memory/people/read-people.ts`: reading facts with today's people
- `apps/server/src/memory/people/same-person.ts`: possible duplicates
- `apps/server/src/memory/people/contact-people.ts`: contact cards

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [People and organizations](../../memory/people-and-organizations.md#privacy-and-security).

More detail: [Who is who](../../reference/how-it-works/identity.md) and [Speaker recognition](../../reference/how-it-works/speakers.md).
