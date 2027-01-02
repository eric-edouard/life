---
title: "Identity matching"
description: "Maps phone numbers, chat handles, email addresses and voices to one person using a fixed trust order, and scores closeness."
code:
  - apps/server/src/memory/episodes/episode-people.ts
  - apps/server/src/memory/identity/read-truth.ts
  - apps/server/src/memory/needs-owner/answer-owner-request.ts
  - apps/server/src/memory/needs-owner/owner-request-context.ts
  - apps/server/src/memory/needs-owner/owner-request-model.ts
  - apps/server/src/memory/owner-requests/requests-for-owner.ts
  - apps/server/src/memory/pages/pages.ts
  - apps/server/src/memory/people/closeness-writer.ts
  - apps/server/src/memory/people/closeness.ts
  - apps/server/src/memory/people/contact-people-writer.ts
  - apps/server/src/memory/people/contact-people.ts
  - apps/server/src/memory/people/name-reading.ts
  - apps/server/src/memory/people/network-identity.ts
  - apps/server/src/memory/people/person-units.ts
  - apps/server/src/memory/people/read-people.ts
  - apps/server/src/memory/people/same-person.ts
  - apps/server/src/memory/people/who.ts
  - apps/server/src/memory/refs/ref-kinds.ts
  - apps/server/src/records/closeness-line.ts
  - apps/server/src/records/contact-person.ts
  - apps/server/src/records/correction.ts
  - apps/server/src/records/inferred-person.ts
  - apps/server/src/sources/contacts/contacts.ts
  - apps/server/src/sources/whatsapp/whatsapp-lids.ts
  - prompts/memory-closeness.v*.md
  - prompts/memory-episodes.v*.md
---

Life resolves identifiers from different sources—phone numbers, WhatsApp IDs, email addresses, and voice speakers—to one person at read time, and scores closeness to decide who receives a person page.

Because merging two distinct people corrupts their pages, identity sources follow a strict priority order: the owner's corrections first, then the owner's directory, then copied contact cards, and AI model guesses last. When evidence conflicts, Life refuses to merge records automatically and asks the owner instead.

Identity is computed on read rather than baked into stored facts. A single correction from the owner updates every earlier fact immediately without reprocessing any conversation. To decide who gets a page, deterministic code counts contact days, a fast AI model assigns closeness levels from those counts and relations, and the owner can override any result.

## Steps

1. **Source identifier intake** (Computer): Accepts each sender or speaker identifier in its native format paired with the source name.

   The source determines what an identifier means: a string of digits is a phone number in iMessage, but an internal account ID in Telegram or Instagram.

   WhatsApp often masks phone numbers behind its own internal IDs. When the WhatsApp bridge knows the underlying phone number, Life uses it. Voice segments arrive with the speaker recognized by the voice server, or unnamed. See [Speaker identification](speakers.md).

2. **Model identity inference** (Computer): Infers unknown senders from the day's messages using a model, requiring a source quote for every guess.

   The model reviews the day's unknown names and numbers alongside the conversations where they appeared. It proposes a name or short description, a relation to the owner, and a confidence score from `0` to `1`, and may also link to someone Life already knows. Code checks each quote against the original messages and discards any guess whose quote is missing.

   At confidence `0.5` or higher, Life uses the guess. At `0.85` or higher, Life stops asking the owner to confirm it. Guesses below `0.5` are stored but link nothing. Model guesses are never written into the owner's directory. See [Fact extraction](facts.md).

3. **Trust priority order** (Computer): Resolves each identifier in a fixed four-tier order and records which tier provided the match.

   | Priority | Source | Notes |
   | --- | --- | --- |
   | 1 | Owner corrections | Supports negative rules (“this is not Person A”) and single-chat scope for ambiguous first names |
   | 2 | Owner directory | The owner's own list of people, numbers, and aliases; a name shared by two people decides nothing alone |
   | 3 | Contact cards | Outranks model guesses because the owner authored the contact |
   | 4 | Model guesses | Used only when no higher tier answers |

   The first tier that matches wins. When a negative owner correction excludes a person, lookup continues to the next tier. Because every result carries its provenance, high-certainty steps can refuse a guess or a shared name.

