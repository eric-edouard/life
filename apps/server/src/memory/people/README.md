# memory/people/

People identity resolution, contact/closeness/exchange stores, mentions, replies, voice naming guesses, and read projections.

## What lives here

| Area | Key files |
| --- | --- |
| Identity & core reads | `who.ts`, `read-people.ts`, `people-reads.ts`, `people-types.ts`, `people-stamp.ts`, `same-person.ts`, `network-identity.ts`, `inferred-people.ts`, `details.ts`, `at-organization.ts`, `places.ts`, `reach.ts`, `person-pictures.ts`, `read-waking-sender.ts`. |
| Contacts & closeness | `contact-people.ts`, `contact-people-writer.ts`, `record-contact-people.ts`, `closeness.ts`, `closeness-writer.ts`, `record-closeness.ts`. |
| Exchanges & conversation summaries | `exchanges.ts`, `exchange-reads.ts`, `exchange-counts.ts`, `exchange-counts-writer.ts`, `conversation-summaries.ts`, `conversation-summaries-writer.ts`, `titled-chats.ts`, `spoken-conversations.ts`, `moves.ts`. |
| Mentions & replies | `mentions.ts`, `mentions-writer.ts`, `read-replies.ts`, `store-reply.ts`. |
| Voice naming & units | `voice-naming.ts`, `voice-guesses.ts`, `voice-card-parts.ts`, `names-heard.ts`, `name-reading.ts`, `naming-context.ts`, `naming-day.ts`, `naming-evidence.ts`, `life-named-turns.ts`, `person-units.ts`, `deleted-voice-units.ts`. |

## Where to start

- Resolving who someone is: `who.ts`, `same-person.ts`, `read-people.ts`.
- Public people read helpers: `people-reads.ts` and `people-types.ts`.
- Contact and closeness stores: `contact-people.ts` / `closeness.ts` and their `*-writer.ts` files.
- Voice speaker naming pipeline: `voice-naming.ts` → `naming-context.ts` → `naming-evidence.ts`.
