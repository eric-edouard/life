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

Maps phone numbers, chat handles, email addresses and voices to one person using a fixed trust order, and scores closeness.

Life maps identifiers from different sources (phone numbers, WhatsApp ids, email addresses, voice speakers) to a single person at read time, and scores closeness to decide which people get a page.

Because merging two different people corrupts their pages, identity sources follow a strict priority order: the owner's corrections first, then the owner's directory, then copied contact cards, and AI model guesses last. When evidence conflicts, Life does not merge the records and asks the owner.

Identity is resolved on read rather than written into stored facts. A single correction by the owner immediately updates all earlier facts without reprocessing conversations.

To decide who receives a person page, code counts contact days, an AI model assigns closeness levels from those counts and relations, and the owner can override the result.

## Steps

1. **Source identifier intake** (Computer): Receives each sender or speaker identifier as formatted by its source, paired with the source name.

   The source matters: a row of digits is a phone number in iMessage, but only an internal account number in Telegram or Instagram.

   WhatsApp often hides the phone number behind an id of its own. The WhatsApp bridge knows which phone belongs to many of these ids, and Life then uses the phone. A voice arrives with the person that the voice server recognised, or without a name. See [Speaker identification](speakers.md).

2. **Model identity inference** (Computer): Infers unknown senders from the day's messages with a model, requiring a source quote for each guess.

   The model sees the unknown names and numbers of the day with the conversations they appeared in. It gives a name or a short description, the relation to the owner and a confidence from 0 to 1. It may also name somebody Life already knows. Code looks for each quote in the original messages and drops a guess without one.

   From a confidence of 0.5, Life uses the guess. From 0.85, it also stops asking the owner about it. A weaker guess is stored but connects nothing. A guess is never written into the owner's own directory of people. See [Fact extraction](facts.md).

3. **Trust priority order** (Computer): Resolves identity in fixed order: owner corrections, owner directory, contact cards, then model guesses.

   The first of these that knows the name or number gives the answer. The owner's word can also be negative: “this is not Person A” excludes Person A, and the search goes on with the next source. It can be limited to one conversation, for a first name that means somebody else there.

   The directory is the owner's own list of people, with their numbers and other names. If two people in it share a name, this name alone decides nothing. A contact card stands above any guess, because the owner wrote it.

   The result also says where it came from. A step that needs certainty can therefore refuse a guess or a shared name.

4. **Record linking** (Computer): Links contact cards to directory entries by number, address or full name, and guesses by their source handle.

   A contact card joins somebody in the directory by a common number or address, by the full name, or by the same first name and birthday together. A card with only a nickname joins nobody whose known numbers are different.

   If the name on a card says one person and its number says another, the card joins neither. Life asks the owner. Until then, each number that the directory knows still leads to its own person.

   The records themselves are not merged or changed. Life only notes which one to read as which, so that a wrong connection can be corrected later.

5. **Duplicate detection** (Computer): Flags two records with the same full name and no shared number without merging them automatically.

   Two people can have the same name, so a name is only a hint. A pair is a candidate when an unconfirmed guessed person (at any confidence in use, including 0.85 or above) or an unfolded contact card has the same full name as somebody else Life knows, with no shared identifier. An equal first name is not enough. It also counts when the owner's word already connected that name to another person.

   Organizations are left out. A pair that the owner already judged is never proposed again. The list is worked out when the owner's requests are read and is not stored.

6. **Owner question context** (Computer): Attaches the network, number, display name and latest message so the owner can identify the person.

   A name alone is rarely enough to confirm an identity. Life looks for the newest one-to-one chat with the person and shows its last message in one line of at most 120 characters. If there is none, it uses the newest message this person wrote in a group.

   An id that only the network understands is not shown. If the network has a link that opens the chat, the question carries it.

7. **Owner confirmation** (You): Asks the owner “Same person” or “Different” once per duplicate-name pair, with distinguishing evidence.

   There are several questions of this kind: whether two records are one person, whom an unclear contact card belongs to, who is meant by a name, and whether a guess is right. Duplicate-name pairs are asked even when no open matter or stored fact depends on them, and undated duplicate questions sort below dated requests.

   A question about an ordinary guess is more limited: Life asks it only while an open matter depends on this person, and otherwise uses the guess without asking. The owner can answer yes, name somebody else, or choose “I don't care”, and is then not asked about this guess again.

8. **Stored correction** (Stored on your computer): Appends the owner's answer as a correction line that applies to past and future reads.

   “Same person” lets one record read as the other. “Different” is stored for each number and address of the guess: this number is not that person. This excludes the connection in future and also stops the question.

   No message, fact or contact card is rewritten. The owner can say the same things in a conversation with Life, without waiting for a question.

## Other paths

- **Identifier normalization** (Computer): Normalizes email addresses to lowercase and compares phones by their last 9 digits; other account ids match exactly.

   The same phone can be written with a country code, with a zero or with spaces. The last 9 digits are equal in most of these forms. A number with fewer digits is compared exactly as it is written.

   Phones and mail addresses are kept in a separate list from all other ids. An Instagram account number can therefore never match a phone, even if the digits are the same.

- **Contact card sync** (Stored on your computer): Copies a contact card nightly only when one of its numbers or addresses appeared in the owner's messages.

   Life reads the contacts of the Mac and, when Gmail is on, Google Contacts. It does not copy the whole address book: a card is added when a message came from somebody Life cannot name, or whom it only guessed.

   The copy keeps the name, the numbers and addresses, and the birthday. If the owner later deletes the card, Life still knows the person. Two cards with the same name and a common number become one person.

- **Contact day counting** (Computer): Counts days of calls, recordings, chats and emails with each person over up to 3 years.

   A day with a conversation in a recording or an answered call counts 2. A chat or a mail exchange in both directions adds 1; messages in one direction only add 0.3. Group chats and mailing lists do not count.

   Life keeps two totals. In one, a day loses half its weight every 30 days: it shows who is close now. In the other, this takes 365 days: it shows who was close over the years.

   Code does this without an AI model. An earlier judgment never enters the counts, so a person cannot become closer only because Life already said so.

- **Closeness classification** (Computer): Assigns private and work closeness levels nightly with a fast model; the owner can override them.

   The levels are: among the closest, regular contact, acquaintance, or formerly close. The model sees the counts and the relation, for example “sister”. It weighs a relation written by the owner more than the counts, because a sister stays family even in a quiet year.

   A person is judged again only when the rounded counts have clearly changed. If one source cannot be read that night, nobody is judged, because everybody in that source would look distant. The earlier levels stay.

- **Page eligibility** (Computer): Grants a page when either closeness level is close, regular or formerly close; excludes acquaintances and companies.

   People in the owner's directory have a page until they are judged. A person who was close keeps the page as history.

   The facts about everybody else are not lost. They remain in memory, where a search finds them. See [Page and situation generation](pages.md).

Privacy and security: [People and organizations](../../memory/people-and-organizations.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