4. **Record linking** (Computer): Links contact cards to directory entries by number, address, or full name, and links guesses by their source handle.

   A contact card links to a directory entry when they share a phone number or email address, an exact full name, or both first name and birthday. A card with only a nickname never links to someone whose known numbers differ.

   If a card's name points to one person while its number points to another, Life links neither and asks the owner; until then, each number in the directory continues resolving to its own person. Records are never merged or rewritten—Life only records which record reads as which, so any link can be undone later.

5. **Duplicate detection** (Computer): Flags pairs that share a full name without a shared identifier, without merging them automatically.

   Because two people can share a name, a matching full name is only a hint. A pair becomes a candidate when an unconfirmed guessed person (at any active confidence, including `0.85` or above) or an unlinked contact card has the same full name as another known person and no shared identifier. Matching only a first name is not enough. Candidates also include cases where an owner correction already linked that name to another person.

   Organizations and pairs the owner has already judged are excluded. The candidate list is computed on demand when owner requests are read and is not persisted.

6. **Owner question context** (Computer): Attaches the network, number, display name, and latest message so the owner can tell who the person is.

   Life looks up the newest one-to-one chat with the person and includes its latest message truncated to 120 characters, falling back to the person's newest group message if no direct chat exists. Network-internal IDs are omitted. When the network supports a deep link to the chat, the question includes it.

7. **Owner confirmation** (Owner): Asks **Same person** or **Different** once per duplicate-name pair, alongside distinguishing evidence.

   Identity questions cover duplicate-name pairs, ambiguous contact cards, unclear names, and unconfirmed guesses. Duplicate-name pairs are asked even when no open matter or stored fact depends on them, and undated duplicate questions sort below dated requests.

   Ordinary guess questions are narrower: Life asks only while an open matter depends on that person, and otherwise uses the guess silently. The owner can confirm, name someone else, or choose **I don't care**, after which Life never asks about that guess again.

8. **Stored correction** (Local storage): Appends the owner's answer as a correction line that takes effect on past and future reads.

   Choosing **Same person** aliases one record to the other. Choosing **Different** stores a negative rule for each number and address on the guess, blocking future matches and closing the question. No message, fact, or contact card is rewritten, and the owner can state the same corrections directly in conversation without waiting for a prompt.

## Other paths

- **Identifier normalization** (Computer): Lowercases email addresses, compares phone numbers by their last 9 digits, and matches other account IDs verbatim.

  Comparing the last 9 digits handles country codes, leading zeros, and spacing differences; numbers shorter than 9 digits match exactly as written. Phone numbers and email addresses are stored separately from other IDs so an Instagram account ID can never collide with a phone number.

- **Contact card sync** (Local storage): Copies a contact card nightly only when one of its numbers or addresses appeared in messages from an unnamed or guessed sender.

  Life reads Mac Contacts and, when Gmail is enabled, Google Contacts without copying the full address book. Each copied card keeps the name, phone numbers, email addresses, and birthday, and persists even if the owner later deletes the card. Two cards sharing a name and a number collapse into one person.

- **Contact day counting** (Computer): Counts days with calls, recordings, chats, and emails per person over up to 3 years using deterministic code.

  Each day with a recorded conversation or answered call scores `2`, a two-way chat or email exchange scores `1`, and one-way messages score `0.3`. Group chats and mailing lists are excluded.

  Life tracks two exponentially decayed totals: one with a 30-day half-life for current closeness, and one with a 365-day half-life for long-term closeness. Prior judgments never feed back into the counts, preventing self-reinforcing scores.

- **Closeness classification** (Computer): Assigns private and work closeness levels nightly with a fast model; the owner can override either level.

  The four levels are *among the closest*, *regular contact*, *acquaintance*, and *formerly close*. The model evaluates the contact counts alongside the person's relation (such as “sister”), weighing owner-written relations above raw counts so family stays close even during quiet years.

  A person is reclassified only when their rounded counts change meaningfully. If any source is unreadable that night, classification is skipped entirely and previous levels remain so nobody appears artificially distant.

- **Page eligibility** (Computer): Grants a person page when either private or work closeness is close, regular, or formerly close, excluding acquaintances and companies.

  People in the owner's directory receive a page until classified, and formerly close people keep their pages as history. Facts about everyone else remain in memory and stay searchable. See [Page and situation generation](pages.md).

## Next steps

- [People and organizations](../../memory/people-and-organizations.md#privacy-and-security): privacy and security details for identity matching and contacts
- [How it works](../how-it-works.md): overview of every subsystem in Life
