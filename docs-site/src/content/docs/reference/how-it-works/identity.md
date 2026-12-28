---
title: "Who is who"
description: "How Life decides that a number, a chat name, a mail address and a voice belong to one person, and who is close to the owner."
---

How Life decides that a number, a chat name, a mail address and a voice belong to one person, and who is close to the owner.

One person can appear as a phone number in iMessage, a hidden id in WhatsApp, a mail address and a voice in a recording. Life connects them, so that a question about this person finds everything.

A wrong connection is worse than a missing one: it would put one person's words on another person's page. So the sources of an identity have a fixed order, in which the owner's word is first and a guess by an AI model is last. When the evidence contradicts itself, Life connects nothing and asks.

An identity is not written into old facts. It is worked out each time something is read. One correction by the owner therefore changes all earlier facts at once, without reading the conversations again.

Life also judges how close each person is to the owner, because only some people get a page. Code counts the contact, an AI model judges the counts, and the owner can overrule it.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Aidentity).

## Steps

1. **Name, number or voice** (Computer): Each sender or speaker arrives as its source writes it, together with the name of that source.

   The source matters: a row of digits is a phone number in iMessage, but only an internal account number in Telegram or Instagram.

   WhatsApp often hides the phone number behind an id of its own. The WhatsApp bridge knows which phone belongs to many of these ids, and Life then uses the phone. A voice arrives with the person that the voice server recognised, or without a name. See [Speaker recognition](speakers.md).

2. **Guess by an AI model** (Computer): For an unknown sender, a model reads the day's messages and says who it may be. It must quote the words that say so.

   The model sees the unknown names and numbers of the day with the conversations they appeared in. It gives a name or a short description, the relation to the owner and a confidence from 0 to 1. It may also name somebody Life already knows. Code looks for each quote in the original messages and drops a guess without one.

   From a confidence of 0.5, Life uses the guess. From 0.85, it also stops asking the owner about it. A weaker guess is stored but connects nothing. A guess is never written into the owner's own directory of people. See [From a day to cited facts](facts.md).

3. **Fixed order of trust** (Computer): The owner's word decides first, then the owner's directory, then a contact card, and only then a model's guess.

   The first of these that knows the name or number gives the answer. The owner's word can also be negative: “this is not Tom” excludes Tom, and the search goes on with the next source. It can be limited to one conversation, for a first name that means somebody else there.

   The directory is the owner's own list of people, with their numbers and other names. If two people in it share a name, this name alone decides nothing. A contact card stands above any guess, because the owner wrote it.

   The result also says where it came from. A step that needs certainty can therefore refuse a guess or a shared name.

4. **Records joined into one person** (Computer): A card joins a directory entry by number, address or full name. A guess joins by the number, address or chat name it was made for.

   A contact card joins somebody in the directory by a common number or address, by the full name, or by the same first name and birthday together. A card with only a nickname joins nobody whose known numbers are different.

   If the name on a card says one person and its number says another, the card joins neither. Life asks the owner. Until then, each number that the directory knows still leads to its own person.

   The records themselves are not merged or changed. Life only notes which one to read as which, so that a wrong connection can be corrected later.

5. **Possible duplicate** (Computer): Finds two records with the same full name and no common number. Life does not join them by itself.

   Two people can have the same name, so a name is only a hint. A pair is a candidate when a guessed person has the same full name as somebody else Life knows. A guess with a confidence of 0.85 or more is not a candidate: it stays a separate person, without a question. An equal first name is not enough. It also counts when the owner's word already connected that name to another person.

   Organizations are left out. A pair that the owner already judged is never proposed again. The list is worked out when the owner's requests are read and is not stored.

6. **Evidence for the question** (Computer): Adds the network, the number, the name shown there and the newest message, so the owner can recognise the person.

   “Is this Tom?” is hard to answer without seeing where Tom wrote. Life looks for the newest one-to-one chat with the person and shows its last message in one line of at most 120 characters. If there is none, it uses the newest message this person wrote in a group.

   An id that only the network understands is not shown. If the network has a link that opens the chat, the question carries it.

7. **Question to the owner** (You): The owner chooses “Same person” or “Different”. Life asks only if an open matter or a stored fact depends on it.

   There are several questions of this kind: whether two records are one person, whom an unclear contact card belongs to, who is meant by a name, and whether a guess is right.

   A question about a guess is the most limited. Life asks it only while an open matter depends on this person. Otherwise it uses the guess without asking. The owner can answer yes, name somebody else, or choose “I don't care”, and is then not asked about this guess again.

8. **Stored answer** (Stored on your computer): The answer is one added line in the owner's corrections. It applies to old and new messages from the next reading on.

   “Same person” lets one record read as the other. “Different” is stored for each number and address of the guess: this number is not that person. This excludes the connection in future and also stops the question.

   No message, fact or contact card is rewritten. The owner can say the same things in a conversation with Life, without waiting for a question.

## Other paths

- **Comparison of numbers** (Computer): Compares mail addresses without capital letters and phones by their last 9 digits. Other account ids must match exactly.

   The same phone can be written with a country code, with a zero or with spaces. The last 9 digits are equal in most of these forms. A number with fewer digits is compared exactly as it is written.

   Phones and mail addresses are kept in a separate list from all other ids. An Instagram account number can therefore never match a phone, even if the digits are the same.

- **Copied contact cards** (Stored on your computer): Each night, copies a contact card only if one of its numbers or addresses appeared in the owner's messages.

   Life reads the contacts of the Mac and, when Gmail is on, Google Contacts. It does not copy the whole address book: a card is added when a message came from somebody Life cannot name, or whom it only guessed.

   The copy keeps the name, the numbers and addresses, and the birthday. If the owner later deletes the card, Life still knows the person. Two cards with the same name and a common number become one person.

- **Counted contact** (Computer): Counts the days on which the owner and a person spoke or wrote to each other, over up to 3 years.

   A day with a conversation in a recording or an answered call counts 2. A chat or a mail exchange in both directions adds 1; messages in one direction only add 0.3. Group chats and mailing lists do not count.

   Life keeps two totals. In one, a day loses half its weight every 30 days: it shows who is close now. In the other, this takes 365 days: it shows who was close over the years.

   Code does this without an AI model. An earlier judgment never enters the counts, so a person cannot become closer only because Life already said so.

- **Judgment of closeness** (Computer): At night, a fast AI model gives each person two levels, one for private life and one for work. The owner can overrule it.

   The levels are: among the closest, regular contact, acquaintance, or formerly close. The model sees the counts and the relation, for example “sister”. It weighs a relation written by the owner more than the counts, because a sister stays family even in a quiet year.

   A person is judged again only when the rounded counts have clearly changed. If one source cannot be read that night, nobody is judged, because everybody in that source would look distant. The earlier levels stay.

- **People with a page** (Computer): A person has a page if one of the two levels is close, regular or formerly close. Acquaintances and companies have none.

   People in the owner's directory have a page until they are judged. A person who was close keeps the page as history.

   The facts about everybody else are not lost. They remain in memory, where a search finds them. See [Pages and situations](pages.md).

Privacy and security: [People and organizations](../../memory/people-and-organizations.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
