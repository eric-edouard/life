# Hide the secret, keep the sentence [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/relax-chat-redaction

The owner, 2 Jan 2027: "We need to RELAX the redactor rules it's not the first time this is being a pain". An ordinary incoming message showed on his own card as "[line removed: looked like a secret]", and the agents helping him had the same gap.

## Cause

`SECRET_LINE` (since the first version) removed a whole line for a bare word: password, PIN, token. #6000, #6594 and #6654 added more whole-line rules around it. #2192 (4 Dec) had already relaxed ids, and #6622 added exact-sentence exceptions for speech. Cards store their chat lines redacted, so his own app drew the gap too.

## Decisions

1. **What a model, log or outside service gets:** one engine (`hideSecrets`) for source text and speech. It hides the value and keeps the words. A label assigning a value hides it up to the end of the sentence, unless the next word is one an ordinary sentence uses there. On a line that names a password or code, what is made like one is hidden wherever it stands. An unknown value stays hidden.
2. **Card numbers and IBANs** are checked (check digit, grouping or label), as speech already did, so a WhatsApp mention, a ticket or a timestamp is not one.
3. **What he sees:** his phone and Mac app get a card's chat lines as his chat has them, read again by id (`withOwnChatWords`, the paired phone or Mac app alone). Deletions and cuts apply. Never an agent, a ChatGPT or Claude connector, the live voice provider, or a payment card, whose details need evidence. Nothing stored changes, and cards already sent show right.
4. No setting, no migration, no reprocessing. Recent units are rebuilt by the normal nightly.

5. **What a label assigns is the value**, however ordinary it looks. The shapes, each a matrix in `redact.test.ts` (`redact-shapes`) with the sentences that must stay beside it:
   - What follows a label is the value unless it goes on as a sentence: a state that ends there or that a joining word follows ("is expired", "is valid until Friday", never "is correct horse battery staple"), what to do or where it is ("open the app", "in the note"), or a determiner with small words after it. After a colon only the last two count, a determiner from five words. A name or title ("My Blue House", "The Lord of the Rings") is always the value. An adverb before it is skipped.
   - A code: letters and digits whole, right before its label or after it, in text and speech.
   - A recovery phrase: every line of 3 to 8 letter words under its heading, whatever the line breaks and numbers, until a capital opens a line after lines in small letters, and any run of twelve in a text that names one.
   - A card: its check digit at 14, 15 or 16 digits, whatever its spacing and what stands beside it.

Accepted loss: a password that is a plain word with no assignment ("use tulip as the password") passes, as does one in small letters that reads as a sentence ("is my blue house"). Whole-line removal was the only thing that caught it, and is what he asked to end.

## Proof

- Old and new compared on his own recent messages, on his Mac, read-only, nothing copied: chat messages touched fell from 490 to 32, and what stayed hidden there was codes, passwords, keys and sign-in links.
- Made-up cases in English and French, both ways: `redact.test.ts`, `unit-words.test.ts`, `owner-request-chat-files.test.ts`.
- `own-chat-words.test.ts` reads one stored card through the four connector reads as his phone, his Mac app, another client on his token and an agent, then deletes a line. It fails when any one reader loses its call.
- After release: the same card read through the installed host.

## Milestones

- [x] Trace the cause and every reader · D1
- [x] One engine, owner view, tests, docs · D2
- [ ] Independent review and landing · D3
- [ ] Verified in the version installed on his computer · D4
