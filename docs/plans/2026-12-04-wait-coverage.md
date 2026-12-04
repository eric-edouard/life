# What an agent can wait for: gaps and the plan (4 Dec 2026)

The owner's ask: a wait was refused for naming iMessage and mail; waits should cover every source with proper filters
(a chat, a group, an account; the lifelog by time, by person, by words), cast a wide net but not too wide, and tighten
when they wake an agent for nothing.

## How waits work today

One filter shape (`EventFilter`, `records/registered-agent.ts`) and one matcher (`matcherOf`, `host/events.ts`) serve
three listeners:

| Listener | Who | What it can hear |
|---|---|---|
| The connector's `events/poll` (`read_new_events`) | Paired agents: his T3 sessions (`tools/t3-life-poc`) | `message.received` (chat and mail apps), `decision.*`, `ask.received` |
| The desk's `set_wait` | Life's own agents | messages, `call.ended` (with the call's recorded turns), `payment.booked`, `stay.arrived`, `watch.changed` |
| A matter's wait (`host/matter-waits.ts`) | The attention observer | messages, payments |

Message filters: `channels` (apps), `chat` (one chat's key), `person` (who wrote it; on his own, the 1:1 chat's other
side), `from_me`, `text_matches` (a pattern on its text). Channel filters add `quantity` with `above`/`below`, a place
(`latitude`, `longitude`, `radius_m`) and `watch`.

## What went wrong on 4 Dec

1. **A source that can't be read for a while vanishes from the schema.** `events/poll`'s `channels` enum and
   `set_wait`'s "on" list are built from the sources readable now (`readySources`). While Life.app ran without Full
   Disk Access (03:55 to 04:23 UTC), iMessage and mail dropped out, so a valid wait naming them was refused. A
   source he turned on but that is briefly unreadable should be accepted and simply yield nothing until it reads
   again (the poll already keeps an unreadable source's cursor in place). Only a source he turned off, or one Life
   doesn't know, is refused.
2. **The watcher calls an outage a refusal.** In the POC's `wakes.jsonl`, 18 of 52 wakes are `refused`, and all but
   one were "Unable to connect" while Life was restarting: each told a session its wait was wrong and to rewrite it.
   A transport failure or a 5xx should be retried quietly; only Life's `INVALID_PARAMS` is a refusal.
3. **GitHub is offered as a channel but can never fire.** GitHub left on 30 Nov; its archive is read but nothing new
   arrives (`isWorkTracker`). One live wait names `channels: ["github"]`, a dead filter.

## What is missing

### Filters on messages

| Filter | Today | Gap |
|---|---|---|
| A chat (WhatsApp group, 1:1, mail thread) | `chat`, its key from `read_chats` | Works; several chats take several filters (20 at most) |
| Group or 1:1 | none | No `is_group`. The descriptor already knows (`group`, `isDirect`) for iMessage, WhatsApp and Phone; the bridged networks can't tell by id |
| A person | `person` | Works for chats and mail senders |
| An account of his (which mailbox, which WhatsApp) | none | `SourceEvent` carries no account. Mail knows its account (Apple Mail's mailbox, Gmail's copy per address); a chat app has one account per bridge today |
| Words | `text_matches` | Works; mail's text is its subject and words |
| A time window | the wait's `until` only | No `after`/`before` on a filter |

### Sources nothing can wait on

| Source (`docs/sources.md`) | Desk | Connector poll | Notes |
|---|---|---|---|
| WhatsApp, iMessage, LINE, Instagram, Messenger, LinkedIn, Telegram, Apple Mail, Gmail | yes | yes | Gmail only when its source is on |
| Calls (Phone/FaceTime, WhatsApp, LINE, Instagram, Messenger) | `call.ended`, with the call's recorded turns | **no** | The T3 sessions can't hear a call ended, nor where its words are: why an agent said "you received a call but I don't know what you said" |
| **The lifelog (recorded conversations)** | **no** (only through a call) | **no** | The biggest gap: no wait on what was said, by whom, or when |
| Places (GPS) | `stay.arrived` | **no** | Arrivals only; departures are not events |
| Payments | `payment.booked` | **no** | |
| Pages and files | `watch.changed` | **no** | Life fetches the page: a new outbound read per wait, desk only for now |
| Calendar (Life's appointments) | no | no | Later: "an appointment starts or is added" |
| To-do list | no | no | Later: "an item is ticked or added" (the ledger) |
| Apple Notes, Photos, Apple Health, Screen Time, Told Life | no | no | Memory only, never arrivals; no wait asked for yet |

### The lifelog

What he asked for: "I received the call on WhatsApp: listen on the lifelog between these times, or up until that time,
with these keywords." Two different needs:

- **A past call or conversation** is a read, not a wait: `call.ended` (once on the connector) carries the call's span
  and turn refs, and `fetch` with `at`/`until` cuts a recording to that span. With no ref, `read_day` lists the day's
  conversations. The briefs must say so.
- **What will be said** is a wait: a new event, `conversation.recorded`, one per conversation once the voice server
  marks it closed (`closed`, `endedOnSilence`; never by a timing rule of Life's), never per chunk or turn. Its filters:
  `person` (someone named on it), `text_matches` (tested by code on its words, fetched from the voice server on the Mac
  at close, never handed over), and `after`/`before` (it overlaps the window). Its payload: the conversation id, its
  span, who was on it, its first turn ref; never words.

**Flood control.** The lifelog records all day, so:

1. One event per closed conversation, never per transcript chunk.
2. A filter on `voice` must name `person`, `text_matches` or a window: a bare one is refused as too wide.
3. Words are fetched only while a wait names `voice`, once per conversation, and only for conversations that pass the
   other keys first.
4. The desk already coalesces events (`EVENTS_SETTLE`: one wake 5 minutes after the last, at most 10 after the first);
   the POC watcher sends every match of one poll in one message.

### Guidance

Nothing tells an agent how wide to cast. The evidence: one POC session was woken 11 times in 6 hours by a busy group
because its pattern held common words and his own first name (any message naming him matches). The rule, in the outcome brief, the
connector's event description and `set_wait`'s description:

> Cast a wide net, but not so wide it wakes you for nothing: name the chat or person, and words specific to this
> outcome (never his name or common words). If a wake brought nothing for your outcome, tighten the wait before you
> end the turn.

The POC wake message adds its own count ("this wait woke you 6 times in 24 hours"), from `wakes.jsonl`, so the
session sees the cost of its net.

## The plan

One issue per PR, in order. Each change goes to all three listeners through the one filter and matcher.

1. **Waits survive a source that is down; group and window filters; the wide net.** Channels are the sources he
   turned on and Life can listen to (not GitHub), not the ones readable this second; the POC retries transport errors
   and refuses only on `INVALID_PARAMS`; it holds wakes while Life is down and polls every wait again once it is back;
   the "wide net" rule and the wake count in the briefs and tool descriptions.
2. **Calls, places and payments on the connector poll.** `call.ended` (with its recorded turns: the recordings lookup
   moves from the desk's clock into `host/` so both share it), `stay.arrived`, `payment.booked`, over the same
   channel readers. Facts the same paired agent already reads with `read_places_visited` and `read_payments`;
   nothing new leaves the Mac beyond those reads (his yes of 4 Dec 2026).
3. **The lifelog channel.** `conversation.recorded` for the desk, the matter waits and the connector, with the flood
   control above, and `after`/`before` on every filter (his yes of 4 Dec 2026).
4. **Accounts and groups.** `is_group` where the source can tell (`isDirect`), and an `account` filter (the mailbox's address of his a mail reached; a chat app's account), once the
   readers carry it on `SourceEvent`.
5. **Page watching for paired agents and matter waits** (#2103). `watch.changed` on the connector's poll (pages only,
   never files: a pattern on a file's text would let an outside agent read it by guessing) and in matter waits, one
   shared fetch per address per beat; safe fetches (public HTTPS only, checked on the resolved address, redirects
   included; watched files only inside his repos); a changed PDF changes its digest. Needs his yes on paired agents'
   page watching before it merges.

Later, when asked: calendar and to-do events, departures from a place.
