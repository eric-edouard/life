# Messaging tab: final build spec (9 Dec 2026)

Branch `t3/scope-chats-tab`, rebased on main at 37e76424d (after audit wave 2). This spec merges three drafts (data,
experience, invariants) and closes every gap their judges listed. Its base is the data draft: its server side and
budgets. On top of it come:

- from the experience draft: screen states, the D16 flow, own-sends excluded by id, the `seenUpTo` cursor, and the
  out-link labels;
- from the invariants draft: "words leave only as a card", one writer for content-free chat acts, pure-move splits
  first, the `decisions.jsonl` growth bound, the redaction exception, and the send-guard pointer fix.

Paths are repo-relative. `server/` means `apps/server/src/`, `ios/` means `apps/ios/`. Every path below was
checked against this tree. Where `research.md` or `open-questions.md` cite pre-audit paths, the current ones are used:

| Thing | Current path |
|---|---|
| Send guard | `server/desk/runtimes/send-guard.ts` (`AGENTS.md` still says `desk/door/send-guard.ts`; PR B fixes the pointer) |
| Connector tools | `server/host/http/tools/*.ts`, with `connectorTool` in `server/host/http/mcp-tool.ts` |
| Descriptors | Each source's own file; registry `server/memory/sources.ts` |
| Events | `server/events/events.ts`; held poll `server/host/event-poll.ts` |
| LifeUI | `ios/LifeUI/` (`DraftBlock.swift` holds `ChatLook`, `LineTranslation` and the private `ChatHead`) |

**Three principles hold every invariant in this spec:**

1. **Words leave only as a card's draft, on his answer.** A typed message, an edit's new text, a forward, a
   reaction-add and a multi-bubble burst are each a card, asked and answered on his token, sent exactly as shown,
   once (`AGENTS.md` "Sends").
2. **Content-free chat acts go through one writer, on his tap.** These are removing his reaction, unsending his own
   message, a read receipt and typing. The writer is `actInChatByHisWord`, his phone only (the `phone` claim, §5.1). Each act has its own
   SECURITY line, and receipts and typing sit behind switches that are off by default.
3. **Life-only state never reaches a network.** Mute, pin, archive, marked unread, read in Life, hidden ("delete for
   me") and notify levels are labelled "Only in Life".

**Reaction memory (owner, 10 Dec 2026).** “All reactions should be part of memory, they're like messages.”
This supersedes the earlier exclusions in §1.2, §3.3 and §5.1. Sources emit active reactions as
`SourceEvent {isReaction: true, reaction: {key, onId?, onText?, onSender?}}`; units own the one line: who reacted, the emoji, the target author,
and a short quote of its target. Removals produce no line. Target deletions and cuts scrub that quote through `onId`.
Reactions never enter an archive's `messages`, wake an agent as `message.received`, count as "wrote since", or enter
style samples and cards' recent-message previews. Stickers stay in Messaging. `memory-reads-unchanged` pins unchanged
messages and incoming events while `readBridged` includes active reactions.

This is prospective: no migration, prompt-version bump or historical backfill. The nightly's normal seven-day window
naturally rebuilds recent days. Episodes and extraction are measured before and after on two or three days of a data
copy, never the live memory. iMessage automation's test rows stay excluded.

**One id rule** (pinned by `chat-ids-are-read-refs`): a chat message's id is `messageRefOf(source, <the id `read`
gives>)` (`memory/deletions.ts:164`), so deletions, cards' `onMessage`/`seenUpTo`, `read_chats`, deep links and
`delete_from_memory` all name the same message:

| Source | The id `read` gives | Chat message id |
|---|---|---|
| Bridged | `archivedMessageId(source, chat, m.id)` = `<source>:<room>/<stream number>` (`sources/archive/archived.ts:195`; `m.id` is the stream ordering, `sources/bridges/bridged.ts:178`) | `msg:line\|line:!abc:life.local/48211` |
| WhatsApp | `archivedMessageId("whatsapp", chat, stanza)` | `msg:whatsapp\|whatsapp:33600000000@s.whatsapp.net/3EB0A1` |
| iMessage | `messageIdOf` = `imessage:<guid>` | `msg:imessage\|imessage:<guid>` |

A bridged `eventId` stays internal: the chat reader uses it to join `reactions`, `message_details` and `stickers`, and
never puts it in an answer. A bridged sticker (no `messages` row, so no stream number from `messages`) takes the same
shape from its own row: `<source>:<room>/<stream number of the sticker event>`, which never collides with a message's.

---

## 1. Scope

### 1.1 Every line of `decisions.md`, mapped

| # | His line | Where | PR |
|---|---|---|---|
| D1 | Name **Messaging**; "Inbox" stays his asks | §2, §10.1 | C |
| D2 | Amend "one thread, no tab bar" (23 Nov), "never an endless scroll" (28 Nov), "reactions only 👎 👍 🤩 👀", in Messaging | §11.1 P1 to P3 | C |
| D3 | "Go to full conversation": both, beautifully; the real app's thread is one tap away | §9.2 (exact links, and where it falls short), §10.4 header, `ChatHead` menu (P5) | B (links and their unit tests), C, D (P5 and the strip's "See full chat", live proof) |
| D4 | A chat = one app's conversation, or one person merged: both, a setting | §3.5 merged rows, `merged` in §4.1, phone setting `messaging_rows` (§8.3), switching rows (§10.2) | A, B (the key), C (the control, merged rows and their tests) |
| D5 | Email not in the list | §3.4: only sources with `messaging` reads; mail never has them | A |
| D6 | Calls inside a conversation only | §3.3 calls per source, §3.4 (`kind:"call"` in thread pages, bridged notices included; call-only handles never listed) | A, C |
| D7 | Unread and mark read (investigate) | §3.3 read state; §5.6 `read` act; §10.4 "Read on open" (when the phone calls them) | A, B, C |
| D8 | Mute, archive, pin: all | §3.6 chat marks (Only in Life); §10.4 "Show hidden messages" and Unhide | A, C |
| D9 | No media gallery | Out | |
| D10 | Stickers and GIFs rendered well; no sending | §3.2, §4.4 playable forms, §10.4 | A, C |
| D11 | Link previews, forward, copy, typing wherever possible, "Edited" | §3.2, §5.2 (forward), §5.6 (typing), §10.5 "His typing" (when the composer sends it), receipts live (§4.7 step 3), `read_message_versions` (§4.2), §10.4 | A, B, C, D |
| D12 | Others' deleted messages: muted, small, under "deleted" | `deleted` in §4.2, `DeletedLine` §10.4 | A, C |
| D13 | No new chat or group; multiple accounts parked; no iPad or Duo layout | Out. The Duo uses the phone layout | |
| D14 | Quick draft suggestions | §7.2 | B, D |
| D15 | Group picture, else stacked avatars capped, then "+N" | §3.7, `StackedFaces` §10.4 | A, C |
| D16 | Someone writes while he types: update at once; a send after the thread moved is blocked clearly, then flows on (fresh agent draft; his manual edit kept as his draft) | §4.6 live updates; §5.1 `seenUpTo` block; §5.3 fresh draft; §10.5 | A, B, D |
| D17 | "Not sent" looks good | §10.5 `NotSentBubble` | D |
| D18 | Bridge down or Mac asleep: global toast; actions and Send muted | `networkReach` and `networkReachOf` in §4.1; §4.7 step 5; §10.3 (one mark: the app's out-of-reach notice plus network lines); pick P6 | A, C, D |
| D19 | Life knows his languages and which to translate | §6.1 | B |
| D20 | Notifications per platform, chat and person; "Draft for X is ready: <draft>"; the tap opens that chat with the draft and a loading state, never the last screen | §8, §9.1 | B, D |
| D21 | New archive tables (reactions, replies, read state, stickers, typing): yes | §3.1. Reactions and details are built. Read state and typing need no history, so they are read live and those tables are not built (the yes stays unspent). WhatsApp reactions change in place in ChatStorage, so they are read live too, as iMessage tapbacks are (§3.2) | A |
| D22 | What he types is his own card, Send is his answer; it replaces an agent's open draft | §5.1 typed card (asked only from his app's token), owner preemption at his Send for cards carrying new words (reactions and edits never contest) | B |
| D23 | Superseded 9 Dec: no Face ID on send | §5.1, §8.3: the one existing switch `face_id_before_send` (on/off) stays; D makes the app ask it at every Send-like tap, the inbox's included | D |
| D24 | Several messages in a row send as he goes | §5.1 typed cards in a row: his own typed cards never block each other's ask, one send per chat at a time, own sends exempt by id; the phone answers N+1 after N's `sent` | B, D |
| D25 | Drafts: no monthly cap; only when contextually needed | §7.1 triggers, §7.4 cost | B |
| D26 | Translating his text through his provider: OK; prefer on-device | §6.3 | B, D |
| D27 | Voice notes transcribed, shown nicely, words coloured live | §3.8, §10.6 | B, D |
| D28 | Search across all chats, looks nice | §3.9 FTS index, §4.3, §10.2 | A, C |
| D29 | Screens passing the UI review count as approved | §12, each phone PR | C, D |
| D30 | Every PR merges on its Gemini debt verdict | §12 | all |
| D31 | Spec, amended picks and SECURITY lines approved by the Gemini plan review; summary in the morning email | §11 drafts every text; §12.0. **The source for what no line of his covers**: editing a sent message of his (`replacesMessage`, `SendPath.edit`), unsending any of his own messages for everyone (`act_in_chat unsend`, the widened `SendPath.unsend`), and the iMessage automation test's messages. `decisions.md` has no yes for these (D11's "Edited" is a label; `research.md:178`), so S3, S4 and S14 cite this plan review's approval, never "his yes", and the morning mail names each for his veto. Without the review's approval, B parks them (no `replacesMessage`, no `unsend` act, Undo stays as today) | all |
| D32 | 4 PRs, one plan review, adversarial checks, one verdict per PR, gate once per PR, one phone install at the end | §12 | all |
| D33 | GO after wave 2; rebase; build on new seams | This spec's paths | all |
| D34 | Conservative defaults: receipts and typing off behind a switch; mute, pin, archive, mark-unread Life-only; no WhatsApp deletion (query fix only); outgoing translation on-device by default, provider one tap; his languages structured; `Person.language` a list; truth only through `changeDirectoryEntry` | §5.6, §3.6, §3.1, §6 | A, B |
| D35 | Waits on him: Accessibility via a setup step behind a live test; Telegram re-login; OK on the language list | §5.7, §13 "Waits on him" | B |
| D36 | His languages: English and French; Thai translated; written to his truth entry through `changeDirectoryEntry`, quoting his words | §6.1: B step 15, his 8 Dec words verbatim from the transcript, once Life.app runs B | B |
| D37 | iMessage setup: an onboarding step for Accessibility and Automation | §5.7 | B |
| D38 | Contacts' language becomes a list; the 18 values carry over | §6.1: B step 15, written through `changeDirectoryEntry` with his 8 Dec words ("sure OK"), no `truth/` migration | B |
| D39 | Styles in 100% of drafts, by construction, per group, on demand, refreshed on events | §7.3 (chat and mail drafts) | B |
| D40 | Multi-bubble drafts: one card, in order 1 s apart, each turning sent; failure or a new message stops the rest ("Not sent"); edit-as-is, suggestions and translation per bubble | §5.2, §10.5 | B, D |

Open-questions defaults taken (`open-questions.md` §3):

- platform-imessage behind a live test (1)
- double puppeting (4)
- joining invited portals, one room first (5)
- the `(chat, at)` index (7)
- no deletion of the WhatsApp duplicates (8)
- keep stickers, reactions, replies, flags and previews (9)
- Telegram re-login as his hand step (13)

### 1.2 Out

| Out | Why |
|---|---|
| Media gallery; sending stickers or GIFs; recording voice notes; new chat or group; second accounts; iPad, Duo or Mac layouts | His rulings |
| Email in the list | D5 |
| Fetching a URL for a preview | Only what the network sent is shown |
| Mentions sent through iMessage | No route without turning SIP off |
| Mute, pin or archive synced to any network | A standard homeserver can't; D34 |
| Any push per incoming message | D20: the real app notifies messages |
| A stored chat-list table, and read-state and typing tables | A cache and live reads are enough (§3.5) |
| A phone-side disk cache of message text | Nothing of his at rest on the phone |
| Polls and locations beyond their text line | |
| Historical reaction backfill | Not requested; reaction memory follows the normal seven-day window (§1.2, owner decision of 10 Dec) |

---

## 2. Names (glossary lines, `docs/glossary.md`, in the PR that adds each)

These words are already taken, so the new names avoid them:

- `composer`: Ask Life's field
- `conversation`: the voice server's
- `reaction`: Life's mark on his question
- `read state`: Kit's `ReadState`
- `mark`: his words to keep
- `thread`: his thread with Life
- `chat head` and `chat strip`: a card's
- `reach` (and `reachOf`, `memory/reach.ts:75`): how to reach a person, per app
- `isWorkingOf` (`desk/wakes/hand-out.ts:43`): whether an assignment is at work

| Word | Line | PR |
|---|---|---|
| Messaging | The phone's second tab: his chats on every source that offers messaging reads, newest first, each opening its chat page. Not his inbox (his asks), not mail, not Ask Life. | C |
| messaging reads | A chat source's descriptor capability `messaging` (`sources/shared/contract.ts`): chat list, page, read state, changes. Code asks for the capability, never the source's name. Not a listened source (below). | A |
| calls with | A descriptor capability `callsWith` (`sources/shared/contract.ts`): a source with calls but no messaging reads (Phone & FaceTime) gives its calls with given contact keys, which merge into the 1:1 chat page of the same contact key (§3.3). Code asks for the capability, never the source's name. | A |
| listened source | A chat or mail source whose new messages reach agents as `message.received` (`ListenedSource`, `listenedSources()`, `events/events.ts`). Renamed in A from `Messaging`/`messaging()`, which would collide with messaging reads. | A |
| chat file token | `cf_` plus a sealed (AEAD) payload naming one message file, link-preview image or sticker, issued by a thread read and served by `/chat-files` (§4.4). Not a push id. | A |
| chat changes | `derived/chat-changes.sqlite`: the bounded log of `chat.changed` facts, typing, receipt fingerprints, network reach and the `/sync` position, written only by `chat-sync`, read by the gateway's held poll (§4.7). | A |
| chat ref | `chat:<source>\|<chat key>`: a chat as the connector, links and the phone name it, beside `msg:<source>\|<id>` (`memory/refs.ts`). Only `chat:` refs are chat refs: a merged row carries its person's id as a key (Kit `ChatPageTarget.person`; `ChatRef` stays chat-only), never as a link or event ref, since `person:` in a link opens the profile. | A |
| chat row | One row of the chat list (`read_chat_list`): one chat, or, merged, one person's 1:1 chats. Derived at read, never stored. | A |
| merged chat | One person's 1:1 chats across networks shown as one row and one chat page (`messaging_rows: person`). Groups never merge. | A |
| chat page | Messaging's full, paged history of one chat or merged chat (`read_chat_page`, `host/chat-page.ts`, `readChatPage`: never "thread", which is his thread with Life), with its composer. Not the chat strip (a card's bounded excerpt). | A |
| chat message | A message as the chat page shows it (`ChatMessage`, `records/chat-message.ts`): words, files, kind, reply target, chat reactions, edit and deletion, call, voice, delivery. Not a `SourceEvent`. | A |
| message details | What the archive keeps beside a message: reply target, kind (sticker, GIF, voice), link preview, thumbnail (table `message_details`). | A |
| chat reaction | An emoji someone put on a message on its network (archive table `reactions`; iMessage tapbacks read live). Not a `reaction`. | A |
| chat picture | A group chat's own image on its network: a `Picture` with a `chat` key, kept beside person pictures under the same id scheme. | A |
| read through | Where a chat was read up to, his side and theirs, as the network keeps it. Not `seenAt`. | A |
| network reach | Whether a network can be read and sent through now: `ok`, `down`, `signed_out` (`networkReachOf`, `host/network-reach.ts`; the wire field `networkReach`). Not `reach` (how to reach a person, `memory/reach.ts`). Mac asleep is not a network reach: it is the app's own out of reach (`LifeStore.isOutOfReach`). | A |
| integration working | Whether an integration's state counts as working for Messaging, Settings and `bun life bridge` alike (`isIntegrationWorking`, `host/integration-health.ts`: `working` or `connecting`). Not `isWorkingOf` (an assignment at work, `desk/wakes/hand-out.ts`). | A |
| chat changes stamp | `derived/chat-changes.stamp`: rewritten (open, write, close) by `chat-sync` after each commit to `chat-changes.sqlite`, so a watch hears it; the held poll waits on it, never on the `-wal` (`core/file-trigger.ts`: a watch never hears a WAL a process holds open). | A |
| copy ask | `ARCHIVE/copy-now/<source>.stamp`: `chat-sync` (or a bubble's freshen) asks the archive process to copy that one source's store now. Content-free, one file per source, coalesced. Not a copy: only the archive copies. | A |
| chat mark | A Life-only state of a chat, person or network: pinned (an order), muted until, archived, marked unread, read in Life through, hidden messages, notify level. One writer, `changeChatMarks`; labelled "Only in Life". | A |
| `chat.changed` | His app's held-poll event: a chat moved (message, edit, delete, reaction, receipt, typing, marks). Facts only, his token only. Not `message.received`. | A |
| typed card | A card he asks from his app's chat page (`origin: "typed"`, only through the connector's `typed` part from a sign-in his phone proved over the Mac link, the `phone` claim), answered at once by his Send. Never in his inbox, thread or a push. While open it holds nothing; his Send of one carrying new words replaces an agent's pending card in that chat, while a reaction or an edit never contests. | B |
| phone claim | The `phone` mark on a sign-in whose pairing code his phone proved over the Mac link (`spendPairing`, `Caller.isHisPhone`). What typed cards, chat acts and the Messaging switches need. Not "his token": other apps hold that too. | B |
| replacesMessage | A typed card's draft field: the id of one of his own sent messages whose text the card's `text` replaces (an edit sent through `SendPath.edit`). Not the card-level `edits` (quick-change chips). | B |
| remainder card | The card `sendOnAnswer` asks when draft bubbles stopped after some went: only the unsent bubbles, `remainderOf` the answered card, counted from the stop. | B |
| chat open link | `chatOpenOf`: the exact thread in its app, opened from his phone's chat page. Not `chatLinkOf`, a handle's link that opens anywhere. | B |
| draft bubbles | A draft's 2 to 6 short messages into its one chat (`bubbles`), shown and sent in order, 1 s apart, each once. Not a batch send. | B |
| chat act | A content-free act of his in a chat, on his tap, his phone only (the `phone` claim), through `actInChatByHisWord`: remove his chat reaction, unsend his own message, send a read receipt, send typing. No words leave. Not a send. | B |
| quick suggestions | Up to 3 replies Life's model writes for an unanswered chat, in his style for it. Derived (`derived/quick-suggestions/`), never a card, never sent. Picking one fills the composer; Send makes a typed card. | B |
| draft-ready notification | "Draft for <chat> is ready: <draft>": the phone's words for `decision.new` on a card with a chat draft, or `chat.suggestions_ready`. | B |
| chat style | How he writes in one chat that has no paged person's style: a group, or a 1:1 with no paged person (`memory/communication-styles/chat-<sha8>.json`). | B |
| his languages | `languages` on his truth entry: what he reads without help. Anything else is translated into his memory language. | B |
| languages | A person's languages in order (`Person.languages`, BCP 47). Replaces `language`. | B |
| iMessage automation | Life driving Messages.app through Accessibility (platform-imessage's `imessage-cli`) for what AppleScript can't do. On only after its live test passed. Not the osascript send. | B |

Lines that change:

- `batch send` gains "Not draft bubbles (one chat), nor typed cards in a row."
- `translation` (draft field) is widened: "the draft's words in a language he reads, shown beneath, never sent". For an
  agent draft, `text` is in their language and `translation` in his. For a typed card, `text` is the translation and
  `translation` is his words. The meaning does not flip.
- `what a chat takes` lists the widened `ChatTakes`.
- `person picture` gains "see chat picture".
- `reaction` gains "Not a chat reaction".
- `communication style` gains chat style, styles wanted on read and made by `host/style-refresh.ts` under the lock, and
  event refresh.

---

## 3. Data

### 3.1 Volumes and budgets

Measured 8 Dec on copies (`open-questions.md`, "history-media"):

| Source | Messages | Chats | Since |
|---|---|---|---|
| WhatsApp | 127,701 rows / 114,017 distinct | 539 | 2011 |
| iMessage chat.db | 120,744 | 1,579 | 2015 |
| Instagram | 23,557 | 272 | 2024 |
| LINE / Telegram / Messenger / LinkedIn | 2,373 / 1,605 / 933 / 72 | | |

At 10 years, plan for about 600k messages and 4k chats. A bench in PR A (`scripts/bench-messaging.ts`, on a
`sqlite3 .backup` copy, with history tripled) enforces these budgets:

| Read | p95 warm | Cold |
|---|---|---|
| `read_chat_list`, 50 rows | 4 ms (10 Dec 2026) | 250 ms |
| `read_chat_page`, 50 messages | 2 ms (10 Dec 2026) | 40 ms |
| Merged person (up to 4 chats) | 40 ms | 100 ms |
| `search_chat_messages`, 30 hits | 50 ms | |
| `chat.changed` latency, bridged typing or receipt | < 1 s | |
| `chat.changed` latency, new bridged message | < 1.5 s (the `/sync` loop triggers that bridge's copy) | |
| `chat.changed` latency, iMessage (messages, receipts, edits) and WhatsApp receipts, unread and reactions | about 1 s (the 500 ms stat trigger on the store's `-wal`, §4.7 step 3) | |
| `chat.changed` latency, new WhatsApp message | one archive pass (about 5 s) | |
| `inPlace()` fingerprint pass, iMessage and WhatsApp | 20 ms | |
| Answer size | list page ≤ 40 KB; thread page ≤ 60 KB (text cut at 4,000 chars, files as tokens) | |

### 3.2 Archive changes

His OK covers this ("new archive tables: yes", 8 Dec; index: conservative default). Each change gets a dated line in
`.claude/rules/sources.md`'s OK list.

The rules kept:

- Rows are appended, never rewritten.
- No unique key on a field an edit changes (#1928); code dedupes against the latest row.
- **No new row of any kind enters `messages`.** Its readers (`LATEST_VERSIONS`, `readBridged`, `readArchived`,
  `incomingArchived`, `sources/archive/archived.ts:232`, `:320`) have no type filter, so a new row there would reach units and
  arrive as `message.received` (a backfilled sticker years old would wake agents and withdraw drafts through
  `withdrawDraftsAnsweredInChat`). Reactions and bridged stickers go to their own tables, read only by the chat reader.
- **Only the archive process writes an archive.** Every copy, backfill included, runs inside `bun life archive`, which
  holds `hold("archive")` for its life (`host/archive.ts:453`). Nothing else calls a store's `copy()` (§4.7).

**Matrix-shaped archives** (LINE, Instagram, Messenger, LinkedIn, Telegram): `matrixArchive` in `sources/archive/archived.ts`,
opened by `openBridged` in `sources/bridges/bridged.ts`. Appended to the schema:

```sql
create index if not exists messages_by_chat_at on messages (chat, at);
-- One row per version of a chat reaction: added, then a row with removed = 1 for its redaction. A reaction's eventId
-- never changes (no edit), so #1928 doesn't apply: the unique key makes the backfill and the live copier idempotent.
create table if not exists reactions (
  chat text not null, eventId text not null, onEventId text not null,
  sender text not null, fromMe integer not null, key text not null,
  at text not null, removed integer not null default 0, seenAt text not null,
  unique (chat, eventId, removed));
create index if not exists reactions_on on reactions (chat, onEventId);
-- A bridged sticker (m.sticker is not a message: never in `messages`). One row per version: sent, then removed = 1 for
-- its redaction. `stream` is its event's stream ordering, its id's last part (§ "One id rule").
create table if not exists stickers (
  chat text not null, eventId text not null, stream integer not null,
  sender text not null, fromMe integer not null, at text not null,
  alt text,              -- its emoji alt text (body)
  file text not null,    -- JSON {url: mxc, mime, name, size, w, h}
  removed integer not null default 0, seenAt text not null,
  unique (chat, eventId, removed));
create index if not exists stickers_by_chat_at on stickers (chat, at);
-- One row per message version that carries details or is an edit. Read per field by `stream` (below), never by rowid
-- and never "latest row wins": the backfill writes old versions after the live copier wrote newer ones.
create table if not exists message_details (
  chat text not null, eventId text not null,
  stream integer not null, -- the version event's own stream ordering (the original's, or its m.replace's)
  editedAt text,         -- the m.replace event's own origin_server_ts (`e.ts`); null on the original version
  replyTo text,          -- m.relates_to m.in_reply_to event_id (original version only)
  kind text,             -- 'gif' | 'voice' | null (original version only)
  preview text,          -- JSON {url,title,description,image:mxc|null} from com.beeper.linkpreviews
  thumbnail text,        -- info.thumbnail_url (mxc)
  seenAt text not null);
create index if not exists details_by_event on message_details (chat, eventId, stream);
```

**Reading details per field, by `stream`.** A Matrix edit (`m.replace`) does not repeat `in_reply_to`, so a later
version with a new preview and no reply must not drop `replyTo`. The reader takes `replyTo` and `kind` from the
message's lowest-`stream` row (its original), and `preview` and `thumbnail` from the highest-`stream` row where each is
not null. Rowid never orders anything: the backfill (below) runs after A lands and writes pre-A versions with higher
rowids than the live copier's newer ones, so "first row" or "latest row" by rowid would take an edit's null `replyTo`
or an older preview.

**Reactions and stickers: a removal wins whatever the order.** A reaction or sticker is removed whenever any row with
`removed = 1` exists for its `(chat, eventId)`, never by "latest row". A live redaction of a pre-A reaction writes its
`removed = 1` row before the backfill writes the add row; the unique key `(chat, eventId, removed)` keeps both, and the
reader still reads it removed. A Matrix reaction is never re-added under the same `eventId` (a re-add is a new event).

**Details dedupe.** Every `message_details` write is `insert … select … where not exists` a row of the same message and
`stream` with the same `editedAt`, `replyTo`, `kind`, `preview` and `thumbnail` (compared with `is`), the way
`copyWhatsapp` dedupes `messages`; WhatsApp keys it `(chat, id)` and compares `chat is` (null-safe, as `copyWhatsapp`'s
`c.chat is incoming.chat` does: the churned row has a null chat, and a `chat =` key would re-insert it every pass). So
`copyWhatsapp`'s 7-day re-read on every pass (about every 5 s), and any backfill overlap, add no row. Bridged details are written in the same transaction as the pass's `messages` rows and its cursor
(`copied`), so a crash between them repeats nothing. Tested in `bridged-details.test.ts` and `whatsapp-details.test.ts`:
two passes over one window add no details row.

Changes to the copy in `sources/bridges/bridged.ts`:

- The copier's type filter (`bridged.ts:293`) widens to `('m.room.message','m.room.redaction','m.sticker','m.reaction')`.
- `versionOf` (`bridged.ts:359`) routes by event type before anything reaches `archivedVersion`: `m.reaction` to
  `reactions`, `m.sticker` to `stickers`, `m.room.message` to `messages` as today. A redaction is routed by its
  target's type: a reaction appends its row with `removed = 1`, a sticker its row with `removed = 1`, a message as
  today. (Today a redaction counts only when its target is `m.room.message`, `bridged.ts:372`; that branch stays.)
  `archivedVersion` (`c.msgtype ?? "m.text"`) never sees a sticker, so it needs no type change.
- `archivedVersion` (`bridged.ts:151`) writes a details row for every edit (`m.replace`, with its `editedAt` from the
  event's own `e.ts`, which the copier already holds when it writes the version), and for every version that carries
  any of:
  - `in_reply_to`
  - `fi.mau.gif` or its loop flag
  - the MSC3245 voice flag
  - `thumbnail_url`
  - `com.beeper.linkpreviews`
- `MESSAGES_ARRIVED` is touched only when `messages` rows were written (as today: `copied` counts message versions). A
  pass that wrote only reactions, stickers or details touches `CHATS_CHANGED` (`ARCHIVE/chats.stamp`, new; §4.7)
  instead, so it wakes no unit build. **Who touches it:** `host/archive.ts`'s `ended`, the one place that touches
  `MESSAGES_ARRIVED` today. `AppStore.copy` (`sources/shared/contract.ts:39`) returns `{ messages, chatRows }` instead of a
  number (every store's `copy` adapted in the same step; a store with no chat tables returns `chatRows: 0`), and `ended`
  touches `MESSAGES_ARRIVED` when `messages > 0` (chat and mail, as today) and `CHATS_CHANGED` when `chatRows > 0`. The
  copiers never touch a stamp themselves.
- **Backfill.** The homeserver keeps every event (`redaction_retention_period: null`). A one-time copy from stream 0
  fills only `reactions`, `stickers` and `message_details`. It runs inside the archive process (the loop's first pass
  after A lands, then in slices of 5,000 events per pass so the live copy is never held up), on its own cursor stored
  beside the copier's, and stops at the live copier's cursor captured when it starts: events past that are the live
  copier's. The unique keys of `reactions` and `stickers` make an overlap a no-op; `message_details` has no unique key
  (its fields are a version's), so its writes dedupe (above). Every row it writes carries its event's own `stream` (and
  an edit's `editedAt`), so its rows order correctly against the live copier's whatever their rowids (§ "Reading
  details per field"). It writes no `messages` row and touches no existing row.

**`edited.at` and each version's `at`** (§4.2). A `messages` version row keeps its original's timestamp
(`new Date(o.ts)` of `version.original`, `bridged.ts:180`), so the edit's own time comes from elsewhere, per source:

- **Bridged: exact, from `message_details.editedAt`.** The copier and the backfill both hold the `m.replace` event's
  own `e.ts` when they write the version, and store it (the table is new, so this costs nothing now). A version's `at`
  is its details row's `editedAt` (matched by `stream`); `edited.at` is the newest one. `approximate` is always false,
  also for history a bridge added after A copies from its catch-up or backfill. No stop-position rule.
- **WhatsApp: the version row's `seenAt`, approximate when the copier could not have seen it live.** ChatStorage keeps
  only the current text, so an edit's time is when the copier saw it. WhatsApp allows an edit for 15 minutes, so a
  version row whose `seenAt` is later than its original's `at` plus 20 minutes (the window plus the copier's lag) was
  copied late (the first full copy, or a catch-up after the Mac slept): `approximate: true`. Any other version row is
  exact to the copier's 5 s. No rowid or `Z_PK` comparison (two unrelated number spaces).
- **iMessage:** `date_edited` and `message_summary_info`'s dates, exact.

**WhatsApp archive** (`WHATSAPP_SCHEMA`, `sources/whatsapp/whatsapp.ts:558`) gets the same index and `message_details`, keyed
`(chat, id)` instead of `eventId` (its `stream` is the archive rowid of the message's first version, its `editedAt`
always null). No `reactions` table (they are read live, below). No `stickers` table: WhatsApp stickers (type 15), GIFs (11)
and voice notes (3) are already `messages` rows with their `type`, so `kind` is derived from `type` at read and never
copied into `message_details`. The copier (`copyWhatsapp`, `:611`) fills:

| ChatStorage source | Goes to |
|---|---|
| type 7: `ZWAMEDIAITEM.ZTITLE`, `ZMEDIAURL`, thumb path (dropped today at `whatsapp.ts:51`) | `message_details.preview` |
| quoted parent | `message_details.replyTo` |

- **WhatsApp reactions are read live, never copied**, as iMessage tapbacks are. ChatStorage changes and deletes a
  reaction in place, so a rising-key copy into an append-only table would never see a 👍 turned ❤️ or one taken back.
  The page reader reads the reactions of its at most 60 ids from live `ChatStorage.sqlite`, read-only, by stanza id
  (on the index the probe names, else the chat session plus the page's `ZMESSAGEDATE` range). `inPlace` (§3.3) folds
  the count and a digest of the window's reactions into each chat's fingerprint, so a change or a removal emits
  `reaction`. A reaction on a message ChatStorage no longer holds is not shown. Tested in `whatsapp-chats.test.ts`: on a
  fixture ChatStorage a reaction changed 👍→❤️ reads back ❤️ on the next page and moves the fingerprint; a removed one
  reads back none and moves it too. (Bridged reactions stay copied: a Matrix removal or change is a redaction, appended
  as its `removed = 1` row, tested by "reaction add and remove".)
- **One-time WhatsApp fill.** `copyWhatsapp` reads only `ZMESSAGEDATE` past the window, so details for the 114k
  existing messages would never be filled. A one-time pass in the archive process reads ChatStorage (read-only, `Z_PK`
  order, 5,000 rows per pass) from the start and writes only `message_details` rows (deduped as above), on its own
  cursor, stopping at the live copier's position when it started. Each row's `stream` is the archive `messages.rowid`
  of the message's first version (a quote and a preview are set at send, never by an edit), so it orders with the live
  copier's rows. It writes no `messages` row.

**Pinned on 10 Dec 2026 from a read-only SQLite backup.** Reactions live in
`ZWAMESSAGEINFO.ZRECEIPTINFO` field 7. Its repeated field 1 holds stanza (1), sender JID (2), emoji (3) and epoch ms (4);
field 2 holds his own stanza (1), emoji (2) and epoch ms (3). An empty emoji removes it; field 3 is counts, never a
second reaction. A quoted parent is `ZWAMEDIAITEM.ZMETADATA` field 5, checked against its chat's stanza ids.
The reader comments pin these fields. An absent or older store gives no live reactions; bridged portals are never
used to stand in for ChatStorage stanzas. The probe copy is deleted after use.

**WhatsApp scan fix** (a query change only; the 13,058 churned copies stay, per D34). `sqlOf`'s correlated version
subquery (`whatsapp.ts:62-64`) becomes one window over the same rows, with the old subquery's own filter inside the
window, before the partition, so a placeholder (14) or group row (6) never wins it. **The `m.at` bound stays inside**
(`.claude/rules/sources.md`: every desk-polled archive reader bounds `m.at`): only the `(chat, id)` pairs with a
version at or after `since` are ranked, so `readNewMessages` (`events/events.ts`), which calls `read(since)` with a
since minutes old after each arrival, stays one cheap pass, and a page never ranks the whole table:

```sql
with gone as materialized (select chat, at, fromMe from messages where type = 14),
touched as materialized (           -- the pairs with any version at or after since
  select distinct chat, id from messages
   where at >= ? and type not in (6, 14)
     and chat in (<keys>)),         -- page and chatList with named chats only: the (chat, at) index
ranked as (
  select m.*, row_number() over (
      partition by m.chat, m.id     -- partitions treat a null chat as one value, like the old `x.chat is m.chat`
      order by (m.text <> '' or m.media <> '') desc, m.rowid desc) as n
    from messages m
    join touched t on t.chat is m.chat and t.id = m.id   -- messages_by_id (chat, id)
   where m.type not in (6, 14))     -- the old subquery's filter, applied before ranking
select … from ranked m              -- the same select list and `deleted`/`call` columns as today
 where m.n = 1
   and m.at >= ?                    -- the bound stays on the chosen version, as today
   and m.chat not like '%@newsletter' and m.chat not like '%@broadcast'
```

The rows are the old query's: a pair none of whose versions is at or after `since` can't have a chosen version that
is, so pre-filtering it changes nothing; the chosen version is still ranked over all of its pair's versions. `read`
pays one table pass for `touched` (no `at` index, as the old outer bound did) plus the ranking of the few pairs it
finds. This takes the churned scan from 51 s to 0.25 s and keeps short windows near today's cost. The test
(`whatsapp-churned-row-reads-fast`, `sources/whatsapp/whatsapp-window.test.ts`, since `whatsapp.test.ts` is at the line cap) runs
the old and new queries on one fixture and asserts identical rows, and asserts the new query's `EXPLAIN QUERY PLAN`
has no correlated subquery and searches `messages_by_id`/`messages_by_chat_at` (never wall time, which is flaky under
the gate). The fixture holds a null chat (the churned row's shape, many versions), a type-14 placeholder sharing an id
with a message, interleaved placeholders, and a message whose versions have different `at` on either side of `since`.
`bench-messaging.ts` times the churned row, a 10-minute since, a 7-day read and a page.

**A page's bounded range.** For a page (`chat in (keys)`, a `before` cursor) `touched` is bounded on both sides, so a
big group never ranks its whole history: `at < cursor.at` (an `at` tie compared on `id`, §3.3) and `at >= lo`, where
`lo` is one probe on `messages_by_chat_at`: the `at` of the `3 × limit`-th row before the cursor in those keys (versions
and placeholders inflate rows; null when fewer exist, then no lower bound). If ranking leaves fewer than `limit` rows,
the reader probes once more from `lo`. `ranked` still joins every version of each touched pair, so the chosen version
is unchanged. An `after` page is the mirror; `around` is one of each. The bench measures a page in the largest group.

**The churn's cause.** Only the read is fixed here; the copier that wrote 13,059 versions of one null-chat row is not
left unexplained. Step 2 reads, on the copy, why `copyWhatsapp`'s dedupe re-added that row (suspects: its null `chat`
under a `=` comparison somewhere, or a `media` value alternating between passes). If found, A fixes the copier with its
case (`whatsapp-null-chat-copied-once`: two passes over a fixture null-chat row add one row); if not, A files a debt
issue with what was ruled out. The existing copies stay (D34).

**iMessage** is read live from chat.db and never written; nothing is stored. **Phone calls** (`archive/phone.sqlite`)
are unchanged.

### 3.3 The seam: messaging reads per source

`sources/shared/contract.ts` gains one optional descriptor capability. Code outside `sources/` asks for it, never a source's
name (wave 2's guard, #2599). Anything that differs per source (WhatsApp read by its app but sent through its bridge,
iMessage never signed out) is said by the descriptor, never decided by a branch in `host/`.

```ts
/** A chat source's reads for Messaging (glossary "messaging reads"). Every read bounds m.at or a (chat, …) index. */
export interface MessagingReads {
  /**
   * Each chat's newest message, name, group flag and member handles, newest first: chats whose newest message is at or
   * after `since` and before `before` (the readers' `(since, before?)`, #2642), plus every chat in `chats` whatever its
   * age (the fold names his pinned, muted and marked-unread chats here, §3.5).
   */
  chatList: (since: Date, before?: Date, options?: { chats?: string[] }) => ChatSummary[];
  /** The canonical key of any key a chat is stored or drafted under (WhatsApp folds a `@lid` to its phone JID; else itself). */
  chatKeyOf: (key: string) => string;
  /** One chat's rows newest first, strictly before/after an (at, id) keyset cursor, or centred on `around` (a read id). */
  page: (chat: string, at: { before?: Cursor; after?: Cursor; around?: string }, limit: number) => ChatMessage[];
  /** Read through live from the network's own store: his unread and marked-unread, theirs, the app's own mute/archive. */
  readThrough: (chats: string[]) => Map<string, ReadThrough>;
  /**
   * Rows past `from` in every table a chat page reads (messages, reactions, stickers, details, edit versions): drives
   * chat.changed and the search index. Not `incoming`: that one gives only a message's first row, leaves export rows
   * out, and feeds agents' `message.received`; this one must see every later row of a chat too.
   */
  changed: (from: ChangeCursor) => { chats: string[]; ids: string[]; to: ChangeCursor };
  /**
   * For a store that changes rows in place (iMessage, native WhatsApp), which `changed` never sees: one fingerprint per
   * chat with messages in the last 7 days, read live, over receipts, unread counts, edits and unsends. `chat-sync`
   * diffs two passes (§4.7). None for bridged sources: their receipts arrive on `/sync`, their edits as new rows.
   */
  inPlace?: () => Map<string, string>;
  /**
   * The store files whose change means `inPlace` may have moved (chat.db and its `-wal`; ChatStorage.sqlite and its
   * `-wal`). `chat-sync` reads them by stat (`statEveryMs`), never a watch: the apps hold them open (§4.7).
   */
  inPlaceFiles?: string[];
  /**
   * The chat a homeserver room is, for `/sync` (§4.7): bridged sources answer for the portal rooms their bridge bot is
   * in; WhatsApp answers for its portal rooms through the reverse of `whatsappRoomOf`, giving the chat key ChatStorage
   * files it under (canonical, `chatKeyOf`). Undefined for a room the source doesn't own. `chat-sync` asks every
   * descriptor and never knows which source owns which room.
   */
  chatOfRoom?: (room: string) => string | undefined;
  /** Every text version of one message, oldest first ("Edited" tap, D11); empty when it was never edited. */
  versions: (chat: string, id: string) => { at: string; text: string }[];
  /**
   * The file a chat file token names (§4.4): a message's nth file, its link preview's image or a
   * sticker, as a `ChatFile` (below).
   */
  fileOf: (chat: string, id: string, part: FilePart) => ChatFile | undefined;
}
// Descriptor gains: messaging?: MessagingReads, and callsWith?: (keys: string[], since: Date, before: Date) => SourceEvent[]
// Picture (`sources/shared/contract.ts`, interface Picture) gains: chat?: string. A group chat's own image is a Picture like any other.
```

- `Cursor = { at: string; id: string }`, `id` the read id (§ "One id rule"). A bridged read id is
  `<source>:<room>/<stream>`, a string, while its SQL orders by the integer `m.id`: the bridged reader compares an `at`
  tie on the parsed stream number, never the string (`"…/9"` sorts after `"…/10"`). The paging test covers a
  same-millisecond tie.
- `ChatFile` (`records/chat-message.ts`) is the chat reader's one file record: `{ref, kind, mime, name?, size?, width?,
  height?, present, path?}`. `SourceFile` can't carry it: `sourceFile` (`sources/shared/contract.ts`) drops `path` whenever
  the file isn't on disk, so it can't tell offloaded to iCloud (`present: false`, 410) from gone from disk
  (`present: true` and no file at `path`, 404), and it has no size or dimensions. The readers build it beside the
  `SourceFile` `read` makes, from the same row.
- `FilePart = { file: number } | "preview" | "sticker"`: `n` numbers the message's stored non-sticker files, before
  his deletions, as each `fileOf` reads them. No thumbnail part: no page carries one (a video's `thumbnail_url` stays
  archived in `message_details`, unserved).
- `ChatSummary`, `ChatMessage` and `ReadThrough` are zod records in `server/records/chat-message.ts` (new).
- `SourceEvent` (`records/source.ts`) is unchanged.

| Source (descriptor file; chat reader file) | `chatList` | `page` | Reactions, replies, edits | `readThrough` |
|---|---|---|---|---|
| Bridged (`bridgedSource`, `bridged.ts:618`; reader `sources/bridges/bridged-chats.ts`, new) | `group by chat, max(at)` over `LATEST_VERSIONS` and `stickers` on the new indexes, with `asReadOf(readHomeserverRooms())` (`bridged.ts:391`) so history the bridge backfilled before a cutover never shows twice beside the export rows; names from `chatName` | `m.chat = ? and (m.at, m.id) < (?, ?) order by m.at desc, m.id desc limit ?` over `LATEST_VERSIONS` with `asReadOf`, unioned with that chat's `stickers` rows in the same range, joined to `reactions` and `message_details` by `eventId` (read per field, §3.2); `edited` = more than one visible text version | archive tables | his `event_push_summary.unread_count` (never `notif_count`, which stays 0 once his real-app mute becomes a push rule) and `m.read` in `receipts_linearized`, ghosts' `m.read`; read-only through `withHomeserver` |
| WhatsApp (`sources/whatsapp/whatsapp-source.ts`; reader `sources/whatsapp/whatsapp-chats.ts`, new) | the window-function `sqlOf`, grouped by the chat's **canonical key** (below) | the same, keyset `(at, id)`, `m.chat in (<the chat's keys>)`; calls are its own type-59 rows (`kind: "call"` from the `call` column `sqlOf` joins), no second stream; reactions read live (§3.2); `kind` from `type` (15 sticker, 11 GIF, 3 voice) | archive tables | live `ChatStorage.sqlite`, read-only: `ZWACHATSESSION.ZUNREADCOUNT` (-1 = marked unread), `ZARCHIVED`, `ZWACHATPUSHCONFIG.ZMUTEDUNTIL`; theirs from `ZMESSAGESTATUS` (values verified in A's probe) |
| iMessage (`imessageSource`, `sources/messages-app.ts:268`; reader `sources/imessage/imessage-chats.ts`, new) | per `chat_identifier` (below): the newest `associated_message_type = 0` row over the union of its `chat` ROWIDs' `chat_message_join` rows (a tapback is never a chat's `last` and never moves its sort) | per `chat_identifier`, `associated_message_type = 0` rows over the union of its ROWIDs, `(date, guid)` keyset | tapbacks 2000–2006 add, 3000–3006 remove, 2006 with `associated_message_emoji`; replies `thread_originator_guid`; edit `date_edited > 0`; unsend = `date_retracted > 0` or edited with empty body, retracted parts in `message_summary_info` (`core/bplist.ts`); sticker `is_sticker`; voice `is_audio_message`; preview `payload_data` (`LPLinkMetadata`) | over the union of its ROWIDs: `is_read`, the max `chat.last_read_message_timestamp`, `is_archived` when every ROWID is; theirs `date_read`, `date_delivered` |
| Phone & FaceTime | no `messaging` (D6) | its calls merge into the 1:1 chat page of the same contact key, through `callsWith` (below) | | |

**One chat, one key.** A chat is what the memory reads as one chat, never a store's row:

- **iMessage** chats are keyed by `chat_identifier`, as `readImessage` keys them (`imessage.ts:114`). One handle often
  has an iMessage and an SMS `chat` row with the same identifier; the list, page, read through, `inPlace` fingerprints
  and the search index all work over the union of its ROWIDs, so one conversation is one row with one unread count and
  one page.
- **WhatsApp** files one 1:1 conversation under its phone JID and each `@lid` it later gives it (#2514). The reader
  folds them: the canonical key is the phone JID (`<digits>@s.whatsapp.net`) when one is known for a `@lid`
  (`whatsappChatKeysOf`, `whatsapp.ts:132`, and its reverse over the same `readLidPhones`/`phonesOfLids` maps), else the
  key itself. `chatList` groups by the canonical key, `page` reads `chat in (keys)`, and chat refs, chat marks and the
  search index use the canonical key only. Ids keep the key the row was archived under (§ "One id rule"), so a
  deletion still matches.
- **Export-only chats** (an import's chat key with no homeserver room, `EXPORT_ROW`): their own rows, read-only
  (`takes` all false; `open` the app's root), never folded into a room in `chat` mode; in `person` mode they merge by
  person like any 1:1 (§3.5).

**Phone & FaceTime calls in a 1:1 page.** No `calls` kind exists (`phoneSource` is `kind: "chat"`, name `phone`), so
the capability is named: `callsWith(keys, since, before)` on the descriptor (glossary "calls with"), the calls whose
other party's contact key is one of `keys`, through `deletedReadOf`. `phoneSource` gains it (`sources/phone/phone.ts`): its
chat keys are raw handles (`hasPhoneHandles`), so it keys each call's handle by `writtenContactKeyOf`. WhatsApp and
bridged sources don't have it: their calls are already in their own pages. The merge belongs to the host page read
(`host/chat-page.ts`, `readChatPage`, new): for a 1:1 chat with one handle, it keys that handle by the same
`writtenContactKeyOf` (an iMessage `chat_identifier` written `+33 6…` or `06…` keys like the call's; an email keys as
itself and matches no phone call), asks every descriptor with `callsWith`, never a name, over the page's `at` range,
and merges by `(at, id)`. The page's cursor stays one `(at, id)` keyset: the merged calls are a second ordered stream
read over the same range, so a cursor taken from either stream is a valid bound for both. Tested in
`host/chat-page.test.ts` (`chat-page-call-line`): a call from `+33 6 00 00 00 00` lands in the page of the iMessage
chat `+33600000000`; an email chat gets none.

**The rows' other parts, per source:**

| Source | Calls in `page` (`kind:"call"`, D6) | `versions` | `inPlace` | Network marks (`network`, §3.6) |
|---|---|---|---|---|
| Bridged | Notices pass the network's `callOf` (`sources/shared/networks.ts`: `lineCallOf` for LINE, `metaCallOf` for Instagram and Messenger) through `collectNotice` and `withCalls` (`sources/bridge-calls.ts`), exactly as units read them. A matched start becomes one `call: {seconds, video, missed}` message; its end notice is dropped, as `withCalls` drops it. To pair across a page edge, the reader also reads that chat's notices `CALL_CONTEXT` (12 h) past both ends of the page (`earlierCallNotices` for the older side), and returns only the page's rows. LinkedIn's bridge sends no call notices. A notice no `callOf` reads stays `kind:"system"`. Telegram: below | the archive's visible text versions for that `eventId` in rowid order, oldest first, consecutive repeats only collapsed (an A→B→A edit is 3 texts, #1928) | none (`/sync`) | his own account data, read-only through `withHomeserver`, live once double puppeting carries his app's state (PR A step 10): `room_tags` `m.favourite` (pinned, `order`) and the archive tag the bridge writes (expected `m.lowpriority`, confirmed in A's probe after L7); `room_account_data` `m.marked_unread`; a room push rule on his user that does not notify (`push_rules`, `push_rules_enable`) as muted |
| WhatsApp | its type-59 rows, already in the page (`sqlOf` returns every call as a `messages` row with its `phone_calls` details in `call`): one line per call, no merge | archive rows for `(chat, id)` in rowid order, consecutive repeats collapsed, oldest first | live `ChatStorage.sqlite`, read-only: per `ZCHATSESSION` (folded to the canonical key), `ZUNREADCOUNT` plus the max `ZMESSAGESTATUS` and count of his messages per status over `ZMESSAGEDATE ≥ now − 7 d`, and the count and a digest of that window's reactions (§3.2) | `ZARCHIVED`, `ZMUTEDUNTIL` (pin unverified, `open-questions.md`) |
| iMessage | none (Phone & FaceTime calls merge in, above) | `message_summary_info` (`core/bplist.ts` `readBplist`): its edited-content parts with their dates, each decoded like `attributedBody` (`textFromAttributedBody`), then the current text | per `chat_identifier` over `chat_message_join(chat_id, message_date ≥ now − 7 d)` of its ROWIDs: max `date_read`, max `date_delivered`, count of unread incoming (`is_read = 0`, `is_from_me = 0`), **max `date_edited` and count of `date_retracted > 0`**. An edit or unsend changes its row in place (`incomingImessage`), so without the last two no `edit`/`delete` event would fire and the search index would keep the pre-edit text | `is_archived` |

**Telegram calls.** PR A adds `telegramCallOf`, written from the pinned bridge's own call-action strings
(`handletelegram.go:530-544`, cited in `open-questions.md`) and tested on made-up notices. `callOf` is also what units
read, and `archive/telegram.sqlite` already holds 1,605 messages, so "no unit changes" is not assumed: A's step 2 counts,
read-only on a copy, the notice rows in `telegram.sqlite` that `telegramCallOf` reads as a call. If the count is 0,
nothing is re-processed. If not, `telegramCallOf` is wired into the chat reader only and units keep reading Telegram
with no `callOf`, with a debt issue for his OK (it would re-cut those days), like the iMessage tapbacks below.

**Reaction memory.** The owner's 10 Dec decision (§1.2) supersedes the earlier tapback-unit exclusion.
`readImessage` classifies tapbacks once, drops removals, and supplies the target id and words; `readBridged` reads
active archive reactions, joining targets without a since bound; `readWhatsapp` reads active receipt metadata from
ChatStorage read-only and folds lids. Units format all three alike. No historical archive is reprocessed.

**Files under the 800-line cap** (fallow enforces it; `matrix.ts` is at 800, `whatsapp.ts` 733, `bridged.ts` 655,
`events/events.ts` 751). Everything A adds goes into new files, after pure moves:

- `sources/matrix.ts` splits flat, matching the existing `matrix-*` names: `sources/matrix/matrix-homeserver.ts` (reads, room
  features, receipts, unread, avatars, `readOwnerAccount`, and the new `/sync` and `/join` calls), `sources/matrix/matrix-login.ts`, and `sources/matrix/matrix-send.ts`
  (`MATRIX_SEND`); `matrix.ts` keeps what is left. `matrix.test.ts` (800 lines) splits along the same lines in the same
  step. `scripts/imports.test.ts` re-pins `running(MATRIX_SEND)` to
  `sources/matrix/matrix-send.ts`. No `sources/bridges/` folder: the bridge family stays flat in `sources/`. The audit (report item 7) recommended one;
  A keeps it flat on purpose because the existing `matrix-*`, `bridged*`, `bridge-calls.ts` and `networks.ts` files, and
  the `scripts/imports.test.ts` pins on them, are already flat, and a folder move in the same PR as behaviour changes
  would bury the split's review in import churn. A's docs step writes this reason into `docs/architecture.md` ("The
  code"), so the next audit doesn't reopen it; a folder is a later pure move if the family grows.
- New readers beside their sources: `sources/bridges/bridged-chats.ts` (page, list, read through, versions, network marks, call
  pairing), `sources/bridges/bridged-details.ts` (reactions, stickers and details copy and the backfill),
  `sources/whatsapp/whatsapp-chats.ts` (page, list, read through, `inPlace`, chat keys), `sources/whatsapp/whatsapp-details.ts`
  (details copy and the one-time fill), `sources/imessage/imessage-chats.ts`. `bridged.ts` and `whatsapp.ts` gain
  only the calls into them.
- Tests sit beside the new readers (`whatsapp.test.ts` is at 767 non-blank lines of the old linter's 800, `matrix.test.ts` at
  773, `bridged.test.ts` 683): `bridged-chats.test.ts`, `bridged-details.test.ts`, `whatsapp-chats.test.ts`,
  `whatsapp-details.test.ts`, `whatsapp-window.test.ts`, `imessage-chats.test.ts`. The old test files gain nothing.
- `events/events.ts` gains nothing but the `ListenedSource` rename: `chat.changed` is served from `host/` (§4.7). The
  rename also touches its other users (A step 1 lists them): `events/ended-calls.ts`, `host/matter-waits.ts`,
  `desk/store/desk-writes.ts`, `desk/test-support/test-desk.ts` and the tests that cast to it (`events/events.test.ts`,
  `desk/wakes/matter-net.test.ts`, `wait-on-payments.test.ts`, `wait-on-own-messages.test.ts`).

**What he deleted, applied once, in `memory/`.** A deletion (`Deletions`, `memory/deletions.ts`) is three things: a
whole message gone (`isGone`), cut words (`cutsOn`, `blankCuts`) and a file gone on its own (`fileRefOf`).
`deletedReadOf` wraps a `(since, before) => SourceEvent[]` reader and cannot wrap a page, versions or search hits, so
the chat reads use one applier, `chatMessagesShownOf(source, messages, deletionsNow())` in `memory/chat-deletions.ts`
(new), built on `deletedWordsOf` and `messageRefOf` exactly as `deletedEventsOf` is:

- a message whose ref (`messageRefOf(source, id)`, or its bare id) is gone is dropped from the page, never shown as
  "deleted";
- **the page's `text` is `read`'s text, byte for byte.** A cut is offsets and a digest on the text `read` gives, so each
  chat reader builds `text` with the function `read` uses for that id, shared, never re-written (WhatsApp's
  `iif(type = 8, '', text)` and notices; iMessage's `readImessage` text path, `textFromAttributedBody` included; a
  bridged version's body). Otherwise no cut applies there;
- its `text` passes `deletedWordsOf`, so cut words never show;
- **a cut or gone message shows nothing built beside it** (`isCut`'s rule, `memory/deletions.ts`: "a text built beside
  it, a clip of it, shows none"). `blankCuts` blanks only where the digest matches the text at the cut's offsets, so it
  cannot blank an earlier version, a link title or any other string. So a message with any cut has no earlier versions
  (`versions` answers empty; `edited` keeps its `at`), `link: null`, `voice.transcript: null`, and its files keep no
  `name`;
- **reply quotes**: `replyTo.preview` is the parent's text after the same applier. A cut parent gives `replyTo` with no
  `preview`; a gone parent gives `{id, gone: true}`, no sender and no preview, shown as "Deleted";
- each file whose `fileRefOf(file.ref)` is gone is dropped (and its token, §4.4, answers 404);
- the list's `last.preview` is the shown text of the newest message left after the applier, never the raw row;
- a page's `earlier`/`later` cursors are built from the raw rows **before** the applier, so a dropped message never
  breaks paging; a page may hold fewer than `limit` rows (`isStart` says when it is the end).

The thread read, the list fold, `read_message_versions`, `/chat-files` and search (§3.9) all call it.
`chat-read-applies-deletions` covers a whole deletion, a cut, and a file deleted on its own across pages, versions,
search, list preview, reply quotes and files. A message deleted by others (`deleted`) keeps the archive's text and is shown muted.

### 3.4 What is listed

- Only sources with `messaging` reads are listed. Mail never has them (D5).
- A handle with only calls has no chat, so it is never listed (D6).
- Calls show inside the conversation as `CallLine`s on every source that reports them: WhatsApp (its type-59 rows), Phone
  and FaceTime (merged into the 1:1 page), LINE, Instagram, Messenger and Telegram (their bridges' call notices, §3.3).
- Life's own chat has no messaging reads, so `isLifeOutput` needs no change.
- His card-sent messages show as his own, which is true.

### 3.5 Chat list fold (host) and merged rows

The fold lives in `server/host/chat-list.ts` (new), `readChatList`. It belongs in `host/` because it reads the chat
marks (§3.6, writer in `host/`). `memory/` never reads them.

**One cached all-time fold.** At 10 years there are about 4,000 chats, so the fold holds every chat (one
`ChatSummary` each, about 1 MB) and `read_chat_list` pages slice it. So a pinned, muted or marked-unread chat that has
gone quiet is always in the fold and pinned-first always holds, and `before` pages are slices, never a second read.

The fold, in order:

1. Each enabled source's `messaging.chatList(epoch, undefined, {chats: <chats named in chat marks>})`: every chat once.
   The epoch is safe only here: the gateway calls it once per cold fold over the `(chat, at)` index, never the desk.
   `.claude/rules/sources.md`'s "never pass `new Date(0)`" gains this one exemption in A (gateway list reads over the
   `(chat, at)` index; desk-polled readers are not exempt), so a later desk caller doesn't copy it.
2. Plus `readThrough` for every chat with a message in the last 30 days (older ones show read, `docs/sources.md`'s
   720 h threshold), and for every chat marked in Life.
3. Plus chat marks and read-through (§3.6), each stored key folded through its source's `messaging.chatKeyOf` at read.
   A WhatsApp `@lid` that later gains a phone mapping (the bridge's lid map or the address book) then folds to the new
   phone-JID row, so marks, read-through and card chat keys stored under the old canonical `@lid` ref still apply; when
   two stored keys fold to one, their marks fold by the merged-row rules below and `readInLifeThrough` takes the later.
   The search index stores the archived key and folds hits the same way. Tested in `whatsapp-chats.test.ts`
   (`whatsapp-lid-key-drift`): marks written under a `@lid` ref apply to its row after a phone mapping appears.
4. Plus open typed or agent cards per chat: `openCardsByChat` (new, `memory/draft-contest.ts`), a plain read of open
   cards keyed `${channel} ${draft.chat}`, each key folded through that source's `messaging.chatKeyOf` in the host, so
   a WhatsApp draft naming a `@lid` lands on its phone-JID row. Not `heldChatOf`: that is the contest rule for one new
   card, and it throws when the asker's own card holds the chat.
5. Plus `chatMessagesShownOf` on each `last` (§3.3).
6. **Merged** (`merged: true`): a 1:1 chat whose handle resolves to one person (`readPeople().resolve`) joins a
   `person:<id>` row with its newest chat's `last`. Groups and unresolved handles stay per chat.
7. Sorted by one key per item: `[pinned ?? Infinity, -Date.parse(last.at), ref]`. Archived chats only under
   `archived: true`. A page's `earlier` is that key of its last row; the next page is the rows after it.

Typing is not in the fold and not in the answer: it reaches the phone only as `chat.changed` (§4.7).

**`unread`**, per chat: the incoming messages after the later of the network's read through and his
`readInLifeThrough`, counted from the page reader's rows (bounded by the `(chat, at)` index from that point), capped by
the network's own count when it keeps one. Where the network keeps none (a bridged room his account hasn't joined: its
`event_push_summary` and his `m.read` exist only in the 18 of 273 rooms it joined), the network's side is his own newest
message in the chat (a reply means he read what came before). `unreadFrom: "network" | "life" | "his reply"` says which
bound won. Tested in `host/chat-list.test.ts` (`chat-unread-bounds`): network count lower, Life read further, an
unjoined room with and without his reply, and a room muted in his real app (its `unread_count` still counts).

**A merged row's marks** are its member chats' marks, folded (the phone writes them to every member chat in one
`change_chat_marks {chats}`, §4.6, §10.2):
`pinned` the smallest member order, `mutedUntil` the latest (`"always"` wins), `markedUnread` if any member is,
`archived` only when every member is (so a live chat never hides behind an archived one). Its `unread` is the sum of
its members' (`merged[].unread`). Switching back to `chat` rows shows each chat's own marks, which are what was written.

**Cache, not a table.** One in-process cache in the gateway, and one `version`, both keyed by everything folded:

- each source's own end position, read by the gateway itself: it keeps its own `messaging.changed` cursor per source
  and calls `changed(from)` on each list read (rows past the cursor only, an index range: nothing at rest). Never
  `chat-sync`'s `cursors` table, so the list keeps moving while `chat-sync` is down or slow and the archive copies;
- `chat-marks.json`'s `seq` and `chat-read-through.json`'s `seq` (§3.6);
- the people stamp: `readFileStamp` (`core/files.ts`) of each file `readPeople` (`memory/who.ts:484`) reads (truth's
  people, the Contacts lines, `memory/people-inferred.jsonl`, his corrections, the lid map) and of `PERSON_PICTURES`.
  No people version exists today; A adds this one function, `peopleStampOf`, beside `readPeople`;
- the decisions stamp (`DECISIONS`, cards open or settled);
- `chat-changes.sqlite`'s newest `seq` over rows that are not typing (receipts, in-place unread changes, network reach,
  §4.7). While `chat-sync` is down, in-place changes wait for it (the archive's rows still move the list).

So an in-place unread change (iMessage `is_read`, WhatsApp `ZUNREADCOUNT`), a card or a network reach change moves the
version, and `ifNot` never answers `unchanged` over a stale count or draft (`chat-list-version-moves-in-place`).

**A miss recomputes only the chats that moved**, never a source's whole fold: `changed(from)` already names its
`chats`, and the fold re-reads only those through `chatList(now, undefined, {chats})` and their `unread`, plus the chats
an in-place, marks or cards change names. WhatsApp moves about every 5 s, and its all-time window `chatList` measured
0.25 s today (about 0.75 s at 10 years), so a whole-source recompute per arrival would fail the 250 ms cold budget by
design. A people-stamp change re-folds merged rows only (no source read). Only a cold start or a `reread` reads every
source all-time. The bench measures a one-chat miss on WhatsApp.
`// ponytail: process cache; a derived chat-list table if the 250 ms cold budget fails at 10 years.`

### 3.6 Chat marks (Life-only state)

`LIFE_STATE_DIR/chat-marks.json` is written whole (`writeWhole`) under `oneAtATimeAcross` by one writer,
`changeChatMarks` (`server/host/chat-marks.ts`). The schema is in `server/records/chat-marks.ts`. It is state, not
memory and not rebuildable, so it is listed in `.claude/rules/derived.md` "State: keep it". It carries `seq`, raised by
each write, and `changed: [{seq, scope}]`, the last 200 scopes written, which the held poll turns into `marks` events
(§4.7).

**Action log.** Pin, mute, archive, marked unread, hide and notify are each one `recordOwnerChange` line for
`read_action_log`, whose `allowedBy` names the app that made it: `"his tap in <client name>"`, the OAuth client of the
sign-in (`readerOf`, `host/http/mcp-tool.ts`). A has no `phone` claim, and `change_chat_marks` is served to any app on
his token (§4), so a pin made by his Claude or ChatGPT connector reads as that app's, never as his phone tap.
`OwnerChange.act` is the strict `z.enum(["setting", "directory"])` (`core/owner-changes.ts:16`): A widens it to
`"chat-marks"` and updates the file header's list of writers.

**Read in Life lives in its own file.** `readInLifeThrough` is kept in `LIFE_STATE_DIR/chat-read-through.json`
(`{seq, chats: {<chat ref>: {at, id}}}`), written whole by the same writer, `changeChatMarks`, under the same lock, so
a merged change still lands on every member or none. So reading a chat never rewrites `chat-marks.json`: the held poll
(which waits on `chat-marks.json`) is not woken by every chat open, and the list cache recomputes only that chat's
`unread`, never the fold. An advance writes no action-log line and emits no `marks` event (his phone made it): reading
a chat is a read, not an act, and a line per chat open would grow `owner-changes.jsonl` without bound while
`readOwnerChanges` reads it whole. An advance that also clears `markedUnread` writes `chat-marks.json` too (one `marks`
event; it is a mark). An unhide writes no line. **Stale entries drop out:** each write of `chat-read-through.json`
drops entries at or behind the network's own read through for that chat (read in the same write's `readThrough` call),
so the file holds only chats where Life read further than the network, and it never counts against the marks
ceiling. Its cost: one whole write of a small file per advance, at most one every 2 s per open chat.

- The `person` scope takes `notify` only; any other field with `person` is refused ("Marks are per chat"). A merged
  row's marks are written to its member chats, all in one write (`chats`, §4.6, §3.5).

```json
{
  "seq": 412,
  "changed": [{ "seq": 412, "scope": "chat:whatsapp|33600000000@s.whatsapp.net" }],
  "chats": {
    "chat:whatsapp|33600000000@s.whatsapp.net": {
      "pinned": 1, "mutedUntil": "2026-12-10T08:00:00.000+07:00", "archived": false, "markedUnread": false,
      "hidden": ["whatsapp:33600000000@s.whatsapp.net/3EA1F0"], "notify": "quiet"
    }
  },
  "people": { "person:ben-carter": { "notify": "off" } },
  "sources": { "line": { "notify": "on" } }
}
```

- `pinned` is an order (1 is the top), so his pin order survives.
- `mutedUntil` set to `"always"` means muted until he unmutes.
- `hidden` holds at most 500 read ids per chat (delete for me).
- `notify` is one of `on`, `quiet` or `off` (§8).
- Ceiling: 4,000 chats with a mark in `chat-marks.json` (read-through entries are not counted). Past that,
  `changeChatMarks` refuses a new mark (read on open still works), and the file split is a debt issue.
- The network's own marks are shown beside Life's as `network` and never overwritten. Their readers are in §3.3's
  second table: WhatsApp archived and muted, iMessage archived, and for bridged chats his Matrix tags, marked-unread and
  room push rules. Those bridged marks exist only once double puppeting is on **and** `tag_only_on_create` and
  `mute_only_on_create` are false (PR A step 10): with either flag left true, a mute or pin made in the real app after
  the room exists is dropped by the bridge (`portal.go:5146-5153`).

### 3.7 Chat pictures

`Picture` (`sources/shared/contract.ts`) gains an optional `chat`, and each source's existing `pictures()` also gives its
group chats' own images (bridged: portal `avatar_mxc` of non-DM rooms via `mediaOf`; WhatsApp: `ZWAPROFILEPICTUREITEM`
for `@g.us`; iMessage: `chat.properties` `groupPhotoGuid` → `attachment.filename`). `writePersonPictures`
(`memory/person-pictures.ts`, hourly), which already reads `pictures()`, writes a `chat` picture as the same 216 px
JPEG under the same digest id, and the index (`PERSON_PICTURES`, `memory/party.ts`) gains `chats: {"<chat ref>": id}`.
A source whose read fails keeps its `chats` entries and files, as `mergeFailedPictureSources` already keeps its
`people` (tested: a source failing for one pass keeps its group pictures).
Delivery is the existing `read_person_pictures`, his token only. The stacked fallback uses members' person pictures,
which needs no new data.

### 3.8 Voice-note words with timings

- The voice server's `POST /voice-notes/transcript` adds `words: TimedWords` to its answer. The schema already exists
  at `apps/voice-server/src/routes/common.ts:71`. Files to change: `routes/voice-notes.ts`, `openapi.json`, and
  `voice-server-contract.test.ts`.
- A second ask with the same key answers from the voice server's stored hearing at no new Scribe cost. This is unit-tested
  (PR B tests, case `voice-note-words-timed`) and verified live in PR B (L11).
- **Life stores nothing new.** `memory/files.jsonl` keeps `text` as today. Timings are fetched on play through
  `read_voice_note_words` (§4.5), so old notes get timings too.
- If the voice server's stored hearing predates word times, the first play re-hears that one note. The cost is bounded
  by what he plays, and it is logged as spend.

### 3.9 Search index (derived)

`derived/chat-search.sqlite` is built by `server/memory/chat-search-index.ts`. It is not memory, it is rebuildable
(delete the file), it is kept out of exports and backups (`KEPT_OUT`, `host/export.ts`, as INDEX is), and Life's output
never enters it, because only messaging sources are indexed. It opens with `pragma secure_delete = on` and runs an FTS
`optimize` after each deletion re-index, so cut words don't linger in free pages. Its own `cursors` table duplicates
`chat-changes.sqlite`'s on purpose: each derived file is rebuilt alone (delete one, only it restarts).

```sql
create virtual table if not exists hits using fts5(text, source unindexed, chat unindexed, id unindexed, at unindexed,
  tokenize = 'unicode61 remove_diacritics 2');
create virtual table if not exists hits_thai using fts5(text, source unindexed, chat unindexed, id unindexed,
  at unindexed, tokenize = 'trigram');  -- unicode61 doesn't segment Thai
create table if not exists cursors (source text primary key, cursor text not null);
create table if not exists applied (digest text not null);  -- the deletions the indexed text was blanked with
```

- **What is indexed is what is shown.** Each row's text is `chatMessagesShownOf`'s (§3.3) at write: a gone message is
  not indexed, cut words are blanked, so a cut word never matches and `snippet()` never prints it. When deletions change
  (their digest differs from `applied`), the next pass re-indexes every ref the deletions name (a handful) and stores
  the new digest. Between a deletion and that pass, a read drops any hit whose ref is gone or cut now
  (`deletionsNow()`), so nothing deleted is ever answered.
- **Hidden:** the index holds no chat marks (§3.5: `memory/` never reads them). `search_chat_messages`
  (`host/http/tools/messaging-tools.ts`) drops his hidden ids at read, as it drops deleted ones; search has no "show
  hidden".
- **Routing, one rule for both sides:** every row goes into `hits`; a row with any Thai-script character also goes into
  `hits_thai`. A query with any Thai-script character reads `hits_thai` only, else `hits` only. So a mixed Thai and Latin
  message is found by either kind of query. A Thai query of 1 or 2 characters (trigram needs 3) reads `hits_thai` with
  `text like '%' || ? || '%'`, newest first, limit 30, measured in A's bench.
- **Order:** newest first, keyset `(at, id)`. One order serves both tables (merged by `(at desc, id desc)`), and
  `earlier` is the last hit's `(at, id)`, so pages never skip or repeat a hit, also when a newer message lands. No bm25:
  scores from two FTS tables are not on one scale, and a chat search is read by time.
- **Fill:** incremental from each source's `messaging.changed` cursor and its `inPlace` diffs (an iMessage edit or
  unsend re-indexes its chat's rows edited in the last 7 days), run by `chat-sync` (§4.7). An edit re-indexes its id. At
  rest it reads 0 rows a night. First build is about 600k rows, once, **in slices** of 5,000 rows per transaction on
  its own timer, yielding between slices, never inside the `/sync` loop, so typing and receipts keep their budget while
  it builds (the cursor after each slice makes it resumable).
- **A source turned off leaves the index.** Each pass drops the rows and the cursor of any source no longer enabled
  (its text is no longer Life's to search), then `optimize`. Tested: turning a fixture source off removes its hits.
- **A hit is checked at answer.** A message deleted in Messages.app (its chat.db row gone), or edited or unsent outside
  the 7-day `inPlace` window, would stay indexed. So `search_chat_messages` reads each of its at most 30 hits back
  through its source's `messaging.page(chat, {around: id}, 1)` (one index probe each, measured in the bench against the
  50 ms budget) and drops one whose id no longer comes back or whose shown text no longer contains the match. The index
  row itself is corrected when `chat-sync` next touches that chat.
- **Queries are quoted.** `q` never reaches `MATCH` raw: it is split on whitespace, each token wrapped as an FTS5
  string (`"` doubled inside, then `"…"`), joined by spaces (implicit AND), so `"`, `-`, `NEAR`, `*`, `:` and
  parentheses are words, never syntax. An empty query answers no hits. Tested (`chat-search-query-quoted`): each of
  those characters and `NEAR` alone answers hits or none, never an FTS5 error.
- **Size:** about 30 MB at 600k messages.
- **Why an index rather than the units index:** units lag up to a day and only find chat-days, which is weaker for
  D28.

---

## 4. Contracts

All new tools live in one family file, `server/host/http/tools/messaging-tools.ts`, registered beside the others. Each
is declared `connectorTool({ isHisOnly: true, surfaces: ["connector"], isOffered: () => some enabled source has
messaging })` (enabled, never merely declared: `messaging` is a static capability on the WhatsApp, bridged and iMessage
descriptors whether he turned them on or not, so "some source has it" would always be true and the exception below would
test nothing), except `read_chat_list`, which has no `isOffered`: `host/http/mcp-tool.ts` doesn't register a tool whose `isOffered` is
false, so on a fresh install the phone's first read would fail as an unknown tool and show "Couldn't open" instead of
"Connect your chats on your Mac" (§10.2). With no messaging source it answers `{ "version": …, "networkReach": [], "chats": [],
"earlier": null, "unreadChats": 0, "archivedCount": 0 }`, which the phone maps to that state (A test
`chat-list-offered-with-no-source`). So:

- None is on the `reads` surface or at the desk door.
- A paired agent is refused `NOT_HIS`. Agents keep `read_chats` unchanged.
- **Every app on his token gets them**, not only his phone: `isHisOnly` refuses only an agent's claim (`readerOf`,
  `host/http/mcp-tool.ts`), so his Claude and ChatGPT connectors, over the public tunnel (`host/http/server.ts`), read
  his chats unredacted and hand them to Anthropic or OpenAI. No check tells his phone from his other apps today, and
  this feature adds none (a new auth seam for a path SECURITY already names for the IBAN, and he trusts his models): S1,
  S2 and the `acts-and-sends.md` lines say so (§11.2, §11.3). `messaging-his-only` pins it: a non-agent app client that
  is no paired phone is served, an agent's token refused.
- `connector-tools.test.ts` pins the list.
- A new test asserts each Messaging tool is his-only and absent from the door.

Shapes are zod in `records/chat-message.ts`. Each answer is recorded as a wire fixture (`expectWire`,
`server/test-data/connector/wire-fixture.ts`) that Kit decodes (#2640).

**Fields that arrive with PR B.** The examples below show the contract after B. A ships every other field; these are
absent from A's zod records (not optional, not defaulted: A's records lack the keys, so A's fixtures lack them), and B
adds them as required keys and re-records the `read_chat_list` and `read_chat_page` fixtures in the same PR
(`expectWire` fails until it does). C merges after B, so Kit decodes B's fixtures and never sees A's shape.

| Field | In A | Added by B (step) |
|---|---|---|
| `owner` {`languages`, `translateInto`} (list) | absent | step 7 (truth schema); `languages` is `null` while his entry has none (nothing translated, §6.1) |
| `owner.sendsFromHere` (list) | absent | step 3: the caller's `isHisPhone`; false shows "Pair again to send from Messaging" (§5.1) |
| `languages` (thread `chat`) | absent | step 7: the person's `languages` (1:1) or each member's first, by count (group), from truth; data, never a guess. The phone's one derivation of the chat's language reads it (§6.3) |
| `open` {`url`, `label`, `fallback`} (list row, thread `chat`) | absent | step 12 (`chatOpenOf`); `fallback`, the app's root from §9.2's Fallback column, is sent exactly when `url` is `https` (the phone gates and falls back on it), absent for a custom scheme |
| `signals` (thread `chat`, list rows, `merged[]` entries) | absent | step 5: his `messaging.readReceipts[source]` and `messaging.typing[source]` switches, which decide whether the phone calls `read` and `typing` at all (§10.4, §10.5) |
| `takes` (thread `chat`) | today's `ChatTakes` from `takes(chat)`: `file`, `mentions`, `reaction`, `reply` only | step 5: `edit`, `unsend`, `typing`, `readReceipts`, `maxText` |
| `takes` (list rows, `merged[]` entries) | absent | step 5: `{readReceipts}` only, from the same `takes(chat)` (§4.1 "Receipts from the list") |
| `draft` (list) | `{decision, by: "agent", preview}`: only agent cards exist (`openCardsByChat`) | step 9: `by` gains `"suggestion"` |
| `draft` (thread) | `{decision, by: "agent", bubbles: [<the card's text>], onMessage}`, one bubble | step 2 (`bubblesOf`, several bubbles) and step 7 (`translations`) |
| `watch` (thread request) and its lease, `derived/chat-leases.json` | absent: its only readers, iMessage typing and arrival suggestions, are B's | with iMessage typing (§4.7 step 6) |
| `voice` {`durationMs`, `transcript`, `state`} (thread message) | absent: no A step reads them | with voice-note words (§3.8): `transcript` from `memory/files.jsonl`'s `text`, `durationMs` from the voice server's hearing |
| `sentByCard` (thread message) | absent: needs a decision ↔ sent id read | with typed cards (§5.1), from the sent ids `sendOnAnswer` records |

Paging is keyset only, never `OFFSET`. Cursors are opaque base64 JSON:

- one chat: `{at, id}`
- merged: `{<chat ref>: {at, id}}`, a k-way merge, each chat on its own keyset
- the chat list: the sort key of the page's last row, `{pinned, at, ref}` (§3.5)
- search: `{at, id}` of the last hit (§3.9)

Every `id` in an answer, a cursor or a request is a chat message id as `read` gives it (§ "One id rule", at the top).

### 4.1 `read_chat_list` (read)

Request:

```json
{ "merged": false, "sources": ["whatsapp", "line"], "archived": false,
  "before": null, "limit": 50, "ifNot": "v_8c1e" }
```

- `sources` absent means all.
- `limit` is at most 100.

Answer when `ifNot` matches: `{ "version": "v_8c1e", "unchanged": true }`, the same as the existing versioned reads.

Full answer:

```json
{
  "version": "v_9a02",
  "owner": { "languages": ["en", "fr"], "translateInto": "en" },
  "networkReach": [{ "source": "whatsapp", "label": "WhatsApp", "state": "ok", "unread": 3 },
            { "source": "telegram", "label": "Telegram", "state": "signed_out", "why": "Telegram is signed out" }],
  "chats": [{
    "ref": "chat:whatsapp|33600000000@s.whatsapp.net", "source": "whatsapp", "name": "Ben Carter",
    "isGroup": false, "members": 2, "merged": null,
    "picture": { "id": "p_3f9a" },
    "last": { "id": "msg:whatsapp|whatsapp:33600000000@s.whatsapp.net/3EB0A1", "at": "2026-12-09T09:12:00.000Z",
              "fromMe": false, "senderName": "Ben", "kind": "text", "preview": "See you at 8", "deleted": false },
    "unread": 2, "unreadFrom": "network",
    "marks": { "pinned": null, "mutedUntil": null, "archived": false, "markedUnread": false },
    "network": { "archived": false, "mutedUntil": null, "pinned": null, "markedUnread": false },
    "draft": { "decision": "dec_7d", "by": "agent", "preview": "8 works, see you there" },
    "open": { "url": "whatsapp://send?phone=33600000000", "label": "Open in WhatsApp" }
  }],
  "earlier": "eyJ…",
  "unreadChats": 4, "archivedCount": 12
}
```

- `unreadChats`: over every listed chat, not only this page, the chats (merged rows when `merged`) with `unread > 0`
  or `markedUnread`, not muted and not archived in Life; it is the Messaging tab's badge (§8.3). `archivedCount` is
  the "Archived (N)" row's N, over the `sources` asked (a filtered list counts its networks' archived chats).
  `networkReach[].unread` counts messages per source in chats neither muted nor archived in Life, and is the filter
  chips' number only.
- `picture` for a group with no image: `{ "stack": ["p_1","p_2","p_3"], "more": 4 }`.
- A merged row has `"ref": null`, `"person": "person:ben-carter"` and
  `"merged": [{ "ref": "chat:whatsapp|…", "unread": 1, "last": { "id": "msg:…", "at": "…" } }, { "ref":
  "chat:imessage|…", "unread": 1, "last": { "id": "msg:…", "at": "…" } }]`, so the phone can zero one member's count
  and name each member's own newest message as its `readThrough` (§10.2 Read, §10.4 read on open). `chat.changed`
  always names a `chat:` ref; the phone updates the merged row holding it (and that member's `last` from `newest`).
- **Receipts from the list.** Every row, and every `merged[]` entry, carries `lastIncoming` (`{id, at}` of its newest
  message from someone else, or null; A) and, from B step 5, the same `signals: {readReceipts}` and `takes:
  {readReceipts}` as the thread's `chat` (§4.2). So the Read swipe and "Mark read" decide and address a receipt from
  the row alone, by the page's rule (§10.4), with no thread read per swipe.
- `unread` counts incoming messages after the later of the network's read through and `readInLifeThrough`, capped by
  the network's count; `unreadFrom` says which bound won (§3.5). `markedUnread` shows a dot.
- No `typing` here: typing reaches the phone only as `chat.changed` (§4.7), so the cached answer never holds it.
- `preview` is cut at 120 characters. A file's preview is its kind word ("Photo", "Voice message, 0:08").
- `draft.by` is `agent` or `suggestion`.
- `network` holds only the marks that source's reader can see (§3.3); an unseen one is null, never false-as-fact.

**`networkReach`, a pure mapping of the integration's own state** (glossary "network reach"; not `reach`, how to reach a
person, `memory/reach.ts`). `host/integration-health.ts` already decides each integration's state once
(`integrationHealthOf` over `integrationFactsOf`, as Settings and the status snapshot read it). `networkReachOf`
(`host/network-reach.ts`, new) only maps that answer, and shares one working rule with `bun life bridge`'s status
(`host/messaging-status.ts`, which counts `connecting` as working): `isIntegrationWorking(state)`, moved into
`integration-health.ts` and read by both, so Messaging, Settings and the CLI never disagree (named apart from the desk's
`isWorkingOf`, `desk/wakes/hand-out.ts:43`, an assignment at work):

| `integrationHealthOf` state | `networkReach.state` | `why` |
|---|---|---|
| `working`, `connecting` (nothing read yet: a freshly connected, quiet source must not mute Send with no why) | `ok` | |
| `waiting_on_user` (a requirement unmet: a bridge sign-in, Full Disk Access) | `signed_out` | its own `why` |
| `broken` (unreadable, bridge down), `off` | `down` | its own `why` |

- Reads and sends come from the facts already there, no new field: WhatsApp's integration is its bridge's, and
  `integrationFactsOf` (`host/integrations.ts`) already carries `read.ok` and `bridgeDown`. A source whose facts say
  read ok but bridge down answers `down` with `"reads": true` (the phone mutes Send and chat acts but keeps the page).
  No branch on a source's name anywhere in `host/`.
- `chat-sync` computes it **on its own 30 s timer**, never in the `/sync` loop and never awaited by it, and writes it to
  `chat-changes.sqlite` (§4.7); `read_chat_list` reads the stored row, so it never waits on a bridge check
  (`latestBridgeChecks`'s first read can take up to 10 s, `host/bridge-check.ts:131`). Before the timer's first run there
  is no row and `networkReach` answers `ok`.
- **Narrowed to the network facts.** The full `readIntegrationReads` (`host/integrations.ts:74`) also reads gog's
  accounts, the 6 h Google grant probes and the voice server, whose caches are per process: run in `chat-sync` it would
  repeat those outbound calls in a second process. So A splits out `readNetworkIntegrationReads` (the bridge checks,
  the archive's failing stores, each source's read state), which `readIntegrationReads` itself calls (one read, no
  copy), and `chat-sync` builds facts for messaging sources only through `networkIntegrationsOf` over it.
- A network reach change moves the list's version and emits `chat.changed` with `changes: ["networkReach"]` (§4.7).
- Mac asleep is never a network reach state: the phone reads it from its one out-of-reach state, `LifeStore.isOutOfReach`
  (§10.3); the server never sends it.

### 4.2 `read_chat_page` (read)

Request, with exactly one of `chat` or `person`:

```json
{ "chat": "chat:line|!abc:life.local", "person": null,
  "before": null, "after": null, "around": null, "limit": 50, "watch": true }
```

- `limit` is at most 60.
- `around` is a message id. It opens a page centred there, for a search hit, a reply jump or a deep link.
- `watch: true` (from PR B; absent in A, whose records lack it) means the page is open. It takes a 60 s lease that drives iMessage typing (§4.7 step 6) and arrival
  suggestions for that chat. The phone renews it every 45 s while the page is in front, with the lightest read,
  `{chat, after: <newest>, limit: 1, watch: true}`, so a quiet open chat keeps its lease.

Answer:

```json
{
  "chat": { "ref": "chat:line|!abc:life.local", "name": "Mai", "isGroup": false, "members": 2,
            "picture": { "id": "p_1c" }, "languages": ["th"],
            "open": { "url": "line://", "label": "Open LINE" },
            "takes": { "file": true, "mentions": true, "reaction": true, "reply": true,
                       "edit": { "maxAgeS": 900, "maxCount": null }, "unsend": { "maxAgeS": 172800 },
                       "typing": true, "readReceipts": true, "maxText": 65536 },
            "signals": { "readReceipts": false, "typing": false },
            "sendVia": null, "networkReach": { "state": "ok" } },
  "messages": [{
    "id": "msg:line|line:!abc:life.local/48211", "chat": "chat:line|!abc:life.local",
    "at": "2026-12-09T09:12:00.000Z", "fromMe": false,
    "sender": { "ref": "person:mai", "name": "Mai", "picture": { "id": "p_1c" } },
    "kind": "text", "text": "สวัสดีค่ะ",
    "edited": { "at": "2026-12-09T09:13:00.000Z", "versions": 2, "approximate": false },
    "deleted": null,
    "replyTo": { "id": "msg:line|line:!abc:life.local/48190", "senderName": "You", "kind": "photo", "preview": "" },
    "reactions": [{ "key": "❤️", "count": 1, "mine": false, "names": ["Mai"] }],
    "files": [{ "token": "cf_AbX0…", "kind": "photo", "mime": "image/jpeg", "name": "IMG_1.jpg",
                "size": 182000, "width": 1170, "height": 2532, "present": true }],
    "link": { "url": "https://example.com", "title": "…", "description": "…", "image": "cf_Qm7c…" },
    "sticker": null,
    "voice": { "durationMs": 8200, "transcript": "…", "state": "ready" },
    "call": null,
    "delivery": null,
    "sentByCard": null,
    "hidden": false
  }],
  "earlier": "eyJ…", "later": null, "isStart": false,
  "readThrough": { "mine": "msg:line|line:!abc:life.local/48211", "theirs": "msg:line|line:!abc:life.local/48190",
                   "delivered": "msg:line|line:!abc:life.local/48211" },
  "draft": { "decision": "dec_7d", "by": "agent", "bubbles": ["…"], "translations": ["…"], "onMessage": null }
}
```

| Field | Values and meaning |
|---|---|
| `kind` | `text`, `photo`, `video`, `voice`, `sticker`, `gif`, `file`, `link`, `call`, `system` |
| `delivery` (his messages) | `sent`, `delivered`, `read`, or null |
| `sentByCard` | the decision ref when one of his cards sent it |
| `deleted` | `{ "at": … }` when its sender deleted it for everyone; the text is still the archive's copy (an iMessage unsend: empty, since chat.db clears it and Life doesn't archive iMessage) |
| `hidden` | his delete-for-me; the phone hides it unless "Show hidden messages" is on in that chat's info sheet (§10.4) |
| `call` | `{ "seconds", "video", "missed" }` |
| `sticker` | `{ "alt": "😊", "animated": true, "format": "image" }`. `format` (A) names the form the phone asks for (§4.4): `image` (PNG, WebP, GIF, APNG: `form=full`, decoded by ImageIO), `video` (a WebM sticker: `form=playable`, a looping mp4) or `lottie` (`.tgs`, `.was`: `form=lottie`). Set from the file's own type when the reader builds the message, never guessed on the phone |
| `isStart` | true at the archive's first message |
| `sendVia` (merged only) | the chats he can send through, newest first |
| `chat.marks` | its Life-only marks as a list row shows them (§4.1), a merged page's folded as its row's (§3.5): what its info sheet shows and taps, however the page was opened (C8-info fix) |
| `chat.merged` (merged only) | the list's merged row entries (§4.1, A) plus each member's own `mine` (below): `[{ref, unread, last: {id, at}, lastIncoming, signals, takes, mine}]` (`lastIncoming`, `signals`, `takes` as on a list row, §4.1 "Receipts from the list"), so read on open names each member's own newest, and each member's receipt its own newest incoming, even when it is outside the loaded page |
| `readThrough.mine` | the later of the network's read point for him and `readInLifeThrough` (the bound `unread` uses, §3.5); null on a merged page, where each member carries its own. The phone captures it when the page opens, before read on open advances it, and draws the "Unread" divider above the first incoming message after it (§10.4) |
| `draft` | the chat's open card (agent or his own); absent otherwise. It carries the card's `options` (each `{id, label, outgoing?, ends?}`, so the chat page draws every one, §9.1), and, on a remainder card, `remainderOf` and `notSent` (the stop's reason, §5.2), so a remainder whose answer the phone lost still shows its Not sent bubbles |

- **Ordering:** messages come newest first, and the phone reverses them.
- **Files:** every `token` (a file, `link.image`, a sticker) is a chat file token (§4.4): sealed, so the
  route reads back what it names with no stored map. No Mac path reaches the phone.
- **`edited.at`** is the newest version's edit time, per source (§3.2): bridged its `m.replace` event's own `ts`
  (`message_details.editedAt`, exact); WhatsApp its version row's `seenAt`, `approximate: true` only when copied too
  late to have been seen live; iMessage `date_edited`.
- **`replyTo`** carries the parent's shown text (§3.3 applier): no `preview` when the parent is cut, and
  `{id, gone: true}` when it is gone, shown as "Deleted".
- **Deletions** are applied by `chatMessagesShownOf` (§3.3) before the answer is built; `earlier`/`later` come from the
  rows before it.
- **Suggestions** are never in this answer, so a thread read stays a pure read with no model call.
- **`readThrough`**: `theirs` and `delivered` are the newest of his messages the other side read and received (1:1 only;
  null in groups and where the network keeps none). The phone draws every message's ticks from these two ids, so a
  receipt change needs no re-read of old messages (§4.7).
- **`edited.versions`** is only a count. The texts come from `read_message_versions` on his tap.

**`read_message_versions` (read)**, his token only, in the same tool family:

```json
{ "message": "msg:line|line:!abc:life.local/48211" }
```

```json
{ "versions": [{ "at": "2026-12-09T09:12:00.000Z", "text": "See you at 8" },
               { "at": "2026-12-09T09:13:00.000Z", "text": "See you at 8:30" }] }
```

Oldest first, the last being the current text; read through `messaging.versions` (§3.3), through
`chatMessagesShownOf`: a message gone from memory, or with any cut, has none (a cut's digest matches only the text it
was made on, §3.3). Each `at` is that
version's edit time (§3.2). An unsent message's versions are what its network still keeps: bridged and WhatsApp
unsends keep the archive's earlier rows; an iMessage unsend clears `text` and `attributedBody`, and
`message_summary_info` keeps only edit history (`ec`), never the retracted text, so an unsent iMessage reads back
`deleted: {at}` with empty text and versions only from its `ec` edits (none when it was never edited; A's step 2 probe
confirms this on a copy).

### 4.3 `search_chat_messages` (read)

Request:

```json
{ "q": "dinner friday", "sources": null, "chat": null, "before": null, "limit": 30 }
```

Answer:

```json
{ "chats": [{ "ref": "chat:…", "name": "Dinner club", "source": "whatsapp", "picture": { "id": "p_…" } }],
  "hits": [{ "chat": { "ref": "chat:…", "name": "Ben", "source": "whatsapp", "picture": { "id": "p_…" } },
             "message": { "id": "msg:…", "at": "…", "fromMe": false, "senderName": "Ben",
                          "snippet": "…\u0002dinner\u0003 on \u0002friday\u0003…" } }],
  "earlier": "eyJ…" }
```

- `chats` are name matches, at most 5.
- `hits` use FTS5 `snippet()` with the control characters `\u0002` and `\u0003` as delimiters (never `<mark>`, which
  a message may contain), over the indexed text, which is already the shown text (cuts blanked, §3.9); the 1 to 2
  character Thai fallback builds its snippet the same way from the stored text. Message text has those two characters
  stripped before indexing.
- Newest first, `earlier` the last hit's `{at, id}` (§3.9). His hidden messages are never hits (dropped here, at read).
- A tap opens `read_chat_page {around}`.

### 4.4 `GET /chat-files/<token>?form=thumb|full|playable` (route)

The route is `server/host/http/chat-files-routes.ts`, beside `ask-files-routes.ts`, using the same `verify` and the
same `isHis` check, moved out of `ask-files-routes.ts` beside `verify` so one rule refuses an agent's token on every
file route: his app's token only, never an agent's.

**The token is sealed, so no map is stored.** At about 600k messages a one-way HMAC (`pushIdOf`'s shape) can't be
turned back into a file without a stored token map, which would be lost on a restart (404s for pages the phone holds)
or be new state. So a chat file token is `cf_` + base64url of AES-256-GCM over `{s: source, c: chat, i: read id, p:
part}` (`FilePart`, §3.3: `{file: n}`, `"preview"` or `"sticker"`), sealed by `chatFileTokenOf` and
opened by `parseChatFileToken` (`core/chat-file-token.ts`, new). Its key is its own secret, `secretIn("chatFileKey")`
(`core/secret.ts`, made once like `pushIdKey`, mode 0600), never the push-id key: one key per purpose. A token survives a
gateway restart and needs no lookup. It reveals nothing without the key; GCM's tag makes a tampered token fail to open.

The route, for a token:

1. Opens it; a token that doesn't open (tampered, path-shaped, not Life's) is a 404.
2. Asks the source's `messaging.fileOf(chat, id, part)`; none is a 404.
3. Passes the message and the file through `chatMessagesShownOf` (§3.3): a message gone from memory, or a file deleted
   on its own (`fileRefOf(file.ref)`), is a 404, decided now, not when the token was issued.
4. Serves the form below.

| Form | What it serves |
|---|---|
| `thumb` | 512 px JPEG, through `toJpeg` (`memory/message-files.ts:210`, `sips -Z`), never a second sips call |
| `full` | the bytes |
| `playable` | ogg, opus or caf → AAC m4a; WebM sticker or GIF-WebM → looping H.264 mp4; both through the ffmpeg runner `chat-voice-notes.ts` already has (`toOggOpus`'s, widened to take an output format). GIF-mp4 as is |
| `lottie` | a Lottie sticker (`.tgs` gunzipped, `.was` unzipped) as its Lottie JSON |

- **Lottie is not converted on the Mac.** ffmpeg can't render Lottie and `lottieconverter` is neither installed nor
  bundled, so no new binary goes into Life.app: the route serves the Lottie JSON (`form=lottie`) and the phone renders
  it with lottie-ios (PR C, §10.4). A Lottie that fails to parse, or a WebM ffmpeg
  can't read, falls back to `sticker.alt` (`{"alt": "😊"}` in the thread answer), never an error.
- **Untrusted files, capped.** These files were sent by other people. `.tgs` is gunzipped as a stream that stops past
  10 MB of output (a decompression bomb answers the alt fallback); `.was` is unzipped in memory only, never to disk:
  at most 20 entries and 10 MB uncompressed in total, only its Lottie JSON entry read, and no entry name ever used as a
  path (no zip path traversal). ffmpeg (`playable`) takes inputs of at most 100 MB, runs under a 30 s timeout (killed
  past it) and its output is capped at 50 MB (`-fs`), written only into the cache folder under a name Life makes. Each
  cap's failure answers 404 with the thread's `sticker.alt` fallback, never a 500 and never a partial file.
- **Cache:** `derived/chat-files/<sha>.<ext>`, rebuildable, LRU-capped at 2 GB, kept out of exports and backups
  (`KEPT_OUT`, `host/export.ts`).
- **404** when the token names no file now (deleted from memory, a file deleted on its own, or gone from disk).
- **410** `{"reason":"On iCloud, not on this Mac"}` for iCloud-offloaded iMessage files (`ChatFile.present: false`, §3.3).
- No answer (body, header, error) carries a Mac path.
- `ask-files-routes.ts`'s comment ("the only routes beside /mcp", line 25) is updated to name `/chat-files`.
- Tested in PR A (`chat-files-routes.test.ts`, case `chat-files-forms-and-gone`); L10 stays the live proof on his real
  `.was` files.

### 4.5 Reads that call a model (his provider, nothing written to memory)

| Tool | Request | Answer |
|---|---|---|
| `read_quick_suggestions` | `{ "chat": "chat:…" }` or `{ "pushId": "…" }` (the notification service) | `{ "state": "ready", "chat": { "ref": "chat:…", "name": "Mai", "source": "whatsapp" }, "forMessage": "msg:…", "recent": [<up to 3 chat messages, oldest first, only with pushId>], "suggestions": [{ "id": "sug_…", "bubbles": ["…"], "translations": ["…"] }] }`, or `{ "state": "none", "chat": {…}, "why": "No reply needed" }`, or `{ "state": "gone", "chat": {…} }` (pushId stale: the chat it named, so a tap still lands there) |
| `translate_text` | `{ "text": "…", "into": "th", "chat": "chat:…" }` | `{ "text": "…" }` |
| `read_voice_note_words` | `{ "message": "msg:whatsapp|…/3EB0" }` | `{ "text": "…", "words": [[0, 420, 5], [430, 910, 6]] }`: the contract's `TimedWords` (`openapi.json`), one `[start, end, length]` per word (ms from the note's start; UTF-16 units of `text` with the spacing before it), exactly what Kit's `Wire` `ranges(in:)` and `spokenIndex(at:)` read |

The pushId's chat is kept server side with the push (`pushIdOf(chat ref + newest id)` is one-way), so `gone` and `none`
still name it. `recent` is the notification's strip, his token only like every Messaging read.

### 4.6 Writes

| Tool | Access | Request | Answer |
|---|---|---|---|
| `request_decision` (existing, `host/http/tools/decision-tools.ts`) | write | typed card, the connector-only `typed` part (his phone's `phone` claim only; the door's input omits it, §5.1): `{ "typed": { "draft": { "channel": "whatsapp", "to": "<chat key>", "text": "on my way", "files": [{ "upload": "9f2c…", "name": "IMG_2041.jpg", "type": "image/jpeg" }], "onMessage": null, "translation": "…" }, "seenUpTo": "msg:…", "fromSuggestion": "sug_…" \| null } }`. The server fills title, question, options and deadline (`typedRequestOf`, §5.1). A suggestion sent from its notification is the same request: `draft` holds the suggestion's `bubbles`, `seenUpTo` its `forMessage`, `fromSuggestion` its id. A forward names the message and what the preview showed: `"forwards": { "message": "msg:…", "digest": "<sha256 of the previewed text and file digests>" }` (§5.5) | `{ "ref": "dec_…", "shown": <stored draft> }` |
| `answer_decision` (existing) | write | `{ "ref": "dec_…", "options": ["send"] }`; a hand edit is `{ "ref": "dec_…", "edit": { "bubbles": [{ "i": 0, "text": "…", "translation": "…" }] } }`, the only `edit` shape (a one-text card is `i: 0`; PR D deletes the string form on both sides) | existing; progress through `notifications/progress` (`DraftDelivery`), per bubble `{part, of, state}`. A bubble run that stopped after some went also carries `"stopped": { "sent": 2, "of": 3, "remainder": "dec_…" \| null, "why": "Mai wrote since" }` beside its `may have gone:` outcome: `remainder` is the remainder card's ref (§5.2), null when the next bubble may have gone. Wire fixture from `decision-tools.test.ts` (B, §12 B step 13) |
| `change_chat_marks` (new) | reversible | `{ "chats": [{ "chat": "chat:…", "readInLifeThrough": "msg:…" \| null }] \| null, "person": "person:…" \| null, "source": "line" \| null, "pinned": 1 \| null, "mutedUntil": "…" \| "always" \| null, "archived": true, "markedUnread": false, "hide": ["msg:…"], "unhide": [], "notify": "on" \| "quiet" \| "off" }` (exactly one scope). `chats` names one chat, or every member chat of a merged row: each field applies to every chat listed, except `readInLifeThrough`, which each chat carries for itself; `hide` and `unhide` take exactly one chat. The whole change is one `changeChatMarks` write under its one lock, so a merged row's mark lands on every member or on none; `pinned: 1` with several chats pins them at 1, 2, … in the order listed and moves the other pins down once, by that count | `{ "marks": [<each listed scope's marks now>] }` |
| `act_in_chat` (new) | write | `{ "chat": "chat:…", "act": "unreact", "message": "msg:…", "key": "👍" }`; `{ …, "act": "unsend", "message": "msg:…", "confirmed": true }`; `{ …, "act": "read", "message": "msg:…" }`; `{ …, "act": "typing", "typing": true }` | `{ "done": true }`, `{ "done": false, "skipped": "Read receipts are off for LINE" }`, `{ "done": false, "unsure": "Messages didn't confirm in time" }` or `{ "refused": "Not done: WhatsApp allows unsending for 48 hours; this was sent 3 days ago." }` |
| `change_setting` (existing, `his-word-tools.ts`) | write | `{ "messaging": { "readReceipts": { "whatsapp": true } } }` | existing |

- Phone uploads use the existing `POST /files` (`ask-files-routes.ts`). A typed card names each as `{upload, name, type}` (§5.4).
- `SettingChange` (`core/settings.ts`) gains a strict `messaging` part:

  ```json
  { "readReceipts": { "<source>": false }, "typing": { "<source>": false } }
  ```

  Every value defaults to false in code.

### 4.7 Live updates: `chat.changed`, and the one new push

**`chat.changed`** is a held-poll event for his app only. It is computed and served in `host/` (`host/chat-changes.ts`,
new, read by `pollEventsHeld` in `host/event-poll.ts`), never in `events/`: `events/` may not import `host/` (it would
need `chat-sync`'s state and the chat marks), and `events/events.ts` is at 751 lines. The poll refuses it for any
agent's token (test). Typing and read state of others are not for agents; they keep `message.received`.

Poll arguments: `{ "chats": ["chat:…"], "from": "<cursor>" }`. `chats` absent means every chat, for the list. Payload,
facts only:

```json
{ "at": "2026-12-09T09:12:31.000Z", "chat": "chat:whatsapp|…", "source": "whatsapp",
  "changes": ["message", "edit", "delete", "reaction", "receipt", "typing", "marks", "draft", "networkReach", "reread"],
  "typing": ["Mai"], "newest": { "at": "…", "id": "msg:…" },
  "readThrough": { "theirs": "msg:…", "delivered": "msg:…" } }
```

`readThrough` is present only with `receipt`, as the same ids `read_chat_page` gives.

**Where it runs, and how the gateway learns of it.** `supervisedOf` (`host/supervised.ts`) runs archive, gateway, watch
and desk as separate processes, and the archive process alone may copy (§3.2). So:

- **`chat-sync` is its own supervised entry**, `bun life chat-sync` (`host/chat-sync.ts`), added to `supervisedOf` and
  to `life app`'s list, beside watch. It never calls a store's `copy()` and never writes an archive.
- **It asks the archive for one store's copy** (glossary "copy ask") by rewriting `ARCHIVE/copy-now/<source>.stamp`
  (`COPY_NOW_DIR`, one content-free file per source, open-write-close so a watch hears it): the stamp names the store by
  its file name, never by content, so two asks before a read lose nothing. The archive loop watches the folder
  (`onFileChange`, a file trigger on `COPY_NOW_DIR`) and copies only the stores whose stamp moved since it last looked,
  each **at most once per second** (asks inside that second coalesce into one copy after it), in its own process under
  its own lock, then touches `MESSAGES_ARRIVED` or `CHATS_CHANGED` as `ended` decides (§3.2). So an incoming LINE or
  Instagram message copies only that bridge's store: `copyWhatsapp`'s 7-day re-read never runs on another network's
  arrival. A bubble's `freshen` (§5.1) asks the same way for its own channel. This keeps bridged arrivals under 1.5 s
  with one archiver.
- **Mac only.** `supervisedOf` adds `chat-sync` only when `!host.windows` (Windows has no chat.db, ChatStorage or
  homeserver), as voice is gated by host; `supervised.test.ts` gains the case.
- **Its own process, not `watch`'s.** `watch` already reacts to `MESSAGES_ARRIVED`, but its unit builds run blocking
  SQLite for seconds; the 30 s `/sync` long poll and the in-place passes beside them would miss the 1 s typing budget.
- **It hands its state to the gateway through one file with one writer**, `derived/chat-changes.sqlite` (rebuildable:
  delete it and the next pass starts fresh):

  ```sql
  create table if not exists changes (seq integer primary key autoincrement, at text not null, chat text, source text,
    changes text not null, typing text, newest text, readThrough text);  -- one chat.changed fact per row
  create table if not exists typing (chat text primary key, names text not null, until text not null);
  create table if not exists in_place (source text, chat text, fingerprint text not null, primary key (source, chat));
  create table if not exists network_reach (source text primary key, state text not null, why text, reads integer);
  -- each source's `changed` cursor, and `matrix-sync`: the `/sync` `next_batch`, so a restart resumes rather than
  -- running an initial sync of every joined room
  create table if not exists cursors (source text primary key, cursor text not null);
  ```

  `chat-sync` writes it (WAL), the gateway only reads it. `changes` keeps the last 24 h or 20,000 rows, whichever is
  fewer; older rows are deleted by `chat-sync` on each pass. It is kept out of exports and backups (`KEPT_OUT`).
- **The gateway hears it through a stamp, never the WAL.** `chat-sync` holds `chat-changes.sqlite` open, so its `-wal`
  gives no FSEvents event until it closes (`core/file-trigger.ts:15-18`, measured; `core/paths.ts:135` `DESK_WRITTEN`
  is the desk's answer to the same thing). So after each commit to `changes`, `typing` or `network_reach`, `chat-sync`
  rewrites `derived/chat-changes.stamp` (`CHAT_CHANGES_WRITTEN`: open, write, close, as `DESK_WRITTEN` is), and the
  held poll waits on that stamp.
- **The poll's cursor** is opaque base64 `{sync: <changes.seq>, marks: <chat-marks.json seq>, decisions: <the decisions
  stamp's last seen>}`. A poll answers the `changes` rows past `sync`, a `marks` event per `chat-marks.json` `changed`
  entry past `marks` (§3.6, written by the gateway's own `changeChatMarks`), and a `draft` event per chat whose card
  was asked, withdrawn or sent since `decisions` (read through `openCardsByChat`, §3.5). It waits on three files:
  `CHAT_CHANGES_WRITTEN` (the stamp, never `chat-changes.sqlite-wal`), `chat-marks.json` and `DECISIONS`, each written
  open-write-close, so a watch hears every one. `pollEventsHeld`'s `signalOf` (`host/event-poll.ts`) widens from one
  file per event to a list of files; every existing event keeps its one-file list, and a test pins agents' polls
  unchanged. Its 10 s `HOLD_REPOLL_MS` stays only as the fallback: it also finds `decision.lapsed` (time) and iMessage
  arrivals while `chat-sync` is down or absent (Windows). Tested in `host/event-poll.test.ts`
  (`chat-changed-wakes-on-stamp`): a fixture writer holding a WAL connection open commits a `changes` row and rewrites
  the stamp, and the held poll answers in under 1 s; the same commit with no stamp waits for the fallback.
- **After a restart or a lost cursor:** `seq` survives a restart (it is in the file). A cursor whose `sync` is older
  than the oldest kept row, or a file deleted and rebuilt (its `seq` restarts below the cursor), answers one
  `{ "changes": ["reread"] }` event with `chat: null`: the phone re-reads the list and its open page, then polls from
  the new cursor. **The same holds for marks:** `chat-marks.json` keeps only its last 200 `changed` entries, and a merged
  write adds one per member chat, so a cursor whose `marks` part is older than the oldest kept entry gets the same
  `reread`, never a silent gap. A poll with no cursor answers the current `typing` rows as events, then the newest
  cursor. Tested in `host/chat-changes.test.ts` (`chat-changed-survives-restart`): a cursor before a restart gets the
  rows after it; a cursor past a rebuilt file, or a `marks` part older than the kept entries, gets `reread`.
- **Leases (PR B) go the other way through their own file:** `read_chat_page {watch: true}` (in the gateway) writes
  `derived/chat-leases.json` (`{<chat ref>: <until>}`, written whole, the gateway its one writer), which `chat-sync`
  reads for iMessage typing (step 6) and arrival suggestions. A builds neither the lease nor the file: both readers are B's.

**Producers, all in `chat-sync`:**

1. **Matrix `/sync`** as his account (`readOwnerAccount`, moved to `sources/matrix/matrix-homeserver.ts` by A's step 1),
   `timeout=30000`, resuming from the `next_batch` stored in `cursors` (`matrix-sync`) after each answer, so a restart
   never runs an initial sync of every joined room. The `/sync` and `/join` HTTP calls live in
   `sources/matrix/matrix-homeserver.ts`; `host/chat-sync.ts` only calls them. The `/sync` loop does only this producer's
   work: network reach, the search index's first build and the in-place passes run on their own timers, never awaited
   by it, so typing and receipts keep their 1 s budget.
   - Filter: `room.ephemeral` `m.typing` and `m.receipt`, plus `room.timeline` event ids only.
   - **Room to chat, asked of the descriptors.** Each room id is turned into a chat ref by asking every descriptor's
     `messaging.chatOfRoom(room)` (§3.3), never by a branch on a source: a bridged source answers for its own portal
     rooms; WhatsApp answers through the reverse of `whatsappRoomOf` (its bridge's portal table, read-only), giving the
     JID chat key ChatStorage uses. A room no descriptor claims is ignored. `scripts/source-names.test.ts` holds:
     `host/chat-*.ts` names no source.
   - Typing goes to the `typing` table with a 15 s `until`, and to one `changes` row; an expired entry is deleted on
     the next pass with a `typing: []` row.
   - A timeline id asks a copy of the source that claimed its room (`COPY_NOW_DIR/<source>.stamp`, above): for a
     WhatsApp portal room that is WhatsApp's store (read from ChatStorage, only sent through its bridge).
   - **Portal joins: two paths, one function, one gate for Life's own joins.** Every `/join` call goes through one
     function, `joinRoom(room)` in `sources/matrix/matrix-homeserver.ts`; `scripts/imports.test.ts` pins the `/join/` endpoint
     to that file and `joinRoom`'s callers to exactly two:
     - **a card's send joins its one room** (`matrixSend`, `sources/matrix/matrix-send.ts`: today's
       `POST /join/<room>` before every card send, `sources/matrix.ts:489-494`, moved to call `joinRoom`). This path
       is not gated: it runs only on his answer to a card naming that chat, and joining that one room is part of that
       send (most rooms the bridges made only invite him);
     - **`chat-sync` joins the other invited portals** only after the one-room live proof (§13 L4). **The gate** is
       `LIFE_STATE_DIR/portal-joins.json`, `{ "proofRooms": ["!…"], "passedAt": "<iso>" | null, "failedWhy": "…" |
       null, "doublePuppet": ["linkedin", …] }`, written whole by one writer, `recordPortalJoinProof`
       (`host/chat-sync.ts`), called only by `bun life chat-sync join-proof <room>` (joins that one room, records it),
       then `--pass` or `--fail "<why>"`, and by `bun life chat-sync double-puppet` (below). PR A's builder runs it
       during L4 on the live Mac and puts the outcome in the PR body. `chat-sync` joins the other invited portals only
       while `passedAt` is set and `failedWhy` is null; no file, or a failure, means no join by `chat-sync`, ever.
   - **Double puppeting is itself a join**, per network. With a double-puppet secret configured, a mautrix bridge
     joins his user to its portals through his double-puppet intent (legacy `ensureUserInvited`'s auto-join; bridgev2
     does the same on portal sync) and accepts pending invites. So `bridgeConfigOf` (A's step 10) adds the secret to a
     bridge's config only while the gate holds **and** that network is in `doublePuppet`, and removes it otherwise. A's
     step 2 confirms the join path in each pinned bridge's source and records the lines in the PR body. Until the gate
     passes, no bridge config carries a double-puppet secret.
   - **Unjoined rooms** (before the gate, or after a failed proof): `/sync` doesn't see them, so they get no `typing`
     event and no live `receipt` event; their new messages land through the copier's own pass, as today. A thread read
     still gives `readThrough` from the receipts the homeserver holds (ghosts' `m.read`), and `unread` uses his own
     newest message as the network's bound (§3.5). In B, `takes.typing` and `takes.readReceipts` read his account's
     joined state, whichever path joined it: a room he is in because his card sent into it is a joined room, and that
     join has already shown whatever a join shows on that network. A room he isn't in has both false, since `typing`
     and `markRead` act as him.
2. **Every source's `messaging.changed(from)`**, on `MESSAGES_ARRIVED` and `CHATS_CHANGED` (both rewritten
   open-write-close by the archive process, so a watch hears them; `CHATS_CHANGED` for a pass that wrote only
   reactions, stickers or details, §3.2), and on the **in-place stores' stat trigger** (step 3). Cursors live in the
   `cursors` table. The same pass feeds the search index (§3.9).
3. **Rows changed in place** (iMessage, native WhatsApp). `changed` sees only new rows, but `date_read`,
   `date_delivered`, `is_read`, `date_edited`, `date_retracted` (chat.db) and `ZMESSAGESTATUS`, `ZUNREADCOUNT`
   (ChatStorage) change existing rows, and neither app's write is heard by a watch: imagent and WhatsApp hold their
   `-wal` open (`core/file-trigger.ts:15-18`, as remindd does for `todo-list/apple-reminders-store.ts`). So **each source with
   `inPlace` gets its own file trigger read by stat**: `statEveryMs: 500` over its `messaging.inPlaceFiles` (chat.db
   and `chat.db-wal`; `ChatStorage.sqlite` and its `-wal`), as `host/todo-list-read.ts:72` reads Reminders' store, with a
   5 s fallback. Nothing watches chat.db today (`host/watch.ts` watches only `MESSAGES_ARRIVED`), and nothing told
   `chat-sync` of a WhatsApp change at all: `copyAll`'s `ended` (`host/archive.ts`) touches `MESSAGES_ARRIVED` only when
   it copied a row, and `copyWhatsapp`'s dedupe ignores status, so a read receipt, an unread change (`ZUNREADCOUNT`,
   -1 for marked unread) or a reaction rewrites ChatStorage in place and copies nothing. On that trigger, `chat-sync`
   runs the source's `changed` (iMessage, read live; WhatsApp's new rows still come through the archive) and its
   `messaging.inPlace()`, and diffs the fingerprints with the `in_place` table:
   - a receipt or unread change emits `changes: ["receipt"]` with its new `readThrough`, and moves the list's version
     (§3.5);
   - a moved `max(date_edited)` or retracted count emits `edit` or `delete`, and re-indexes that chat's rows edited in
     the last 7 days (§3.9);
   - a chat with no stored fingerprint (first pass, or a rebuilt file) only records, emitting nothing;
   - the read is bounded to chats with messages in the last 7 days (an index range on `chat_message_join` and
     `ZMESSAGEDATE`), measured in A's bench at under 20 ms per pass at 10 years.
   `// ponytail: a 7-day window; a receipt or edit on an older message is not live, and shows on the next thread read.`
4. **Chat marks and cards** are not `chat-sync`'s: the poll reads them from their own files (above).
5. **Network reach**, on its own 30 s timer (never in or awaited by the `/sync` loop), over messaging sources only,
   from the narrowed `readNetworkIntegrationReads` (§4.1): computes `networkReachOf` per source, writes the
   `network_reach` table, and adds one `changes` row with `chat: null`, its `source` and `changes: ["networkReach"]` for
   a source whose state moved.
6. **iMessage typing** (PR B, step 6: it needs `imessage-automation.json`), only after the automation live test passed
   with `typing` in its `acts`, and only while a `watch` lease is open on an iMessage chat with Messages not frontmost.
   - `imessage-cli activity-status` at most every 5 s, through `readImessageTyping(chat)`, exported by
     `sources/messages-app.ts` (still the only file that runs `imessage-cli`); `host/chat-sync.ts` calls it.
   - If L1 shows it raises or focuses Messages' window, iMessage typing is not received at all.

**Phone loop:**

- The phone holds one poll (`wait: 50000`) while Messaging is in front, and none in the background.
- **The held poll has its own timeout, and it judges reach like every read.** `MCPClient` gives a read with no
  progress 10 s (`readTimeoutSeconds`) and `MCPError.of` maps `URLError.timedOut` to `.unreachable`, so a quiet 50 s
  poll on that timeout would put the whole app out of reach every 10 s. So `MCPClient`'s read takes a per-call
  `timeout` (default the 10 s) and `LifeAPI.pollChatChanges(wait:)` passes `wait + 15 s`. Its outcome is then noted
  in `LifeConnection` like any read's (through `MessagingStore`'s `noteRead`, §10.1): a poll that returns, events or
  none, is a success; one that cannot connect, or runs past `wait + 15 s`, is `.unreachable`, so a Mac that sleeps
  while he sits in Messaging with nothing tapped puts Messaging out of reach (the poll is the only read that runs
  then). A failed poll waits 5 s and polls again. `readChatFile` is the one read kept out of `LifeConnection`: it goes
  through `MCPClient.files()`, which sets `request.timeoutInterval = body == nil ? Self.readTimeoutSeconds : 60`
  (`MCPClient.swift:118`), and C gives `files()` a `timeout` parameter that `readChatFile` sets to 60 s (a first
  `playable` may transcode for longer than 10 s); a slow file is not a sleeping Mac. Kit test (case
  `held-poll-reach`): a 50 s quiet poll and a 30 s file read leave `isOutOfReach` false; a poll that cannot connect
  makes `isOutOfReach` true with only Messaging's poll running; the next poll that returns clears it.
- **The tab badge outside Messaging.** `unreadChats` is read with `read_chat_list {ifNot}` (page one, the list's own
  read) at launch, in `refreshOnForeground`, on a card push (`capture.cardPushes`), after
  each of his marks, and every 60 s while the app is active and Life is selected (`unchanged` costs nothing). Kit
  test (fake clock, case `tab-badge-reads-outside-messaging`).
- On an event it reads `read_chat_list {ifNot}` and/or `read_chat_page {after: newest}`.
- Typing redraws from the payload alone.
- A `reread` event re-reads the list and the open page, then polls from the new cursor.

**The one new push kind**, `chat.suggestions_ready` (`core/push.ts`, `alertSchemaOf`), ids only (§8.1):

- `pushId` = `pushIdOf(chat ref + newest message id)`.
- Fixed alert words in `apps/voice-server/src/apns-request.ts`: "A draft is ready". The phone rewrites them.
- No push for incoming messages, ever.
- **Its removal** reuses `decisions.removed` (the background push the phone already turns into `.removed`): when a chat
  with a shown suggestion push gets a newer message, or his own reply, `chat-sync` (§4.7 step 2) sends that pushId in
  `removed`, so a stale "Draft for Mai is ready" leaves his lock screen. Case `stale-suggestion-push-removed` (B).

---

## 5. Sends and acts

### 5.1 The typed card (D22, D16, D23, D24)

**Its Face ID parts were superseded 9 Dec: no Face ID.**

**Path.** Unchanged, and still pinned by `scripts/imports.test.ts` ("only `agent-questions.ts` imports `sendDraft`"):

1. The phone's Send calls `request_decision` with its connector-only `typed` part (§4.6).
2. `askCardAtConnector` (`host/http/tools/shared-write.ts`) turns it into a whole card (`typedRequestOf`, below),
   resolves `{upload, name, type}` files to paths (§5.4), and calls `requestDecision(OWNER_ASKER, …, { typed: true })`
   (`memory/decisions/agent-questions.ts`), then `resolveDraft` (stamps every part).
3. The phone calls `answer_decision` with the outgoing option.
4. `answerAgentQuestion`, then `sendOnAnswer` (`memory/decisions/decision-send.ts`), then `sendDraft`, then
   `SendPath.send` (or `SendPath.edit`, §5.5).

**Who may ask one: decided on the caller, never the asker.** `requestDecision` sees only an asker, and
`OWNER_ASKER` is also what the door's main session asks as (`desk/door/door-caller.ts:62`, word `his`), through the
same shared `request_decision` definition (#2641). So:

- **"His token" is not "his phone".** `Caller.agent` is absent for every plain app (`host/http/mcp-tool.ts:42`), and
  `SECURITY.md` "Known risks" already says other chat clients (claude.ai, ChatGPT) hold his token and can be steered by
  what they read. A typed card is silent (no push, not in his inbox nor `read_thread`, no style check), so it must
  come from his phone alone. **The claim: `phone`**, held only by a sign-in whose pairing code a Mac-link phone proved:
  - **The claim lives on the stored client, nowhere else.** `Stored.clients[id]` (`host/http/oauth.ts:51-54`, today
    `{name, redirects}`) gains an optional `phone: true`. `spendPairing` (`oauth.ts:147-167`) sets it when the spent
    pairing has a `prover` (a bound phone endpoint id, `provePairing`, proved over the Mac link; `isPairedPhone`), on the
    client being signed in **whether it is newly registered or already stored** (today it writes `clients` only for a
    pending registration; it gains the client id in both cases so a known client re-paired by a proved phone is marked
    too). A pairing proved in a browser, or made for an agent, sets none; nothing ever clears it but the client's removal.
    A proved code is spent by the first sign-in after the proof, so only the sign-in that follows the phone's proof
    gets the claim; the code, shown only on his Mac for 5 minutes, is the same secret every pairing rests on today.
  - **Re-read at every token.** Refresh records stay `{agent, client, expires, uses}`: no claim is copied into them.
    `tokens(client, agent)` (`oauth.ts:343`) reads `read().clients[client]?.phone` on every code exchange **and every
    refresh**, and signs `phone: true` into the access token when it holds. So a refreshed token keeps the claim, and
    removing the client removes it at the next refresh.
  - `Caller` gains `isHisPhone` (`phone` claim and no `agent`), set in `mcp-tool.ts` beside `agent`. Nothing else sets it.
  - **His already-paired phone has no claim, and gets it by pairing again (decided: a re-pair, no inference).** Today's
    stored clients carry no `phone`, and `phoneIds` (the Mac link's endpoint ids) are not linked to any OAuth client, and
    the Mac link pipes raw bytes to the public port (`mac-link.ts` `pipe`), so no request says which pipe it came by:
    there is no safe way to mark the current client from what is stored. So B marks nothing in his OAuth state, and:
    - **Hand step** (§13 "Waits on him" item 1, and the morning mail's first line): "Pair your phone again (Life's menu
      on the Mac, Open Life on your phone, scan the code): sending from Messaging needs it." The phone registers a new
      client at each pairing (Kit `OAuth`, `/auth/oauth2/register`), so the re-pair stores a client with `phone: true`.
    - **The phone says so.** `read_chat_list.owner` gains `sendsFromHere: boolean` (the caller's `isHisPhone`, §4
      "Fields that arrive with PR B"). While it is false, C's message menu and D's composer show one line in place of
      their sends and acts, "Pair again to send from Messaging", whose button opens the pairing screen (the existing
      `ConnectionPage`); reading is unchanged. Its notification extensions use the same client, so a re-pair covers a
      "Draft for X is ready" Send too.
  - `host/http/oauth.ts` and `mcp-tool.ts` are strict paths: the plan review reads this change.
  - Case `typed-card-only-from-his-app` gains: a refresh token issued to a claimed client gives an access token that
    still carries `phone` (and so `isHisPhone`); a client stored before B (no `phone`) re-paired through a Mac-link
    proof gets it; a browser re-pair of a claimed client does not set it on another.
- The `typed` part, and with it `seenUpTo`, `fromSuggestion`, `replacesMessage` and `forwards`, exist only in the
  connector's input: the door's `request_decision` omits them (`inputAt` `omit`) **and** the door's `askCard`
  (`desk/door/door-caller.ts`) refuses a `typed` part outright, so a forced field never reaches `requestDecision`;
  `askCardAtConnector` refuses them unless `caller.isHisPhone`: "Not asked: a typed card is asked only from his
  phone's Life app".
  - **The caller reaches the check.** Today `connectorCallerOf.askCard` passes only `call.agent`
    (`host/http/tools/shared-write.ts:128`) and `askCardAtConnector(agent, ask, previewed)` (`:94`) takes no `Caller`.
    B threads the whole `Caller` through `WriteCaller.askCard` into `askCardAtConnector(caller, ask, previewed)`;
    `requestDecision`'s signature is unchanged (below, "One `now`").
- **Answering a typed card is his phone's too.** A typed card can be open past its ask (a reopened "Not sent", a
  remainder, a composer card he left), and `read_chat_page`'s `draft` hands its ref to any app on his token (S1), which
  third parties' messages can steer. So `answer_decision` (any option, `edit` included) on a card whose asked line has
  `origin: "typed"` is refused unless `caller.isHisPhone`: "Not answered: a card typed on his phone is answered only
  there" (`decision-tools.ts`, the one check before `answerAgentQuestion`). The CLI's `answer-decision` refuses them
  too (below, "One send per chat").
- The same claim gates `change_setting {messaging}` (§5.6) and **every** `act_in_chat` act (`unreact`, `unsend`,
  `read`, `typing`; §5.6, S12): another client on his token is refused them, so no steered client turns receipts or
  typing on, sends a signal, or unsends, without his phone.
- It passes `{ typed: true }` down; `requestDecision` writes `origin: "typed"` on the asked line only from that flag,
  and refuses a request whose body names `origin` (no caller can forge it as data).
- The same flag is what exempts a card from the style digest (§7.3); every card without it is checked.
- Case `typed-card-only-from-his-app`: a `typed` part from the door's main session, from a paired agent's token, from
  a plain app on his token without the `phone` claim (a client signed in through a browser pairing), and an `origin`
  field in a plain request are each refused; a token from a Mac-link-proved pairing asks it. The test drives
  `provePairing` then `spendPairing`, so it proves the claim's source, not only the check. It also answers an open
  typed card (Send, and `edit`) from a plain app on his token without the claim and from the CLI: each is refused and
  the card stays open and unsent.

**The typed request** (`typedRequestOf`, pure, `memory/decisions/decision-request.ts`). The phone sends only
`{ typed: { draft, seenUpTo, fromSuggestion? } }`; the server fills every field `DecisionRequest` requires:

```json
{ "title": "To Mai", "ask": "Send your message", "question": "Send this to Mai?",
  "options": [{ "id": "send", "label": "Send", "outgoing": true }, { "id": "drop", "label": "Don't send", "icon": "drop" }],
  "recommended": "send", "deadline": "<now + 1h>", "onSilence": "drop", "draft": { … } }
```

- "Don't send" is a plain no: no `ends`. `ends` is `"step" | "matter"` (`decision-request.ts:31`), never on silence,
  and needs a matter subject (`endsProblemOf`, `decision-problems.ts:435-438`); a typed card has no matter.
- **One `now`.** `typedRequestOf(typed, now)` takes the instant `askCardAtConnector` reads once, and the same `now` is
  passed to `requestDecision` through the `now` parameter it already takes (`agent-questions.ts:273`, `now = clock()`;
  today only `askCardAtConnector` passes `undefined`). `requestDecision`'s signature does not change. The deadline `now + 1 h` is then exactly
  `DecisionRequest`'s minimum, and `decisionProblemOf`'s `ahead < HOUR` (`decision-problems.ts:94`) holds.
- So `Ask`, `decisionProblemOf` and `outgoingProblemOf` pass it unchanged. Test: `typedRequestOf`'s output, asked
  through `requestDecision` with a fake clock that ticks between reads, is asked (case `typed-card-only-from-his-app`'s
  test file asks one first).

An open typed card is his composer, not a holder (below), so an abandoned one blocks nothing until it lapses.

**New draft fields** (`memory/draft.ts` `MessageDraft`). Each is optional; old lines lack them, so no migration.

| Field | Meaning | Checked in |
|---|---|---|
| `origin` (on the asked line) | `"typed"`, written only from the caller's `typed` flag | `askCardAtConnector`, `requestDecision` |
| `seenUpTo` | a **cursor** `{at, id, sameSecond}`: the newest message the phone showed when he started typing (typed new-message cards; the phone sends its `msg:` ref, `askCardAtConnector` stores its id and archived `at`), and `sameSecond`, the ids the page showed stamped in that same second (the phone sends them beside `seenUpTo` in the `typed` part) | `readySend` |
| `since` (on the asked line) | the same cursor shape, written only on a hand-edit copy and a remainder (§5.2): the cursor its original's checks had reached, carried whole instead of overloading the line's `at` | `readySend` (`sinceOf`) |
| `bubbles`, `translations` | §5.2 | `draftProblemOf` |
| `replacesMessage` | one of his own message ids whose text this card's `text` replaces (an edit; typed only, so no agent asks one). Not the card-level `edits` (quick-change chips, `decision-request.ts:93`) | `resolveDraft`, `readySend` |
| `forwards` | `{message, digest}`: a message ref and the digest of the text and file digests the phone's preview showed; at ask its current text and files are copied and stamped only when their digest equals it, else "Not asked: that message changed since you previewed it" (typed only) | `resolveDraft` |
| `fromSuggestion` | `{id, digest}`: the quick suggestion his composer started from and the digest of its bubbles, stamped at ask from `derived/quick-suggestions/` (typed only). When that file is gone (swept or rebuilt), the ask is refused, "Not asked: that suggestion is gone; read suggestions again", never stamped from the phone's bubbles: only a stamp from Life's own file keeps the model's words out of his style ("drafts never learn from drafts", §7.3) | `askCardAtConnector` |
| `remainderOf` (on the asked line) | the card whose stopped bubbles this one holds (§5.2) | `sendOnAnswer` |

One helper, `bubblesOf(d) = d.bubbles ?? [d.text]`, is the only reader of a draft's words. `draftWords`, the gate, the
chat strip and the send loop all call it.

**Two kinds of typed card.** What contests and what is checked depends on whether words go into the chat as a new
message:

- **New-message cards**: `text`, `bubbles`, `files`, or a `forwards` into the target chat. They preempt (step 3) and
  are checked for "someone wrote since" (step 4). D22's "what he types" is these.
- **Acts on a message**: a `reaction` and a `replacesMessage` edit. They never contest: no preemption, no
  `heldChatOf` check, never held by an agent card. They skip `wroteSince` (a 👍 or a typo fix after others wrote is the
  normal case); an edit checks `fromMe` and `takes.edit`'s window at ask and again before send. Case
  `reaction-keeps-agent-draft`: a 👍 long press in a chat where an agent's reply draft is open leaves that card
  open and unchanged, and an edit after Mai wrote is sent. Its test runs on a Matrix chat **and** an iMessage chat (the
  tapback row, then an unreact row, within 30 s of the agent's ask: `withdrawDraftsAnsweredInChat` withdraws nothing
  and records no `take`).
- **A reaction is never "wrote since", on any source.** Each source sets `isReaction: true` and structured
  `reaction: {key, onId?, onText?, onSender?}` on its active reactions. `wroteSince` and `recentOf` skip them; `incoming*` never
  includes them. Neither another person's emoji nor his own reaction or unreact blocks a send or withdraws a draft.
  Units retain additions in their own line format (§1.2), with deleted-target quotes scrubbed, and drop removals.
  The one tapback classifier (`isTapbackType`, `sources/imessage/imessage.ts`) and emoji mapping serve both iMessage readers.
  `reaction-units-all-sources` covers all three sources, removals and deleted/cut target quotes.
- **Agents' own reaction and edit answers keep today's rule.** An agent card is never a `replacesMessage` (typed only);
  an agent's reaction card answered by him is "his answer to that agent's card", not a new message, so it withdraws
  nothing either (step 3).

**Checks, in order:**

1. **The chat's `refusal` and `takes`**, as for any card (`takesProblemOf`, `chat-takes.ts`), widened to edit, max text
   and bubbles.
2. **Never pushed, never in the inbox.** This closes a real bug. Today `deliveryOf`
   (`memory/decisions/decision-delivery.ts:33-36`) lets "a card the gate never reads (his own, Life's)" keep its push.
   - A typed card is delivered silently at ask, **in the same `appendJsonl` as its `asked` line**: `requestDecision`'s
     one write (`agent-questions.ts:392-413`) appends both when `typed` is set, as `editDraftByHand` already appends
     `asked` and `delivered … silent: true` together (`memory/hand-edit.ts:84-99`). A second append after it would let
     the watch process (`DECISIONS_TRIGGER`) read the card undelivered in between, and `deliveryOf`
     (`decision-delivery.ts:33-36`) would call it delivered and pushable. That silent line keeps `deliveryOf` and
     `gateStatesOf`'s silent set true for the keepers that do read typed cards; the push itself never sees one, since
     `host/decision-push.ts` reads `agentQuestionsNow` by default (below), with no `isTypedCard` of its own.
   - **Who reads typed cards: none by default.** `agentQuestionsNow(now, { withTyped })` leaves out every card whose
     asked line has `origin: "typed"` unless the caller passes `withTyped: true`. One filter, in the one reader, safe by
     default: a reader that forgets it never leaks his composer into agents' polls, matters, Ask Life or a push.
     - **`withTyped: true`, the only keepers** (what is true of the chat or the record): `memory/decisions/agent-questions.ts`
       (`heldChatOf`, the contest, the Send withdrawal, "One send per chat"), `memory/decisions/answer-agent-question.ts` (step 1's
       move), `memory/decisions/decision-send.ts` and `memory/decisions/agent-question-state.ts` (`withOutcomeOf`),
       `memory/answered-himself.ts` (`withdrawDraftsAnsweredInChat`), `memory/hand-edit.ts`,
       `memory/communication-styles.ts` (`sentDraftsOf`, §7.3), `memory/delete-from-memory.ts` (a deleted message
       must reach every card that quotes it), `host/answer-result.ts`, `host/answer-undo.ts`, `host/action-log.ts`, and
       B's new `host/draft-files.ts` (its sweep) and A's chat-page and `chat.changed` `draft` readers (his own Not sent).
     - **Default (typed cards left out)**, every other importer today, named so none is decided later:
       `events/events.ts` (agents' events), `memory/decisions/decisions.ts` and `life-decisions.ts` (his asks),
       `decision-context.ts`, `decision-delivery.ts`, `memory/later-time.ts`, `memory/payment-slip.ts`,
       `memory/matters/matter-list.ts`, `host/done-seen.ts`, `host/spending.ts`, `host/life-thread.ts` (`read_thread`,
       his inbox through `isInboxDecision`), `host/decision-push.ts`, `host/registered-agents.ts`, and under `desk/`:
       `agent-turns/recover-agent-turns.ts`, `assignments/packet-records.ts`, `decisions/answer-poll.ts`,
       `decisions/decision-asks.ts`, `decisions/gate.ts`, `decisions/spending-stop.ts`, `door/apify-reads.ts`,
       `door/turn-refusal.ts`, `main-session/main-session-handed-work.ts`, `main-session/main-session-prompt.ts` (Ask
       Life's prompt: `deliveredAtOf` counts silent cards, so this is what keeps every "Send this to Mai?" out of every
       ask), `moves/agent-moves.ts`, `wakes/desk-polls.ts`, `wakes/hand-out-tick.ts`.
     - A test lists the `withTyped: true` callers (grep over `apps/server/src`) and fails on any caller not in the
       keepers above, so a new keeper is a decision in review; a default caller needs no entry. `isTypedCard` stays one
       pure predicate used only inside `agentQuestionsNow` and by the keepers that branch on it.
   - The action log keeps the card.
   - Case `typed-card-never-pushes`: the push read runs between `requestDecision`'s write and any later line (a
     second process reading the file after the one append) and pushes nothing; Ask Life's prompt and his inbox hold no
     typed card.
3. **Owner preemption, new-message cards only, at his answer** (`memory/draft-contest.ts`; at ask in `heldChatOf` as
   `contestOfAskIn` calls it, not `contestOf`). Asking never waits and never contests: a typed card is asked past
   `heldChatOf`'s wait and throw. Preemption happens when he answers it (his Send), so a typed card asked and never
   answered withdraws nothing.
   - **The preemption already exists; B narrows it, adds none.** `answerAgentQuestion` today withdraws every pending
     card into the chat on any Send answer, reason `"he sent a newer draft into its chat instead"`, `replacedBy`
     (`memory/decisions/agent-questions.ts:664-676`). That block **is** the owner preemption (life#731's rule at his
     Send), for typed and agent cards alike. B changes only its filter: it runs for a **new-message** draft (step
     above), never for a `reaction` or `replacesMessage` draft, typed or agent. Its one reason string stays; no new
     reason is added (`memory.md` lists none). Without this, a typed 👍 would withdraw an agent's open draft and
     `reaction-keeps-agent-draft` would fail.
   - **One chat, one key, whatever its id form.** Today `isSameChat` compares `${channel} ${draft.chat}` raw
     (`draft-contest.ts:60-70`), so an agent card stored under a WhatsApp `@lid` and his typed card under the phone JID
     (A's canonical key, §3.3) are two chats to the contest, while the send path already treats them as one
     (`keysOf`, `sources/shared/contract.ts:95`, read by `wroteSince`). B folds the key once: `draft-contest.ts`'s
     `chatKeyOf(d)` becomes `${channel} ${canonical}` with `canonical` the source's `messaging.chatKeyOf(draft.chat)`
     (A's seam, `sources/`, which `memory/` may import), else the first of `keysOf(draft.chat)`, else `draft.chat`.
     `isSameChat`, `heldChatOf`, the Send withdrawal, `withdrawDraftsAnsweredInChat`, `ownIdsOf(chat)` and the
     `oneAtATimePer` queue key (below) all read that one `chatKeyOf`, never `draft.chat`. Test: an agent card asked
     into `900@lid` and his typed card into the phone JID it maps to are one chat: his Send withdraws the agent's open
     card, and the two sends never overlap.
   - **"He answered himself" is one rule, for his own words only.** A preempted **agent** card records the same `take`
     on its matter that `ANSWERED_IN_CHAT` (`memory/answered-himself.ts`) and a hand edit record (one helper, called by
     all three) only when the preempting card is **typed**: his own words. His Send of agent A's card withdraws agent
     B's open card in that chat with today's reason and records no `take` on B's matter (he chose A's draft; he did not
     reply himself). Rows in `typed-preempts-at-answer`.
   - An agent card whose send is running is never withdrawn (the block's `isPending` already skips it), and the typed
     card does not `contests` it: it is asked at once, and its **send** waits for the chat's running send to end
     (below, "One send per chat").
   - **The holder rule is keyed on `origin: "typed"`, never on the asker.** The main session also asks as
     `OWNER_ASKER` with no `agent`, so `isSameAsker` (`draft-contest.ts:56`) would call it "the same asker" as his
     typed cards. So `heldChatOf` first sets aside every card with `origin: "typed"`, whoever asks next: a typed card
     is never "the same asker's card" for its throw, and never held against another asker as one. An open typed card
     (a "Not sent" he left) is withdrawn by the Send block at his next Send, with the same reason; a sending one is
     left to finish, its order kept by "One send per chat". Any other asker (an agent, the main session) asking into a
     chat where a typed card is **sending** waits like any asker behind a sending card (`isSending`), never throws.
     Today's throw ("already asks a draft into X") stays only between two non-typed cards of the same asker.
   - An **open** typed card holds nothing for anyone: agent asks don't wait on it (`heldChatOf` skips it) and §7.2's
     pre-check ignores it. Only a sending **new-message** card holds the chat, until its outcome line.
   - **A sending reaction or edit holds nothing.** `isSendingOf` (`agent-questions.ts:172`) today counts any answered
     send with no outcome line; B exempts drafts with `reaction` or `replacesMessage` from holding (typed or agent), so
     an agent asking while his 👍 goes is neither contested nor made to wait. Their send still takes its turn in the
     chat's queue (below), which is seconds.
   - Cases `typed-preempts-at-answer` (a typed card asked and never answered leaves the agent card open; answering it
     withdraws that card with today's reason and records the `take`; a typed reaction answered withdraws nothing; his
     Send of agent A's card withdraws agent B's card and records no `take`) and `typed-card-meets-sending-agent-card`
     (the agent's bubble loop finishes, then his card sends, and neither is withdrawn or blocked by the other's
     messages; the main session asking a draft into a chat where his typed card is sending waits, then is asked, and
     never throws "already asks"; an agent asking while his typed 👍 sends is asked at once).
4. **"Someone wrote since", new-message cards only** (`wroteSince`, `memory/draft-send.ts:536`):
   - **The cursor is a second and what was seen in it.** Ids are random guids, so `(at, id)` order inside one second
     means nothing; the cursor is `{at, id, sameSecond}` (one shape, `Cursor` in `memory/draft.ts`): a message counts
     when its `at` is in a later second than `cursor.at`, or in the **same** second and its id is neither `cursor.id`
     nor in `cursor.sameSecond`. WhatsApp's ChatStorage has second precision, so this is the only order that holds.
   - **Where the cursor comes from.** `sinceOf(d)` is the latest of:
     - `d.since` (a hand-edit copy or a remainder, §5.2), else `d.seenUpTo` (a typed card), else the ask's own
       `{at: asked.at, id: null, sameSecond: []}` (an agent card);
     - after a block, the **blocking second**: `SendFailed.wrote` (`agent-question-lines.ts:112`) gains `id` and
       `sameSecond`, **every** id that `wroteSince` read stamped in the blocking message's second (not only the
       last one, `draft-send.ts:627`'s `read.at(-1)`), so two incoming messages in one second both count as seen and
       never re-block a Try again; an old line without them counts every message in `wrote.at`'s second;
     - never `notSent.at` (the instant the outcome line was written: a message sent just before the block but copied
       into the archive after it would be skipped).
   - "Later" compares `at` first, and on the same second takes the union of `sameSecond` (plus each `id`). So a
     same-second message he saw, or that blocked a send before, never blocks again, and one nobody read always does.
     `withdrawDraftsAnsweredInChat` uses the same `sinceOf`. Case `typed-send-after-thread-moved` (blocked by Mai;
     Try again with nothing new sends; two messages from Mai in one second block once, and Try again then sends; a
     message archived after the block but stamped before it blocks; a same-second message the page showed does not).
   - **This changes agent cards too.** `wroteSince` today counts `at > since`. The new rule counts a message in the
     same second as an agent card's ask (its cursor has `id: null` and no `sameSecond`, so every message in that second
     counts), for `readySend`, `withdrawDraftsAnsweredInChat` and `desk/wakes/arrival-route.ts`. An agent card blocked
     once is then past the whole blocking second, so it is never re-blocked by that second (it has no
     `seenUpTo` to lean on, and needs none). Named in B's debt plan; tests on an agent card: a message in the
     same second as its ask blocks its send; after that block, two messages in that one second never block its next
     send.
   - **Own sends are left out by id, in read's format.** `wroteSince` gains an optional `ownIds` parameter; `readySend`
     and `withdrawDraftsAnsweredInChat` pass `ownIdsOf(chat)`: for every card he answered in that chat (his typed
     cards and the agent cards he answered), the ids its send lines keep (`eventIdsOf`, `agent-question-lines.ts:101`,
     over `eventId`/`moreEventIds`; there is no `sentIds` field, and none is added), each converted to the id `read`
     gives by its source's `messageIdOf` (iMessage: the raw `row.guid` that `messages-app.ts:140` returns becomes
     `imessage:<guid>`, `imessage.ts:159`; Matrix: `ownIdOf`'s raw `$event` fallback becomes the archived id), plus
     the bubbles the running loop confirmed so far. Every "`sentIds`" in this spec means `eventIdsOf` of the send
     line (no field of that name is added). `desk/wakes/arrival-route.ts` passes none, so an agent is still woken for an arrival, and `wroteSince` itself
     keeps its meaning.
   - Case `typed-multisend-not-self-blocked`, on Matrix **and** iMessage (card N+1 is not refused by N's own echo).
   - **The cursor is always set.** `seenUpTo` is the newest message the page showed when the words entered the field:
     his first keystroke; a picked suggestion's `forMessage` (also from a notification, §8.1); the newest shown when
     he opened the edit bar or the forward preview (re-read as it opens, §10.5). Not a loaded agent draft: edit-as-is
     answers the agent's card (`answer_decision {edit}`, which carries no `seenUpTo`), whose cursor is its own ask. A new-message typed card without one is
     refused at ask ("Not asked: no `seenUpTo`").
5. **Face ID and reach first**, on the phone, per his switch (§8.3, `SendTap`), **once per tap, at the tap**, never in
   `LifeActions`' answer path. For a typed card (a Send, a reaction, an edit, a forward) the phone checks the chat's
   reach and asks Face ID **before** `request_decision`; the `answer_decision` that follows (and `LifeActions`' up to 3
   repeats with the same `life/answerKey`) never asks again. For an agent card it asks before the first call of his
   Send (the edit, when he changed bubbles, then the outgoing option's `answer_decision`): once, and only for the
   outgoing option, never for "Later" or a plain no. A Send from a notification never asks in the app: the content
   extension already asked (`DecisionNotification.isAnswerAllowed`), and the background answer runs without a prompt.
   Face ID cancelled, or reach not `ok`, asks nothing. Only the app enforces it, as `SECURITY.md` already states. Case
   `face-id-before-typed-ask` (D).

**One send per chat.** `oneAtATime()` (`core/lock.ts:261`) is one global queue, so B adds `oneAtATimePer()` beside
it: a map from key to its own `oneAtATime()` queue, the entry dropped when its queue empties. The key is the folded
`chatKeyOf` (check 3), so an `@lid` card and a phone-JID card share one queue. `sendOnAnswer` runs the deliver step
inside the draft's chat's queue. `oneAtATimePer` is in-process: sends run in the host process (the connector), and the
one other answerer, the CLI's `bun life answer-decision` (`host/command.ts:171-177`), refuses an outgoing chat Send
("Not sent: send chat drafts from his phone or the connector") and every answer on a typed card, so no Send runs
outside the queue. A card answered while another send into
that chat runs waits for that send's outcome line, then runs its own checks (so the earlier card's send ids are written
before the later card's `wroteSince` reads them). Two sends into one chat never overlap, so iMessage's `confirmed()`
(matching rows by text since `from`) never takes another send's row, and a bubble loop never blocks on a message that is
in nobody's send ids yet.

**The wait in the queue has its own line and its own limit.** `sendLimitMs(d.draft)` (`draft-send.ts:747`) is a pure
function of the card's draft, and its readers time it from `answer.at`: `withOutcomeOf`
(`agent-question-state.ts:304-345`) and `decisionResult`'s repeat wait (`host/answer-result.ts:195`). A one-text
iMessage card queued behind an agent's 6-bubble loop (about 30 s a bubble, `messages-app.ts:215`) would pass its 90 s
while still waiting, read as "may have gone: a send started and never ended", free the chat, and then send. So:

- `sendOnAnswer` appends one `send-started` line (`{id, at}`, single-line append) the moment the chat's queue lets the
  send start, before `path.send`. `memory.md` names it.
- `withOutcomeOf` and `decisionResult` time the send's limit from `send-started.at` when the line exists.
- **No fixed queue limit.** A fixed constant can't hold: with `MAX_FILES` 10 (`memory/draft.ts:11`), one iMessage
  draft's `limitMs` (`messages-app.ts:215-218`, `(files+texts)×10 s + (3×files+texts)×20 s`) is about 730 s, and a
  Matrix one (`matrix.ts:723-726`, `CALL_MS + files×UPLOAD_MS + parts×(CALL_MS + confirmMs)`) about 22 min. So a queued
  card's wait is timed from **the send ahead of it**: it waits while the chat's running send (the answered card
  in that chat's queue with a `send-started` line and no outcome line) is within `send-started.at +
  sendLimitMs(its draft) + ACT_GRACE`. Past that, `sendOnAnswer` writes `not sent: another send into this chat didn't
  end` and sends nothing.
- Without its own `send-started` line, a card is **waiting its turn** (still holding the chat, never "never ended")
  while a card ahead of it in that chat is running within its own limit, or itself waiting its turn; with nothing
  ahead, it is timed from `answer.at` as today. `withOutcomeOf` reads a card whose process died while queued (no
  `send-started`, nothing ahead running) as `not sent`, never `may have gone`: nothing of it left.
- **The phone sees progress while queued.** Kit's write calls time out on idle (`MCPClient`, `timeoutInterval`), so a
  card waiting behind an agent's loop must not go quiet: `sendOnAnswer` reports `onStep({state: "queued"})` when the
  card enters the chat's queue and every 10 s while it waits, as the bubble loop reports parts. Test: a card queued
  behind a 2-minute fake send reports `queued` at least every 10 s, and the fake phone client never times out or
  repeats its answer.
- Case `typed-n-plus-one-during-send` gains: a one-text iMessage card answered behind a fake 6-bubble loop never reads
  as never-ended while queued, and sends after the loop's outcome line; one queued behind a fake 10-file iMessage send
  (730 s limit) waits it out and sends, never `not sent: another send … didn't end`; one queued behind a send that
  passes its own limit writes that `not sent:`.

**Several in a row (D24).** Each Send is its own card. The phone asks and answers card N+1 once card N's outcome is
`sent` (`DraftDelivery` `confirmed`), not at `handed`; "One send per chat" orders any other caller the same way. A
reaction asked right after a text (or the reverse) never contests (step 3). A refusal stops the queue, and the rest stay
in the composer as his drafts. Nothing is ever sent automatically. Case `typed-n-plus-one-during-send`: card N+1 asked
while N's `send` line is not yet written is asked (no "already asks" throw), and its send follows N's.

On the phone, a Send made while card N is in flight is **held** (drawn at 60% in the page, not asked). "N's outcome is
`sent`" is its **last** part `confirmed`, on the per-part progress (`{part, of, state}`), so N+1 never lands between
N's bubbles. Any other outcome of N (`not sent`, `may have gone`, a refusal), any reach change away from `ok`, a failed
held poll (`asleep`) or leaving the page drops **every** held Send back into the composer, in order, as his draft;
nothing is asked when reach returns. A held Send is never a queued send (pick P6): it goes only while the chain he
watches is unbroken. Case `composer-queue-holds-to-final-outcome` (D).

**Outcomes** are today's:

- `sent`.
- `not sent: <reason>` reopens the card. The phone's "Try again" is his new answer, never a retry. A typed card
  lapses 1 h after its ask (`onSilence: drop`), so a Try again, a "Your draft" Send with words unchanged, or a held
  Send that comes after the lapse asks a **new** typed card with the same words and the newest `seenUpTo`, never an
  answer the server would refuse.
- `may have gone:` stays answered.
- Blocked by a new message: `not sent: Mai wrote since you started typing`.

**`decisions.jsonl` growth, decided now.** Each typed send adds about 1.5 KB of lines; at 100 a day that is about
55 MB a year, and `agentQuestionsNow` scans the file. Typed cards stay in `decisions.jsonl` (no second file, no later
move: moving settled lines would rewrite append-only memory). `agentQuestionsNow` runs per answer, every `POLL_MS` in
`decisionResult`, every minute in `pushNew` and per held-poll `draft` event, and typed sends (about 4 lines each, 100 a
day) grow the file about 30 times past today's 1,165 lines within a year. PR B benches `agentQuestionsNow` over 10 years
of synthetic typed cards on a copy **before step 3**. Past 100 ms, **B builds** the derived index of settled card ids
(rebuildable, under `derived/`, written by `agentQuestionsNow`'s own reader, never a move of lines) in the same PR; it
is never shipped as known debt.

### 5.2 Draft bubbles (D40)

**Shape.** `MessageDraft.bubbles: z.array(z.string().min(1).max(4000)).min(2).max(6)`. Each bubble is also capped by
the chat's `maxText`.

- It cannot come with `text` (`kindProblemOf`).
- It is chat only.
- `translations` has the same length.
- `files`, `onMessage` and `mentions` belong to the first bubble.

**The bubble loop, one loop.** `draft-send.ts` is at 785 lines, so PR B first splits it with a pure move:

- `draft-send.ts`: checks, `sendDraft`, `unsendDraft`
- `draft-send-parts.ts` (new): how one answered draft reaches its path: the bubble loop, and the edit send

The loop is over **bubbles only**. It calls `path.send` once per bubble with a one-bubble draft (bubble 0 carries
`files`, `onMessage` and `mentions`) and leaves file splitting inside each path, as today (`partsOf` in
`sources/matrix.ts`'s `sendEvent`, text as the first file's caption; `messages-app.ts`'s own order, files first, text
last). So no third splitter is written. The loop owns the gap, the send ids and the progress:

1. Bubble `i`'s send id is `<sendId>.b<i>`, where `<sendId>` is today's `<id>` or `<id>.v<n>` (Matrix dedupes a
   repeated txn and would give back bubble 0's event, the #2282 pattern). A one-bubble draft keeps today's id.
2. Bubbles go in order, `BUBBLE_GAP_MS = 1000` apart. Before each bubble after the first, it **freshens the archive,
   then** re-runs `wroteSince` with `ownIds` holding the bubbles confirmed so far, and the network block.
   - `wroteSince` reads the archive's copy, which trails the network by the copier's interval (the ponytail at
     `draft-send.ts:533`; WhatsApp is read from its archive, about every 5 s, §4.7). Bubbles 1 s apart would almost never
     see someone writing mid-burst, and D40's stop would not work.
   - So the loop takes a `freshen(channel)` probe from its caller (`memory/` never touches the archive's triggers):
     host passes one that asks that source's copy (`COPY_NOW_DIR/<source>.stamp`, §4.7) and waits for the archive's `MESSAGES_ARRIVED`
     or 1.5 s, whichever is first. iMessage's chat.db is read live, so its probe returns at once. The gap is then the
     later of 1 s and the probe.
   - Case `multi-bubble-stops-on-new-message` runs on a copy-lagged fake source (its archive shows a message only after
     a copy was asked): Mai's message written on the network between bubbles 1 and 2 stops bubble 2.
3. Progress reports `{part, of, state, id}` through `onStep` as each bubble is confirmed. No line is written per bubble:
   `sendOnAnswer` still appends one outcome line at the end, with every confirmed id in `eventId`/`moreEventIds`
   (`sentIdsOf`).
4. `sendLimitMs` counts bubbles: the sum of `limitMs` per bubble plus `(n - 1) × max(BUBBLE_GAP_MS, FRESHEN_MS)`,
   `FRESHEN_MS = 1500` being the probe's cap (step 2: the gap is the later of 1 s and the probe), so the phone's wait
   and `withOutcomeOf`'s "never ended" agree on the whole loop without leaning on `ACT_GRACE`.

**Stops.** A failure or a new message after `k` of `n` bubbles stops the rest.

- **The answered card stays answered.** Its outcome is a `send-failed` line worded by `laterPartFailed`
  (`sources/shared/contract.ts:69`): `may have gone: <k> of its <n> parts were sent, the next was not sent (<why>)`, with
  `eventId`/`moreEventIds` naming what went when the next was surely not sent (a new message, or a `not sent:` failure). It never
  starts with `not sent:`, so `isNothingSentOf` never voids it and nothing already sent goes twice.
- **The remainder card.** When the rest was surely not sent, the same `appendJsonl` in `sendOnAnswer` (already a
  `decisions.jsonl` writer; `memory.md` names the new line) adds a copy holding only the unsent bubbles:
  - an `asked` line with `remainderOf: <id>`, a new id, the original's asker, options and `origin` (a typed card's
    remainder is typed: `isTypedCard` holds, so it stays out of his inbox and `read_thread`); `fromSuggestion` is
    dropped (the remainder is not the suggestion's whole);
  - its deadline: a typed remainder's is the stop instant + 1 h (the typed minimum); an agent remainder keeps the
    original's when it is at least 1 h after the stop, else the stop instant + 1 h, so no remainder is born past its
    deadline;
  - `at`: the stop instant (the line's own time only), and `since`: the stopping cursor, `{at, id, sameSecond}` of
    the message that stopped it with every id read in its second (as `SendFailed.wrote`, §5.1 check 4), so
    `sinceOf` counts only what came after that second's seen messages: on WhatsApp's second-precision archive the
    stopping message, and any sibling in its second, never block the remainder. `seenUpTo` is not copied;
  - `bubbles`: the unsent ones, or `text` when one is left (`bubbles.min(2)` holds); `files`, `onMessage` and
    `mentions` dropped when bubble 0 went (they went with it); `translations` cut to match;
  - a `delivered … silent: true` line, like a hand edit's; it is asked past contest (the original held the chat).
  - The bubbles already sent are in the original's send ids (`eventIdsOf`), so the own-send exemption covers them on
    its answer.
- **The phone learns of it from the answer.** `answer_decision`'s result carries `stopped: {sent, of, remainder,
  why}` (§4.6), and `read_chat_page`'s `draft` names the remainder with `remainderOf` and `notSent` (§4.2), so a
  phone that lost the answer still finds it. Kit tells a partial stop (`remainder` set: k bubbles sent, the rest Not
  sent, Try again answers the remainder's ref) apart from a real may-have-gone (`remainder` null: no retry).
- When the next bubble may have gone, no remainder is made: he reads the chat first.
- Every bubble is stamped at ask, and the loop sends only stamped bubbles.
- Cases `multi-bubble-stops-on-new-message` and `multi-bubble-remainder-never-resends` (answering the remainder sends
  only the unsent bubbles, is not blocked by the message that stopped the loop, and a one-bubble remainder is `text`;
  a typed card's remainder is typed, has no `fromSuggestion`, is not in his inbox, and its deadline is the stop + 1 h).

**Who writes bubbles.** Quick suggestions and his typed cards in B; agents from D, once the phone draws them. The
style decides the count (§7.3). B does **not** document `bubbles` for agents in `decision-request.ts` while it
refuses them; D documents them in the same change that deletes the refusal.

**The phone draws them before any agent may ask them.** Today's phone card model has no `bubbles` (Kit
`Decision.Draft`, `ios/Kit/Sources/LifeConnector/Models/Decision.swift`: `text` optional), so a bubbles card would read
"To Mai" with no words in his inbox, its notification and on the Watch, while Send sends every bubble: not "exactly as
shown". So:

- B refuses `bubbles` on any card that is not typed ("Not asked: this draft kind needs the phone update"), behind one
  constant in `decision-request.ts` (`replacesMessage` and `forwards` are typed only for good); typed cards and
  suggestions reach only a phone that asks them, so they are unaffected. So no bubbles card ever reaches a build
  before D, and `read_inbox` gives a bubbles card its `bubbles` only, never a joined `text` (no compatibility join:
  "no pilot users: no aliases", 6 Dec).
- D adds only `bubbles` and `translations` to Kit `Decision.Draft` (`replacesMessage` and `forwards` are typed only,
  and typed cards never reach the inbox, a push or `read_thread`, §5.1 check 2), with one accessor mirroring the
  server's `bubblesOf`, `Draft.bubbleWords` (`bubbles ?? [text]`) and `Draft.bubbleTranslations`; `DraftBlock`,
  `DecisionNotification.drafted`, `canHandEdit`, the inbox's edit, the composer and the notification read only those.
  D deletes B's refusal outright (the constant, its error text and B's refusal test; never flipped, no dead switch),
  documents agent `bubbles` in `decision-request.ts`, re-records the `read_inbox`
  wire fixture from the server test that asks an agent card with bubbles (#2640, never hand-edited), and the one
  phone install follows D at once (§12.0). Case `bubbles-card-shown-whole` (D).

**Edit as is.** `editDraftByHand` (`memory/hand-edit.ts:52`) stops refusing drafts with files or `onMessage`. It
keeps them and takes **one call carrying every bubble he changed**, `{bubbles: [{i, text, translation?}]}` (through
`answer_decision {ref, edit}`, widened from a string; PR D moves the Life thread's own hand edit to this shape and
deletes the string form on both sides, `decision-tools.ts:150` and Kit `AnswerRequest.editing(_:to:)`), so editing three bubbles is one withdraw-and-copy, one
withdrawn line and one new id. A changed bubble's `translation` is what he sent with it (for an edited translated
bubble, its on-device back-translation, §6.3), never his old words. The answer returns the copy's ref
(`{kind: "edited", ref}`); the phone answers **that** ref, never the withdrawn one. A `reaction` draft stays refused,
since it has no words. `notSent` can't be carried (it comes from a `send-failed` line on the card's own id,
`agent-question-state.ts:44`, and the copy has a new id), so the remainder's one mechanism is used: the copy keeps
`at: stored.at` (`hand-edit.ts:76`, unchanged) and gains `since: sinceOf(d)`, the whole cursor object (its blocking
second's ids included), never a bare instant in `at` (which would lose the cursor's ids, and the message that blocked
it would block the copy). Cases `hand-edit-keeps-files`, `hand-edit-one-call` (B; the latter also checks that a copy
made after a block on WhatsApp, where the blocking message shares a second with another, is refused by neither).

### 5.3 The thread moved (D16): it flows on

When a send is blocked because someone wrote:

- **His typed card:** it reopens. The phone keeps his text in the composer as "Your draft"; the open card holds
  nothing (§5.1), and his next Send withdraws it.
- **An agent's draft, sent unedited:** it reopens. The new message is an arrival, and it wakes the chat's holder
  through the existing route (`desk/wakes/arrival-route.ts`). The page shows "Redrafting…" until a `revises` card
  lands or the card is withdrawn.
- **An agent's draft he edited:** his edited words stay in the composer as "Your draft". Sending them is a typed card
  that preempts the agent card.
- **A fresh draft always arrives, from the server alone.** If no agent holds the chat, the server makes a quick
  suggestion for the new newest message at once; if the woken agent doesn't redraft within 2 minutes of the block, a
  server timer makes it then and pushes. The timer lives in `host/quick-suggestions.ts` and runs in the `chat-sync`
  process beside the arrival debounce (§7.2): `chat-sync` watches `DECISIONS` (`onFileChange`), sees each new
  `send-failed` line with `wrote` on a chat card, and starts that chat's 2-minute timer; it pushes
  `chat.suggestions_ready` (honouring the chat's `notify`, §8.2), so it arrives with the page closed or the app in the
  background. The phone keeps no timer: it reads suggestions on open and on a `chat.changed` `draft` event, and shows
  "Redrafting…" until a `revises` card or a suggestion lands. Case `fresh-draft-after-block` (B).

### 5.4 Phone files into drafts

- The phone uploads through the existing `POST /files` (25 MiB, `ask-files-routes.ts`), into the desk's store
  (`desk-store/ask-files.ts`).
- A typed card names each file `{upload: "<id>", name, type}`: the name and type the phone uploaded, since the
  ask-files store keeps them only on a thread entry (`desk-store/ask-files.ts:68-71`). **Host resolves them before
  memory sees the card**: `askCardAtConnector` calls `draftFileOf` (`host/draft-files.ts`, new), which copies each into
  `LIFE_STATE_DIR/draft-files/<digest>/<name>` (the name made safe: basename only, no leading dot) and hands
  `requestDecision` absolute paths, as an agent's draft gives. `stampFile` takes the name from the basename and the
  mime from the extension (`memory/draft-send.ts:133-150`), so Mai gets `IMG_2041.jpg` as a photo, not a hex-named
  octet-stream; a name with no extension gets one from `type`. `memory/` never imports `desk-store/`. Case
  `hand-edit-keeps-files` also checks the stamped name and mime.
- **One owner, by reference, not by card id.** `host/draft-files.ts` writes the folder and sweeps it (hourly, on the
  watcher's job): a file stays while any card in `agentQuestionsNow` names it (pending, sending, a hand-edit copy, a
  remainder, or a `not sent` under 7 days old), **or while it is younger than 1 h** (it is copied before its `asked`
  line exists, as `sweepAskFiles` keeps `UNCLAIMED_FOR`), and is removed once neither holds. So a copy never loses its
  files, and a sweep between the copy and the ask never deletes one.
- At most `MAX_FILES` (10).

### 5.5 Words-carrying acts, as card draft kinds

**Its Face ID parts were superseded 9 Dec: no Face ID.**

**The `SendPath` contract** (`sources/shared/contract.ts`). Four optional members are new and one is widened. Each takes the
message `id` as `read` gives it (each path maps it to its network's event or guid, as `eventOf` already does), resolves
once the network or Messages **confirms** (the echo read back from the archive, the homeserver or chat.db), and is
never retried. A member is absent where the source can't do it at all; a chat that can't do it now is told by
`takes(chat)`, checked by the caller before the call.

```ts
/**
 * Replaces the text of his own message `id` with `text`: words leave, so only a card's send calls it
 * (`draft-send-parts.ts`, for a draft with `replacesMessage`). Throws `not sent: …` (nothing changed: refused, too old, no room) or `may have gone: …`
 * (handed over, no confirmation in time), like `send`.
 */
edit?: (chat: string, id: string, text: string) => Promise<void>;
/** Removes his own chat reaction `key` from message `id`. Throws `not done: …` or `may have happened: …`. */
unreact?: (chat: string, id: string, key: string) => Promise<void>;
/** Sends his read receipt up to message `id`. Throws `not done: …` or `may have happened: …`. */
markRead?: (chat: string, id: string) => Promise<void>;
/** Shows (`on`, lapsing after 15 s unless renewed) or clears his typing in `chat`. Throws `not done: …`; never confirmed. */
typing?: (chat: string, on: boolean) => Promise<void>;
/**
 * Widened from "His Undo of a send": deletes any of his own messages `id` for everyone. Whether it may now is decided
 * only by the existing `unsendLine(chat, sentAt, now)` (`sources/shared/contract.ts:116-117`; Matrix's `deleteLineOf`,
 * `matrix.ts:797`), which the caller asks first, as `unsendDraft` already does. Called by `unsendDraft` (his Undo) and
 * `actInChatByHisWord` only. Throws today's `not deleted: …` (`matrix-redact.ts`, `NOT_DELETED` in `draft-send.ts:713-735`).
 * The comment's "(iMessage, mail)" becomes "(mail; iMessage only through iMessage automation)".
 */
unsend?: (chat: string, id: string) => Promise<void>;
```

- **Unsend keeps one check and one wording.** The server's only check is `unsendLine`: `act_in_chat unsend` calls it
  before `unsend`, as `unsendDraft` does. iMessage's path gains an `unsendLine` (2 minutes from `sentAt`, Apple's
  window, while automation proved `unsend`; else why not). `ChatTakes.unsend` (below, and §4.2's `takes`) is only what
  the phone draws the menu item and the confirmation's window from, read from the same value `unsendLine` reads
  (Matrix: the `RoomFeatures` `deleteLineOf` reads; iMessage: the one `IMESSAGE_UNSEND_S` constant), never a second
  rule. `unsend` and `unsendLine` speak today's `not deleted:` (as Undo does), so he never reads "not deleted: not
  done: …"; `actInChatByHisWord` maps `not deleted: <why>` to `{refused: "Not deleted: <why>"}`.

- `actInChatByHisWord` maps `not done: <why>` to `{ "refused": "Not done: <why>" }` and `may have happened: <why>` to
  `{ "done": false, "unsure": "<why>" }`; the phone shows the second as "May not have worked: check <app>".
- `scripts/imports.test.ts` pins the callers: `edit` only from `memory/draft-send-parts.ts`; `unreact`, `markRead`
  and `typing` only from `host/chat-acts.ts`; `unsend` only from `memory/draft-send.ts` (`unsendDraft`, which stays
  there) and `host/chat-acts.ts`.
- `takes(chat).typing` and `takes(chat).readReceipts` for a bridged room read his account's joined state
  **synchronously**: `SendPath.takes` is synchronous (`sources/shared/contract.ts:107`) and is called per row by `read_chats`,
  the refusal and `read_chat_list`, so no HTTP call can sit there. It is one read of the homeserver's database
  (`local_current_membership` for his user and that room, the same SQLite the archive copier already opens), never pins
  or a cache (R8). B benches it on a 100-row `read_chat_list` page at 10 years (within R1's 250 ms budget; past it,
  one membership query per page, not per row).
- **Undo on act cards is refused.** `answer_decision {undo}` (`decision-tools.ts`, `unsendDraft`) deletes a sent card's
  `eventIdsOf`. For a `reaction` card that would "undo send" a tapback row's guid, and for a `replacesMessage` card it
  would redact the `m.replace` event on Matrix and do nothing meaningful on iMessage. So `unsendDraft` refuses both:
  "Not undone: remove the reaction from its message" and "Not undone: edit the message again". His reaction is removed
  with `act_in_chat unreact` (§5.6). Tested beside `unsend-only-his-own`.

**Per source.** WhatsApp sends through its bridge's portal with the same `matrixSend("whatsapp", …)`
(`whatsapp-source.ts`), so it shares the Matrix column; a WhatsApp chat with no portal room throws
`not done: WhatsApp has no bridged room for this chat` (and `takes` says no, so the phone hides the item).

| Member | Matrix (`matrixSend`, `sources/matrix/matrix-send.ts`; also WhatsApp) | iMessage (`messagesAppSend`, `sources/messages-app.ts`) |
|---|---|---|
| `send`, reaction draft | existing `m.reaction` with `m.annotation` | automation `react <guid> <key>` (a tapback or an emoji); confirmed by the new 2000-range row whose `associated_message_guid` is the target; returns that row's guid as the send's id, like every send (read format by `messageIdOf`, §5.1 check 4) |
| `send`, reply (`onMessage` + text) | existing `m.in_reply_to` | automation `reply <guid> "<text>"`; confirmed by the new row's `thread_originator_guid`; returns that row's guid as the send's id, so the own-send exemption covers his reply. A reply with files is refused by `takes` ("Messages replies carry text only"); files without `onMessage` go by osascript as today |
| `send`, text and files | existing | osascript, unchanged (`tell`, `tellFile`) |
| `edit` | `m.room.message` with `m.new_content` and `m.relates_to: {rel_type: "m.replace", event_id}` on his event; confirmed by the edit's version in the archive (`archivedVersion`) | automation `edit <guid> "<text>"`; confirmed by `date_edited` moving on that row. Apple's window: 15 min, 5 edits (`takes.edit = {maxAgeS: 900, maxCount: 5}`) |
| `unreact` | redaction (`redactMatrixEvent`) of his `m.reaction` event, found in the archive's `reactions` table (`fromMe = 1`, that key, not `removed`); confirmed by the redaction row | automation `unreact <guid> <key>`; confirmed by the 3000-range row |
| `unsend` | existing redaction, gated by `deleteLineOf` | automation "undo send"; confirmed by the row's emptied body and `message_summary_info`. Apple's window: 2 min (`takes.unsend = {maxAgeS: 120}`) |
| `markRead` | `POST /_matrix/client/v3/rooms/{room}/receipt/m.read/{event}` as his account (`readOwnerAccount`); confirmed by its 200 (his receipt row in `receipts_linearized`) | automation `mark-read <chat guid>`; confirmed by `is_read` on the chat's incoming rows |
| `typing` | `PUT /_matrix/client/v3/rooms/{room}/typing/{OWNER}` `{typing, timeout: 15000}` | automation `typing on|off <chat guid>` |

**How an iMessage draft reaches `imessage-cli`.** `messagesAppSend().send` picks the route per part, inside the one
send path, so `sendDraft` and the "one Messages.app send" pin are unchanged:

1. A part with `reaction` goes to `automation.react`; a text part with `onMessage` goes to `automation.reply`; every
   other part goes to osascript as today.
2. `automation` is one private object in `messages-app.ts` (the only file that runs `imessage-cli`), built from
   `imessage-automation.json`: an act missing from its `acts` is never called, because `takes(chat)` already said no
   and `refusal` (now `takesProblemOf(d, takes(chat))`, not the `TAKES` constant) refused the card at ask.
3. Each call is one `imessage-cli` run with a 10 s hand-over limit like `HAND_OVER_MS`; a kill after hand-over is
   `may have gone:`, a refusal before it is `not sent:`.
   - **Never while he is in Messages.** Every `imessage-cli` act (react, reply, edit, unsend, unreact, mark-read,
     typing, the live test) is refused before hand-over while Messages is frontmost on the Mac: `not sent: Messages
     is in use on your Mac` (`not done:` for a content-free act). A UI-driven reply or edit could otherwise land in
     the chat he is composing in, and its clipboard use race his own copy. The frontmost read is the one the test
     and the typing read already use (one helper in `messages-app.ts`). Plain osascript sends (text, files) are
     unchanged.
4. The message guid comes from chat.db by the id `read` gave (the same lookup as `readImessageAt`).

`ChatTakes` gains:

- `edit: false | {maxAgeS, maxCount?}`
- `unsend: false | {maxAgeS?}`
- `typing: boolean`
- `readReceipts: boolean`, where Meta's absent flag means false until L5
- `maxText`

They are read from `RoomFeatures` (`matrix-content.ts:10`, widened to `edit`, `edit_max_age`, `edit_max_count`,
`typing_notifications`, `read_receipts`, `max_text_length`), or from the iMessage live test.

| Act | Draft | Path | Check | SECURITY |
|---|---|---|---|---|
| Message, bubbles, files, reply | `text` or `bubbles`, `files`, `onMessage` | `SendPath.send` | `takes`, `wroteSince` | existing card line, widened (S3) |
| React | `reaction` + `onMessage` (exists, `draft.ts`) | `send` | `takes.reaction` (the allowed keys); typed: never contests, no `wroteSince` (§5.1) | existing |
| Edit his message | `replacesMessage` + `text` (typed only) | `SendPath.edit` | `fromMe`, within `takes.edit`, at ask and again before send; never contests, no `wroteSince` (§5.1) | S3 |
| Forward | a typed card into the target chat with `forwards: {message, digest}` | `send` | source readable and unchanged since the preview (its digest, §5.1); target `takes.file` for files; a new-message card in the target chat (preempts, `wroteSince` there) | S3 |

**React is one gesture (PR D):** the long press's reaction bar asks a typed card (the `typed` part, §4.6; draft `reaction` +
`onMessage`, the message's own `chat`) and answers it at once:

- delivered silently like every typed card (never pushed, never in his inbox: check 2);
- never preempts nor waits on another card in that chat, and skips `wroteSince` (§5.1 checks 3 and 4);
- Superseded 9 Dec: no Face ID. Previously: Face ID per `face_id_before_send`, asked before `request_decision` (§5.1 check 5): `on` asks it, `off` doesn't
  (§8.3; named for his veto, §13);
- the answer runs in `LifeActions` with one `life/answerKey` made at his tap, so a dropped answer repeated is never sent
  twice (`ios/AGENTS.md`).

Copy is phone-only.

### 5.6 Chat acts (content-free): `act_in_chat`

There is one writer, `actInChatByHisWord` (`server/host/chat-acts.ts`, new):

- his phone only (`caller.isHisPhone`, §5.1): never the door, the desk, an agent, the main session, nor another
  client on his token;
- `scripts/imports.test.ts` pins it as the only caller of `SendPath.unreact`, `markRead` and `typing`, and of `unsend`
  beyond his Undo;
- each act is logged (`chat.act`) and recorded for `read_action_log`, except typing: only its on and off changes are
  recorded there, never a 10 s renewal (renewals go to the event log alone), so his typing never floods the action
  log.

| Act | Path | Checks | Switch | SECURITY |
|---|---|---|---|---|
| `unreact` | Matrix redaction of his own reaction event (`sources/matrix/matrix-send.ts`); iMessage automation | his reaction exists and is not removed | none (it removes what he added) | S4 |
| `unsend` | Matrix redaction, as Undo (`unsendDraft` generalized from "his answer's message" to any message of his); iMessage automation | `fromMe`, `unsendLine` says nothing (§5.5), `confirmed: true` from the phone's confirmation sheet that names the window | none (a confirmation, no card: no words leave) | S4 |
| `read` | Matrix `POST /rooms/{id}/receipt/m.read/{event}` as his user (joined room); WhatsApp through its bridge for portal chats; iMessage automation `mark-read` | `takes.readReceipts` | `messaging.readReceipts[source]`, **off by default** | S5 |
| `typing` | Matrix `PUT /rooms/{id}/typing/{user}` `{typing, timeout: 15000}`; iMessage automation | `takes.typing` | `messaging.typing[source]`, **off by default** | S5 |

- **One tap, one call.** `act_in_chat read` always advances `readInLifeThrough` (and clears `markedUnread`) through
  the marks writer (`host/chat-marks.ts`, the one writer), then sends the receipt only when the switch is on: with it
  off the answer is `{done: false, skipped}` and the Life mark is already moved; the phone never makes a second
  `change_chat_marks` call. One name everywhere: `readInLifeThrough` (also `change_chat_marks`' request key, §4.6).
  Case `chat-signals-off-by-default`.
- Turning a switch on needs Face ID on the phone (§8.3). So `change_setting`'s `messaging` part is taken from his
  phone only (`caller.isHisPhone`): the main session's door (`doorRoles: ["main"]`, `his-word-tools.ts`) and any other
  client on his token are refused it ("Not done: turn this on in Settings → Messaging"), so neither Ask Life's words
  nor a steered chat client turns on receipts or typing without Face ID. Case `messaging-switches-off-the-door` (B;
  also a plain app on his token without the `phone` claim is refused).
- When the phone calls `read` (on reading a chat, PR C) and `typing` (from the composer, PR D): §10.4 "Read on open"
  and §10.5 "His typing". The switches reach the phone as `chat.signals` (§4.2).
- **Delete for me** is `change_chat_marks {hide}`, Life-only. No live room offers `delete_for_me`. If a network ever
  does, it becomes a chat act with its own SECURITY line.
- The "No universal Undo" pick (30 Nov) holds. Unsend is a separate menu item for his own messages within the chat's
  window, never an undo of anything else.

### 5.7 iMessage automation (D35, D37)

**Binary: one path, settled before code.** PR B's first act on automation is live proof L1a: does
`github.com/beeper/platform-imessage` ship a release binary for this Mac at the pinned tag? B then builds **one** path,
never both:

- a release binary: pinned by version and sha256 in `core/pinned.ts`, downloaded once when he turns it on
  (`github.com` is already a named host, so `what-leaves.test.ts` needs no new host; S9);
- no release binary: built from the pinned tag in `scripts/app.ts` into Life.app, with `NOTICE` and `licenses/`
  updated (MIT); no download code in `core/pinned.ts`, and S9 reads "bundled in Life.app" instead.
- The PR body quotes L1a's outcome.
- Only `sources/messages-app.ts` runs it (`imports.test.ts` adds it to `running(...)`).
- `messagesAppSend` stays the one iMessage send path: osascript for text and files, `imessage-cli` for reaction and
  reply parts, chosen per part (§5.5).

**Setup step.** In `apps/mac/Sources/LifeApp/SetupSteps.swift` and `SetupSources.swift`, under the iMessage row:
"Let Life react, reply and edit in Messages".

1. Copy: "Life uses Messages on this Mac to react, reply, edit and mark read when you tap. Nothing leaves your Mac
   except what you send."
2. It opens the Accessibility pane through the permissions helper (`host/mac-access.ts`).
3. It asks Automation (Life → Messages).
4. Then it runs the live test and shows a check per action.
5. The phone mirrors it as an access card's "I'm at my Mac".

**Live test.** `proveAutomation` (`messages-app.ts`) runs **only on his tap**: the setup step's button, or an access
card's "I'm at my Mac" (D35). Never on its own. It runs only on his note-to-self chat: it sends one message with the
fixed text `Life automation check`, reacts, unreacts, replies, edits, then unsends both messages, marks read and reads
`activity-status`. iMessage carries these through Apple, so they are sends: S14 names them, and his tap is what sends
them.

- **His note-to-self chat** is no stored concept today; B defines it once: the iMessage chat whose `chat_identifier`
  is one of his own handles (phones and emails on his `truth/` entry, `truth/me.md`), 1:1 with himself.
  `proveAutomation` refuses to run when none is found ("Not done: Messages has no chat with yourself yet").
- **Every row the test makes carries the fixed text.** Its reply's and edit's text both start with
  `Life automation check`, and its tapback and un-tapback rows quote it (Messages writes them as `Liked "Life
  automation check"`). Every test message ends unsent.
- **Its rows are dropped from memory by id, not by text.** `proveAutomation` reads each row back from chat.db, and
  records its id (read's format, `imessage:<guid>`) in `imessage-automation.json`'s `testRows` as it reads it, before
  the next act. `isLifeOutput` (`memory/units.ts:589`, whose `Pick` gains `id`) also matches an event whose id is in
  `testRows`, read through one `core/` reader as `lifeChat()` reads its setting. So no test row, reactions included,
  enters memory as his words ("Life's own output never re-enters memory"), and a message of his that happens to say
  `Life automation check` is never dropped. Its test feeds the five rows (message, tapback, un-tapback, reply, edit)
  and expects each matched, and the same text with another id kept.
- This changes what memory reads (forward-only, nothing re-processed): B's debt plan says so, against §5's "memory
  pipeline not changed".
- `imessage-cli` uses the clipboard for text (L1): the test and every send through it save his clipboard first and put
  it back after.

Each result is read back from chat.db. A pass writes
`LIFE_STATE_DIR/imessage-automation.json`:

```json
{ "provenFor": "<cli version> <macOS build>", "acts": ["reaction", "reply", "edit", "unsend", "read", "typing"],
  "testRows": ["imessage:<guid>", "…"] }
```

**When it applies.**

- iMessage `TAKES` (`messages-app.ts:49`) widen only from that file's `acts`, through `takes(chat)`, never by name.
  Mentions stay false.
- `testRows` only grows: a re-test appends, and emptying `acts` keeps it.
- A new macOS build or CLI version empties `acts` (nothing re-tests on its own) and shows the access card "Check
  Messages automation again", whose "I'm at my Mac" runs the test. Until he taps, iMessage keeps text and files only.
- The test never runs while Messages is frontmost: it waits and says "Messages is in use".
- Cases `imessage-automation-unproven` and `imessage-automation-test-only-on-tap` (an OS change empties `acts`, asks
  the access card, and the fake runner records no CLI call until the tap).

---

## 6. Languages and translation

### 6.1 His languages (truth)

**Schema.** `records/truth.ts:35` changes from

```ts
language: z.enum(["en","fr","th"]).optional()
```

to

```ts
languages: z.array(Bcp47).min(1).max(8).optional()
```

**No migration of `truth/`.** `.claude/rules/memory.md` says "`truth/` and the archive are never migrated" and
"the code reads only the new name, no alias". So the 19 changes are written the way any truth change is: by his own
words, through the one writer, one at a time.

- **The writer's own input first.** `host/change-directory-entry.ts:80` (`language: z.enum(["en","fr","th"])` in the
  `Change` action) becomes `languages: z.array(Bcp47).min(1).max(8)`, applied at `:397`, which writes `languages` and
  deletes any `language` key on that entry. The `change_directory_entry` description (`his-word-tools.ts:240`) names
  `languages`.
- **The 19 writes are made in B, by his words of 8 Dec night, quoted verbatim (D36, D38).** `decisions.md`'s third
  round rules it: write his languages to his entry through `changeDirectoryEntry` "once the languages field exists
  (PR B), quoting his words", and the 18 contacts carry over (his OK). `said` is always his words verbatim, never a
  summary, and his words for both are in the 8 Dec session's transcript (Claude Code session
  `13521d38-c70c-4945-9202-d8170e121b7d`, its `.jsonl` under `~/.claude/projects/*t3-77bf0194*/`, user lines 735 and
  754, 8 Dec 2026 15:32 and 15:33 UTC, as comments on the quoted questions):
  - his entry: `said` = "this is my truth. English and french OK but I want thai translated" (answering "Your own
    languages: your yes to save English, French and Thai as a real setting"); the line before it in the same message,
    "mostly the anythig i want since I already speak french and english fluently no translate needed", is cited in
    the commit message beside it;
  - each of the 18 contacts: `said` = "sure OK" (his answer to "some of your contacts have a language noted in Life …
    I'd change it so a contact can have several languages … Their current values carry over … OK?"), the question
    quoted in the commit message.
- **B step 15, after B runs in Life.app (the order matters).** The old schema rejects `languages`, so the writes wait
  until the live checkout is at B's merge and Life.app was restarted on it (its `bun life validate` accepts
  `languages`). Then, from the live checkout (never a worktree), the B workflow runs the 19 `bun life
  change-directory-entry` writes one at a time (his entry `languages: ["en", "fr"]`; each contact `languages: [x]`
  from its `language: x`), each with its `said` above, then `bun life validate`, and B's wrap-up quotes the run. This
  is not a desk agent (`host/cli.ts:208-211` bars those), and the words are his, as `decisions.md` asks.
  - **Mail only as the fallback.** If the transcript can't be read or those lines are not there, nothing is written,
    and the morning mail asks him to say it in his own session (§13); never words written for him.
- **The fold, only until step 15, named in B's debt plan with a `debt` issue filed in B.** Between B's merge and
  step 15, the live truth still holds `language`. `records/truth.ts` parses an old `language: x` as `languages: [x]`
  (a `z.preprocess` on read; nothing writes it), so validation and readers never break. `.claude/rules/memory.md` says
  the code "reads only the new name, no alias", so this is debt for minutes, not a kept alias: **PR D deletes it**,
  once `bun life validate` on the live checkout shows no `language` key (D's PR body quotes that run), with the
  `person-languages-list` row "an old `language:` key fails validation", and closes B's issue. If step 15 fell back to
  the mail and his words have not come by D's merge, D keeps the fold and the issue stays open, blocked on his words.
  A test fails if `changeDirectoryEntry` ever writes `language`.
- Case `person-languages-list`.

**Readers moved to the list:** `memory/pages.ts:108`, `memory/naming-context.ts` (its `:579` `LANGUAGES[b.language]`
map becomes a BCP 47 name per code, `Intl.DisplayNames`, for every language in the list), `memory/voice-naming.ts:132`.
These are model inputs (a page's text and hash; the naming brief), so a **one-language entry renders exactly today's
text**: `speaks fr` on the page, `speaks French` in the brief (`Intl.DisplayNames` gives the names `LANGUAGES` holds
today for `en`, `fr`, `th`; a test pins the page text and hash and the brief's line unchanged for a one-language
person, so no page is rebuilt and no naming cache moves). Only a list of two or more is new text (`speaks en, fr`;
`speaks English and French`). The PR re-runs the naming stage's cases (`bun scripts/eval.ts`, voice naming) once with
a two-language fixture person and states the outcome.

**The rule**, in one function (`memory/languages.ts`, new):

```ts
isTranslated(lang) = ownerLanguages() !== undefined && !ownerLanguages().includes(base(lang))
```

- **No value, nothing translated.** His entry has no `language` today (only contacts carry one, `records/truth.ts:35`),
  so until step 15 `ownerLanguages()` is `undefined`. Then nothing is translated (never "everything": that would turn
  English into English and pay for it), and `read_chat_list.owner.languages` is `null`, which the phone reads the same
  way. `language-rule.json` holds rows for both his entry `[en, fr]` and no value.
- Tests (`languages.test.ts`): with his entry `[en, fr]`, a French message from a contact is not translated, an
  English one neither, a Thai one is, `fr-CA` is not; with no value, none is.

The target is `settings.memoryLanguage`, which is a language name (`"English"`, `core/settings.ts:277`): one map in
`memory/languages.ts`, `languageCodeOf(name)`, turns it into the BCP 47 code `translateInto` and `isTranslated` use
(every name the setting offers has a row; a test walks them). There is no translation setting: Thai is translated
because it is not his.

### 6.2 Incoming (phone, on-device, nothing leaves)

- `LineTranslation` (`ios/LifeUI/DraftBlock.swift`) becomes `MessageTranslation` **in PR C**, which draws incoming
  translation on its chat page (§10.4), so C never ships it half built; D only reuses it under voice transcripts and
  in the composer. It takes `languages` and `translateInto` from `read_chat_list.owner` instead of hard-coded English.
- The rule is written once per side and pinned to one table: Kit's `isTranslated(lang, owner:)` and
  `memory/languages.ts`' `isTranslated` both read the shared fixture `language-rule.json` (the wire fixtures folder,
  #2640: `{ownerLanguages, cases: [[lang, translated]]}`, regional tags and Thai included) in their tests, so the two
  can't drift. Case `language-rule-one-table` (B writes the table, C's Kit test reads it).
- It translates a message that `NLLanguageRecognizer` is at least 0.8 sure is in a language where `isTranslated`
  holds, after `LanguageAvailability` checks the pair.
- It shows muted under the bubble ("Translated from Thai"). A tap shows the original.
- Never stored.

### 6.3 Outgoing

**The chat's language** (phone, never stored), one function in Kit `MessagingStore`, the only derivation (the server
sends data, `chat.languages`, never a language guess):

1. Most common detected language of the other side's last 30 loaded messages.
2. Else `chat.languages[0]` (the person's, or the group's most common).

**When the chat's language is translated for him:**

- The composer shows the translated bubble (what goes) over his words.
- The card's `text` is the translation and `translation` is his words.
- Apple Translation first. "Better wording" (one tap) calls `translate_text` on his provider with
  `prompts/messaging-translate.v1.md` (new). The prompt gets his text, the target, the chat's style lines (§7.3) and
  the last 10 messages, and returns `{text}`.

**Editing:**

- Editing his own words translates again, and Send is muted until that is done.
- Editing the translated bubble keeps it exactly and shows an on-device back-translation as a hint; that
  back-translation becomes the card's `translation` for the bubble, so `translation` never holds his old words beside
  a text they no longer match.
- Each bubble translates on its own (D40).
- Exactly what is shown is what goes.

Agent drafts keep `text` in their language and `translation` in his.

---

## 7. Drafts and quick suggestions

### 7.1 Who drafts

- **Agents** draft through matters (`desk/wakes/arrival-route.ts`), as cards, gated (`desk/decisions/gate.ts`), pushed
  once as `decision.new`. Nothing changes except the style digest (§7.3).
- **Life writes quick suggestions**, a derived model output: never a card, never a send, never in memory. They are not
  a second card producer, so draft contest rules are untouched.

  This is Life's own reading, like the matter filter. It wakes no agent, and no words become an instruction. The model
  sees no tools.

  It is written down as one new invariant line in `AGENTS.md` (§11.4) so the plan review judges it explicitly.

### 7.2 Quick suggestions

**Where it lives: `host/quick-suggestions.ts`** (new), not `memory/`. Its pre-check reads chat marks
(`host/chat-marks.ts`), the desk's wakes (`desk-store/agent-reads.ts`) and the owner's moment
(`host/owner-state.ts`), and it sends a push; memory may import none of these, and a suggestion is not memory. Its pure
parts (`suggestionInputOf`, the output schema) sit beside it.

**Triggers.** A code pre-check must hold first:

- the newest message is theirs, unanswered (no `fromMe` after it);
- the chat is not muted or archived in Life, nor its notifications off (on open too: one off switch);
- on arrival only, 1:1 or a group whose newest message names him, replies to him or asks a question; opening a chat is his explicit look, so the model decides for groups there (10 Dec 2026);
- newest message less than 14 days old;
- no card holding the chat (an open or sending agent card, or a sending typed card; an open typed card holds nothing,
  §5.1), except an agent card blocked by that newest message (`not sent: … wrote since`) with no `revises` card asked
  within 2 minutes of the block (§5.3's fallback).

Then it runs:

1. **On open:** `read_quick_suggestions` when a page opens.
2. **On arrival:** for chats whose effective `notify` is `on` or `quiet`. The debounce runs in `host/chat-sync.ts`'s
   loop (A's job), which already sees each arrival: it keeps one timer per chat and calls `suggestOnArrival(chat)`.
   - **It never races an agent's wake.** Agents wake only after `wakeSettleSeconds` (60 s by default,
     `core/preferences.ts:35`), so a 45 s debounce would push "Draft for X is ready" and pay a call before the agent
     even woke, then the agent's card would push again. So:
     - **Skipped at once** when an agent will wake for the chat: an open matter or standing wait whose wake filter
       names the chat, read from `desk-store/agent-reads.ts` (a new read, `isChatWatchedByAgent(chat)`, which runs
       each stored wake filter through the one matcher, `matcherOf` (`events/event-match.ts`, with
       `events/wait-filters.ts`; `desk-store` may import `events/`), on a probe arrival in that chat: no second filter
       implementation; host may not import `desk/`), or an agent's card holds it.
     - **Otherwise it fires at `max(45 s, wakeSettleSeconds + 15 s)`** after the last incoming message, and re-checks
       first: skipped if an agent turn was woken for that chat since the first of these arrivals, by
       `arrival.confirmed` (the asks answerer's event, `event-poll.ts:122`) **or** `matter.woke` (read from
       `desk-store/agent-reads.ts`), or a card now holds it.
   - So the agent drafts, Life doesn't double it, nor push twice. This is what makes "Draft for X is ready" fire for
     chats no agent holds. Case `suggestions-only-when-needed` gains the rows: a chat a matter watches makes no call;
     an arrival with an agent woken at 60 s makes no call at 75 s.
3. **After a block** (§5.3).

**Prompt.** `prompts/messaging-quick-suggestions.v1.md` (new). It names `{{owner}}`, never a pronoun, and has no tools.
It goes through his chosen provider by the metered seam every memory call uses: `begin("messaging-suggestions", …)`
and `step.ask` with reads made by `readsOf` (`memory/run.ts`), so its spend reaches `read_spending` under the run's
step name (`spendsOfLine`, `memory/spends.ts`). `scripts/imports.test.ts`'s `askOnce` pin (`run.ts`, `tally.ts`) is **not** widened. It is catalogued in `scripts/prompts-doc.ts`. `translate_text`
(`messaging-translate`) and the chat-style prompt (`chat-style`) go the same way. `begin` makes one folder under
`derived/memory/runs/` per call (`memory/run.ts:148`); at 40 to 60 suggestions and a few Better wording taps a day,
the existing nightly sweep `dropOld` (`host/nightly.ts:562`, runs over 30 days) bounds them at about 2,000 folders. No
new sweep, no second seam.

Input:

- the last 30 messages, file kinds as words, clipped to 6,000 chars;
- the style (**required**, §7.3);
- his languages and the chat's language;
- group or not;
- the chat's open matter title, if any.

Output (zod):

```json
{ "needed": true, "suggestions": [{ "bubbles": ["Yes!", "8 works"], "translations": null }] }
```

- 1 to 3 suggestions, 1 to 6 bubbles each, every bubble at most 600 chars.
- `needed: false` stores the "none", sends no push and shows no chips.

**Storage.** `derived/quick-suggestions/<sha(chat|newestId|styleDigest|promptVersion)>.json`. The same chat state is
never paid twice, and it is rebuildable. Files are content-addressed and written once (temp file, then rename), so the
gateway (on open) and `chat-sync` (on arrival, after a block) may both write one without losing anything. `chat-sync`'s
pass removes files older than 14 days (the pre-check's limit), so the folder stays bounded.

**Its push: one process.** Every suggestion push, its state and its removal live in the **`chat-sync` process**, the
one that sees arrivals and runs the debounce and the after-block timer (§5.3). `pushNewDecisions` (the watch process)
is not involved.

- `LIFE_STATE_DIR/suggestion-pushes.json` (`{ "<pushId>": { "chat": "chat:…", "forMessage": "msg:…", "file": "<sha>",
  "at": "…" } }`, written whole, entries over 14 days dropped) is written only by `chat-sync`, through
  `host/quick-suggestions.ts`, under `oneAtATimeAcross` all the same (a restart can overlap two passes). The gateway
  only reads it.
- On-open suggestions (the gateway's `read_quick_suggestions`) never push, so they never write it.
- `read_quick_suggestions {pushId}` maps a push id back to its chat and file through it (`gone` when absent or the
  chat's newest moved).
- **Removal**: when a chat's newest message changes (he replied in the real app, or someone wrote) and no new
  suggestion replaces it, `chat-sync` sends that pushId in a `decisions.removed` background push itself (the payload
  the phone already turns into `.removed`, `core/push.ts`), and drops the entry. So a stale "Draft for Mai is ready"
  leaves his phone.
- **Held while he sleeps, pushed at wake.** While `ownerMomentNow` (`host/owner-state.ts`) says he sleeps, a
  suggestion's push is held, as the gate holds a card: its entry is written to `suggestion-pushes.json` with `held:
  true` and no push. When `chat-sync`'s pass sees him awake, it pushes each held entry whose chat's newest message is
  still its `forMessage` (the removal rule below drops the stale ones, which were never shown). The suggestion still
  shows on open meanwhile. Row in `suggestions-only-when-needed`: a suggestion made at 3:00 while he sleeps pushes
  nothing then, and pushes once when he wakes; one whose chat moved before he woke never pushes.
- `notify: off` is a filter here (and in `pushNew`, §8.2), not a push level.

**Picking one** fills the composer as his editable draft, one bubble row per bubble. Send makes a typed card with
`bubbles` and `fromSuggestion` (§5.1).

### 7.3 Communication styles in 100% of drafts (D39)

**By construction.**

- `suggestionInputOf` and `translateInputOf` take `style: ChatStyleRead` as a non-optional argument, where
  `ChatStyleRead` is `{ digest, lines }` and `digest` may be the literal `"none"` with no lines (no style yet: the
  truthful style, as for mail below).
- `styleForChat(ref)` (`memory/communication-styles.ts`) is a **pure read** of stored files, and never writes:
  - a 1:1 whose handle resolves to a person with a page (`pagedNow`): that person's style;
  - a group, **or a 1:1 with no paged person**: the chat style, `chat-<sha8 of ref>.json` (so every chat has
    somewhere to keep one);
  - none stored yet: `{ digest: "none", lines: [] }`, and the caller records the want (below).
- Test `drafts-always-styled` fails if any suggestion or translation path is built without it.

**One writer, under the lock.** `memory/communication-styles/` is written only under `locked`
(`.claude/rules/memory.md` "One lock"):

- `memory/communication-styles.ts` keeps its one writer (`derivedRecordWriter`, inside `begin(…)`), now with two
  callers: the nightly step, as today, and **`host/style-refresh.ts`** (new), a watcher job, **the one maker of a
  wanted style**. It runs on each append to the wants file (`onFileChange`) and once a minute when it has work, and
  makes each style under `locked`, model call included, as the night does. While the lock is held (a night run), it
  waits and retries every 10 s; nothing is made outside the lock and no style lives anywhere but
  `memory/communication-styles/`.
- Style readers never write memory: `read_chats`, the `request_decision` refusal, quick suggestions and `translate_text`
  only read, and when a chat has no style
  they append one line `{ "ref": "chat:…", "at": "…" }` to `LIFE_STATE_DIR/style-wants.jsonl` (state, not memory;
  single-line appends under `oneAtATimeAcross("style-wants")`). The agent packet reads no styles and appends no wants.
- `host/style-refresh.ts` drains the wants first, then the event refreshes (below), makes each style (one call each;
  the 20-an-hour cap applies to event refreshes only, never to a want), and rewrites the wants file without the refs
  it persisted **under the same `oneAtATimeAcross("style-wants")`** the appenders take, so no append is lost to the
  truncation. One maker in one process is what makes two wants for one ref, from any process (gateway, `chat-sync`,
  the desk), one call: it keeps an in-flight set by ref.
- **When "writing exists".** D39 says a style is "made on demand when a draft needs one". `SAMPLE = {chat: 120, mail:
  30}` (`communication-styles.ts:40`) is a cap on the newest messages, not a minimum, and today's only gate is
  `sample.chat.length + sample.mail.length > 0`, counting either side: a chat where only they wrote would be styled
  from none of his words. So B adds `MIN_HIS_MESSAGES = 5`: a target has writing when its sample holds at least 5
  `fromMe` messages; below it, `"none"` is the truthful style, used as is, and no call is made. Tests: a chat where
  only they wrote (200 messages) reads `"none"` and makes no call; one with 5 of his makes one.
- **Which sample each target reads.** `styleSampleOf` and `communicationStyleTargetsOf` take only 1:1 chats with a
  paged person, unchanged. Chat styles (groups, unpaged 1:1s) read a new `chatStyleSampleOf(ref)`: that chat's newest
  `SAMPLE.chat` messages, his and others', his marked, through A's per-source chat page read (§3.3, `sources/`, which
  `memory/` may import) on the `(chat, at)` index. Mail styles for unpaged recipients read the newest `SAMPLE.mail`
  mails with that address through the mail source's `read`.
- **Waiting for the maker.** With no style and writing that exists:
  - Life's own suggestions and `translate_text` append the want and wait up to 60 s for `styleForChat` to return it,
    then draft with it: never `"none"` while writing exists. Past 60 s (the lock held by a long night step), an
    on-open suggestion answers `{state: "being made"}` and the phone re-reads on the style's `chat.changed`; an
    arrival suggestion is retried by `chat-sync`'s next pass; `translate_text` answers "Not ready: this chat's style
    is being made; try again in a minute".
  - **An agent's draft** is refused at ask: "Not asked: this chat's communication style is being made: read it with
    `read_chats` again in a minute". The want is made within the minute outside a night run, once per chat.
    `read_chats` (and `read_matter`, `read_people_and_organizations`) say `style: {state: "being made"}`
    with no digest meanwhile, so an agent that reads first never wastes a call.
- Case `drafts-always-styled` (merging `chat-draft-carries-style`, `group-gets-chat-style`,
  `chat-style-for-unpaged-one-to-one` and `style-made-once-on-demand` into one case, one test file): every
  suggestion and translation path needs a style argument; a group and an unpaged 1:1 get a chat style; a missing style
  with writing is made once (two concurrent wants from two processes, one call) and used by the suggestion that wanted
  it; with the lock held (fake), nothing is made until it frees, and the suggestion waits (or answers "being made" past
  60 s); a wants append during the truncation is kept; an agent draft meanwhile is refused "being made", and asked
  with the digest after.
- `docs/SCHEMA.md`'s `communication-styles/` entry changes: chat styles, written by the same writer; "rewritten whole
  when its inputs changed and it is a week old" gains "or on an event (§7.3), at most once a day per target".

**Agents.** `request_decision` with a chat draft from any card without the `typed` flag (§5.1) must carry
`styleDigest` equal to the chat's current digest (`"none"` only when no writing exists; "being made" is refused, above). Otherwise it is refused, naming the
tool, never the value: "Not asked: the chat's communication style changed or was not read: read it with `read_chats`
(`chat`) and draft with it". An agent can't copy a digest back without re-reading.

- **Every place an agent reads a style gives its digest**, read only: `read_chats`, `read_matter`'s
  `communicationStyles` (`memory/matters/matter-list.ts:639`), `read_people_and_organizations` (`communicationStyle`).
  The `ask/draft` page (`decision-request.ts:154`) documents `styleDigest` and where to read it, so no
  agent's first draft after B is refused for want of knowing the field.
- **The agent packet stays style-free** (`desk/assignments/agent-packet.ts`). Agents read the target chat's style and
  digest through the connector before drafting; `draftStyleRefusalOf` enforces that digest. The packet neither
  reads styles nor appends wants.
- His typed cards are exempt by the caller's `typed` flag (never by asker: the main session asks as `OWNER_ASKER` too
  and is checked).
- Covered by case `drafts-always-styled` (above).

**Mail drafts too.** An agent's mail draft (`channel: "gmail"`, through `request_decision`) is a draft, so D39 covers
it; it is not scoped out:

- The same refusal applies: `styleDigest` must equal the digest of the first `to` recipient's person style
  (`memory/communication-styles.ts` already samples mail as well as chat, `SAMPLE.mail`); a missing one is wanted, as
  above.
- The agent reads it from the person's page (`communicationStyle`, `memory/read-person-page.ts:413`, through
  `read_people_and_organizations`), which gains the digest. The refusal names that tool.
- **A recipient with writing but no page** (a person not `pagedNow`, or an address with no person): today's targets are
  paged people only, so the digest would stay `"none"` forever. B makes a mail style for them the way chat styles are
  made: `mail-<sha8 of the address>.json` in the same folder, by the same writer, from a want, with the same prompt
  as person styles (`memory-communication-style.v3`, unchanged: only its input target is new).
- A recipient with no writing between them yet has no style to learn from. There the digest is the literal `"none"`,
  which the agent must still pass: the refusal proves the agent looked, and "no style yet" is the truthful style. It
  becomes a real digest once writing exists.
- Group styles stay chat only; a mail to several people uses the first `to`.
- Case `mail-draft-carries-style`.

**Chat styles** come from a **new** prompt, `prompts/memory-chat-style.v1.md` ("how `{{owner}}` writes in this
chat"), for groups and for 1:1s with no paged person. It is new, not a bump of `memory-communication-style.v3`, so no
prompt version is bumped (an "Ask first" item). Files go in `memory/communication-styles/chat-<sha8 of ref>.json`, a
code-rewritten folder (`memory.md`).

**Refresh on events**, instead of weekly only, found by `host/style-refresh.ts` from `decisions.jsonl` and the
archive:

1. His sent typed card or hand edit in that chat (debounced 10 min).
2. 30 new messages in that chat since its style was made (D39: "a debounced count of new messages", anyone's),
   debounced 10 min after the 30th.

**What one pass reads, at 10 years.** The job keeps a cursor on `derived/chat-changes.sqlite`'s `changes.seq` (§4.7)
and reads only the `message` rows past it: the chats that changed in the last minute. For each, it counts at most 30
rows on the archive's `(chat, at)` index from the style's `at` (`limit 30`). So a pass reads a few dozen index rows,
whatever the history's length; the decisions side reads only lines appended since its last byte offset.

Each refresh happens at most once a day per target, and the job rebuilds at most 20 an hour. The nightly 200-call
pass stays as the floor.

**What teaches a style** (refines "drafts never learn from drafts", `sentDraftsOf`, which now keys each bubble):

- typed card bubbles, which are his writing, except:
  - a picked suggestion's bubble sent unchanged: compared, per bubble, against the `fromSuggestion.digest` stamped on
    the card at ask (never against `derived/quick-suggestions/`, which can be rebuilt or gone);
  - a translated typed card (it has a `translation`): its `text` is Apple's or the model's words, not his;
- a hand-edited draft's final bubbles;
- never an untouched agent draft (each of its bubbles left out) or a suggestion.

### 7.4 Cost (no cap, D25; measured)

| Item | Estimate |
|---|---|
| Suggestion call | ~2.5k tokens in, ~250 out |
| Calls a day | ~40 to 60 (opens plus debounced arrivals) |
| Spend | under $0.15 a day on his current fast model |
| Group styles | ~30 on first run (made on demand as drafts need them, then the nights), then ~10 a day on events |

The spend shows in `read_spending` under the run step `memory.messaging-suggestions` (`begin`, §7.2). PR B measures calls, the `needed` rate and spend live for
7 days, and the morning email reports them. Muting a chat, or setting `notify: off`, stops its arrival calls.

---

## 8. Notifications and settings (D20)

### 8.1 What notifies

**Its Face ID parts were superseded 9 Dec: no Face ID.**

- **Messages never push.** The real apps do.
- **An agent's chat draft** is the existing `decision.new`.
- **A quick suggestion made on arrival** is `chat.suggestions_ready` (§4.7).

**What it shows.** Rule kept from `DecisionNotification`: a draft is never clipped, "what he sends is what he read".

- Title "Draft for Mai is ready".
- Body: **every bubble in full**, one per line, in order (the same lines `DecisionNotification.drafted` writes, which D
  makes read `Draft.bubbleWords`, never `text` beside `bubbles`). Never "first bubble +2". The Watch and the short look show this body,
  so Send there sends only what was read.
- No thumbnail and no chat picture: a `UNNotificationAttachment` is a file on disk (S1), and the content extension
  reads nothing from Life (below).

**One rule for both kinds: the words shown, their network's name, and ids only** (the name since 23 Dec 2026, as the subtitle). A draft-ready notification (an agent's chat-draft card or
a quick suggestion) keeps in userInfo, which iOS stores on disk until the notification goes, only
`DraftReadyNotification.keptKey` (Kit, new, beside `DecisionNotification.swift`): `{suggestion?: "sug_…", digest:
<sha256 of the bubbles shown>}`, plus the pairing stamp (`decisionLife`, `decisionClient`). Never the chat ref (phone
numbers), the card's `draft.to` or `networkIdentity`, `recent`, or `forMessage`. The app and its background answer
re-read the card (`read_inbox {pushId}`) or the suggestion (`read_quick_suggestions {pushId}`) in memory, and answer
only when the re-read bubbles' digest equals the kept `digest` ("That draft changed. Open the chat").

**Service, per category** (`NotificationService.swift` branches on `categoryIdentifier` before any read, as its
calendar branch does today; the server's fixed alert sets it per kind, `apns-request.ts` `ALERTS`; the tap's route
still parses `kind`, as every route does):

- `decision.new`: `read_inbox {pushId}` as today. A card **with a chat draft** gets the draft-ready words and keeps
  only `DraftReadyNotification.keptKey` `{digest}` (its push id already names it): the service no longer writes
  `card.card` under `DecisionNotification.userInfoKey` for it (`NotificationService.swift:148`). Every other card
  keeps its card as today. Since a kept card is absent, `DecisionNotification.card(pushId:kept:…readPush:)` already
  falls back to `read_inbox {pushId}` (`LifeStore+Asks.swift:163-175`), so the tap and the background answer need no
  new read path, only the digest check. Categories stay `life.decision` / `life.decision.send`.
- `chat.suggestions_ready` (category `life.suggestion`, set in `ALERTS` by B): `read_quick_suggestions {pushId}`,
  whose answer carries the chat, the suggestion and the `recent` strip (§4.5). The service writes the title and the
  body (every bubble) and keeps `{suggestion, digest}` under the same key. Categories `life.suggestion` /
  `life.suggestion.send` (Send on the Watch only when his switch is `off`, as for cards). Both are registered in the
  app's category set (`IncidentNotifier.swift`, beside `cardCategory` and `sendCategory`) and in
  `UNNotificationExtensionCategory` for `NotificationContent`, written in `project.yml` (`:326`; the plists are
  generated by xcodegen), so a suggestion has the expanded view too.
- **No drop.** A service extension can't remove a notification without Apple's filtering entitlement, which
  `NotificationService.entitlements` doesn't hold. On `gone`, `none`, a timeout or the Mac asleep the push keeps its
  fixed words "A draft is ready", with no Send (category `life.suggestion`); a tap resolves as §9.1 says.

**The expanded notification reads nothing from Life.** `NotificationContent` holds only the app group
(`project.yml:331-334`): no Keychain group, so no token and no `MacLinkSecret`, and no `MacLinkDialer` role
(`MacLinkRole` is `app, notification`, `Kit/Sources/MacLink/MacLinkURLProtocol.swift:190`). D keeps it that way: it
draws a draft-ready notification from the `content.title` and `content.body` the service wrote (the title, then the
dashed draft, **every bubble in full**, in `DraftBlock`'s look with no chat strip, no picture and no "See full chat"
row: `DraftBlock` draws that row only when handed an open action, and the extension hands none). So what he reads
there is exactly what Send sends, and with `UNNotificationExtensionDefaultContentHidden: true` (`project.yml:327`)
there is no read that can fail into a blank view beside a live Send. Cards with no chat draft still draw from their
kept card, as today. No new entitlement, dialer role or `SECURITY.md` token line.

Its three actions:

- **Send**: Face ID per his switch (`on` asks),
  asked **once, by the content extension** (`NotificationViewController.askOwner` through
  `DecisionNotification.isAnswerAllowed`), or not at all where `sendCategory` offers Send on the Watch (only under
  `off`). The app's background answer never calls `LAContext` (a prompt there would ask twice or fail in the
  background).
  - An agent card: `answer_decision`, as today, on the card `read_inbox {pushId}` gave, after the digest check.
  - A suggestion: `IncidentNotifier.answer` gains a `.suggestion` branch (today it answers only `.decision` and says
    "This answer can't be given from the notification." to anything else), through a new notifier closure,
    `capture.notifier.answerSuggestion: (pushId, kept, PairedLife) async -> (word, line)`, set in
    `Life/Root/LifeApp.swift` beside `answer` (`:139-145`, which takes a `Decision` a suggestion doesn't have). In one
    background task with one `life/answerKey`, it re-reads `read_quick_suggestions {pushId}` in memory, refuses if its
    bubbles' digest is not the kept `digest`, else asks a typed card, `request_decision {typed: {draft: {channel:
    <source of the chat ref>, to: <chat key>, bubbles, translations}, seenUpTo: forMessage, fromSuggestion: {id,
    digest}}}` (§4.6), and answers it at once, with `queueIfOutOfReach: false` as every notification answer
    (`LifeApp.swift:141`); the result replaces the notification in the result screen's words, as for cards.
    `NotificationViewController` forwards the action as it does for cards. A "wrote since" outcome shows the server's
    reason as is and asks nothing more: `wroteSince`'s reason is worded from the blocking message's `fromMe`, "Mai
    wrote since. Open the chat", or "You already replied in WhatsApp" when it is his own message from the real app
    (B's wording; D's suggestion test checks both).
- **Edit…**: opens the page.
- **Later.**
**Removal.** `decisions.removed` clears an agent card's notification, and a suggestion's too: B sends its pushId in
`removed` when the chat's newest message moves or he replies (§4.7), so a stale "Draft for X is ready" leaves.

### 8.2 Levels and precedence

`pushLevelOf` (`host/decision-push.ts:92`) stays pure and keeps returning a `PushLevel` (active, passive,
time-sensitive). **Everything else lives in `pushNew`**, the one function both card paths reach: `pushNewDecisions`
and, while a run holds the memory lock, `pushNewAgentQuestions`, which calls `pushNew` directly
(`host/decision-push.ts:206-218`, `227-235`). `pushNew` reads `chat-marks.json` once per call, drops a card whose chat
is `off` before it pushes (the card stays in his inbox, delivered silent), and passes the chat's effective mark into
`pushLevelOf`, where `quiet` maps to passive. Put anywhere higher, a card into a muted chat would still push during
every memory run. The suggestion push (§7.2, in `chat-sync`) applies the same filter through the same marks read.
Case `draft-ready-off-for-muted-chat` runs once with the lock free and once with it held (fake).

| Level | Effect |
|---|---|
| `on` (default) | as today |
| `quiet` | passive |
| `off` | no Life push for that chat; an agent's card stays in his inbox, delivered silent |

- Precedence: chat over person over source over default.
- A Life mute until X counts as `off` until X.
- Marks combine with `quiet`/`interrupt` instructions through `effectOf`, the mark as the narrowest line. A
  time-sensitive deadline beats `quiet`, never `off`.
- Case `draft-ready-off-for-muted-chat`.

### 8.3 Settings

**Its Face ID parts were superseded 9 Dec: no Face ID.**

**Phone settings** (`PHONE_SETTINGS`, `records/main-session-wire.ts:49`):

- `messaging_rows: ["chat", "person"]`, default `chat` (D4).
- `face_id_before_send: ["on", "off"]`, **unchanged**, stored as today's app-group Bool (`AppGroup.asksFaceIDToSend`,
  `ios/Shared/AppGroup.swift:16,56`). D23 asks for "a user preference", and this switch already is one; a third value
  (`drafts only`) would add a words classification, a stored-value migration and a server value no ruling asked for,
  so there is none.
  - **What `on` covers, from D:** every Send-like tap he makes in the app: a card's outgoing option wherever he answers
    it (his inbox row, the ask page, a chat page's dashed draft, edit-as-is included), every typed card (a Send, a
    reaction, an edit of his message, a forward), an unsend (asked before the confirmation sheet's call), and a
    notification's Send (asked by the content extension, as today). Never "Later", a plain no, a rating, a Life-only
    mark, or a read receipt. Reactions, edits, unsends and forwards are new under his 30 Nov "on": the morning mail
    names it for his veto (§13, "Waits on him").
  - Turning it off still needs Face ID (`acts-and-sends.md`), in `PhoneSettings.set` only: `FaceIDRow` (today it turns
    the setting off with no Face ID, `FaceIDRow.swift:13`) writes through `PhoneSettings.set`, so the row and the main
    session's `setting` act share one turn-down gate. `change_setting`'s phone note (`his-word-tools.ts:205`, `value ===
    "off"`) stays as it is (B's case `face-id-turn-down-confirms`, with `off`).
- **The one in-app gate (PR D): every Send-like tap goes through one place.**
  - **The rule, pure, in Kit:** `SendTap.of(_ request: AnswerRequest, on decision: Decision?, asksFaceID: Bool) ->
    SendTap` (`Kit/Sources/LifeConnector/SendTap.swift`, new) gives `asksFaceID` (his setting is on and the request
    picks an outgoing option) and `mayQueue` (false when the card has a chat
    draft, §10.3; else today's queue-on-tap). Messaging's typed path asks the same question of its own act before
    `request_decision` (`MessagingStore.answerSend`, §10.3).
  - **The app's one entry for a screen's answer:** `LifeStore.answerTapped(_:on:for:)`
    (`Life/Connector/LifeStore+Actions.swift`): `SendTap.of`, then `LifeStore.proveOwner()` once when it asks Face ID
    (cancelled: nothing is called), then, when `mayQueue` is false and Life is out of reach, nothing is called and the
    out-of-reach notice shows; else `answer(_:for:queueIfOutOfReach: mayQueue)`. Every in-app answer site calls it,
    never `answer` directly: `Life/Items/ItemRow.swift:44`, `Life/Items/AskFullScreenView.swift` (`:435`, `:480`,
    `:535`, `:548-555`, `:564`, and the outgoing taps `AskActionsSection.swift` forwards, `isSend`), and
    `commitDraftEdit` (`LifeStore+Actions.swift:148-157`), which takes the caller's `mayQueue` instead of hard-coding
    `true`. `LifeStore.answer` itself stays as it is: it also serves the notification's background answer
    (`LifeApp.swift:141`), which never asks Face ID.
  - **The app's only `LAContext` call** is `LifeStore.proveOwner()` (moved from `PhoneSettings.swift:30`, which then
    calls it); the content extension keeps its own, `askOwner`, reading the same Bool. `MessagingStore` gets it as its
    injected `prove` closure. It runs once per tap, before the first network call: never in `LifeActions` (whose
    answer path also carries Later and options, and repeats up to 3 times), never in a background notification
    answer. `PhoneSettings.set` calls it for the turn-down; `MessagingStore.changeSignal(_:on:)` (Kit) calls the
    injected `prove` before turning a Messaging switch on (§8.3 Settings → Messaging), never to turn one off.
  - **Pinned by a source test**, `scripts/answer-taps.test.ts` (new, the shape of `scripts/thread-covers.test.ts`):
    under `ios/Life/`, `life.answer(` is called only from `LifeStore+Actions.swift` and `LifeApp.swift`; `LAContext`
    appears only in `LifeStore+Actions.swift` and `NotificationContent/NotificationViewController.swift`;
    `AppGroup.Key.asksFaceIDToSend` is written only in `PhoneSettings.swift`. So a new screen's Send that skips the
    gate fails the gate check, not his trust.
  - `FaceIDRow` stays one switch, in Settings where it is today; Settings → Messaging links to it rather than holding
    a second row.
- **On the phone (PR C):** Kit's `PhoneChange.Value` (`Kit/Sources/LifeConnector/Thread/MainSessionWire.swift`) gains
  `chat` and `person`, and its key list gains `messagingRows = "messaging_rows"`; `PhoneSettings.set`
  (`Life/Settings/PhoneSettings.swift`) handles `.messagingRows`, stored in `@AppStorage("messaging.rows")`.
  - **The decode test has its own shape.** `PhoneChange.Value` is not `UnknownTolerant` (it is a closed list the
    session must match), and `LifesEnumsTests`' `client()` needs `UnknownTolerant` and its `/"([a-z_ ]+)"/` misses
    "10 min" and "10%". So a separate Kit test, `phoneSettingsAreTheServers`, reads `PHONE_SETTINGS` from
    `records/main-session-wire.ts` with `/"([^"]+)"/` per key and checks every key decodes as `PhoneChange.Key` and
    every value as `PhoneChange.Value` (round-tripping each), with no exception.
- **Pre-existing gap, filed as a debt issue in C:** `SECURITY.md` says Face ID before Send covers sends answered in the
  app, but the only `LAContext` calls are in `Life/Settings/PhoneSettings.swift` and
  `NotificationContent/NotificationViewController.swift`: an in-app Send of a card never asks it. D closes it for
  every in-app Send, the inbox's and the ask page's included, through `LifeStore.answerTapped` and
  `MessagingStore.answerSend` (above), never in `LifeActions`' answer path, and closes C's issue with the source test
  and `face-id-before-typed-ask` named.

**Settings → Messaging** (a new section in `ios/Life/Settings/`, `LiveSettingsBlock`):

- Show chats by: Chat / Person. **PR C** adds the section with this one row (D4 ships whole in C, §10.2 "Rows"); D
  adds the rows below.
- Per network: Draft notifications (On / Quiet / Off), "Send read receipts" (only where takes allow; Face ID to turn
  on), "Show when you're typing" (Face ID to turn on); both through `MessagingStore.changeSignal`, which records
  `change_setting {messaging}` only after `prove` passed.
- "Face ID before Send": a link row to the one `FaceIDRow`, never a second control.

**The chat info sheet** (tap the page header):

- "Notifications for this chat" (Default / On / Quiet / Off) (D)
- "Notifications for <person>" on 1:1s (D)
- Pin, Mute, Archive, under one "Only in Life" section title (C; UI review 9 Dec: said once, not per item)
- "Show hidden messages", subtitled "Only in Life" (C, §10.4 "Hidden messages")
- "Open in <app>" (C)

**Badge.** The app badge is unchanged (his inbox). The Messaging tab badge is `read_chat_list.unreadChats` (§4.1):
unread chats not muted or archived, Life-only marks applied, counted by the server over every chat, never summed from
the phone's loaded pages.

---

## 9. Deep links

### 9.1 In

Parsed in `ios/Kit/Sources/LifeConnector/Navigation/LinkAction.swift` (moved there from `Incidents/` by C, §10.1), routed in `ios/Life/Root/RootView.swift`:

| Link | Opens |
|---|---|
| `life://open?screen=messaging` | Messaging tab, list (a new `ScreenLink` case) |
| `life://open?ref=chat:<source>\|<chat>` (url-encoded) | Messaging tab, that chat page, at the newest |
| `life://open?ref=msg:<source>\|<id>` | **unchanged**: the evidence page, as every `msg:` link in Life's answers and cards opens today (`LifeRefPage` → `.evidence`) |

**Which entry points open a chat page:** a `chat:` ref (an external link, the chat strip's "See full chat", Life's own
words) and Messaging's own taps (a row, a search hit or a reply quote, which open `around` a message from inside
`MessagingStore`, never through a ref). A `msg:` ref keeps opening evidence everywhere. One parser decides it:
`LifeRefPage` (`Kit/Sources/LifeConnector/Items/ThreadItem.swift`) gains `.chat` for the `chat:` prefix, tested
**first** in `LifeRefPage.init`, ahead of `hasHeldAsk || kind == "decision"`, `isEvidencePath` and `isEvidenceKind`
(`ThreadItem.swift:353-365`): a card's `life:` link arrives with a `kind` (`decision.linkKind(for:)`, RootView), and
today a `chat:…` ref falls through `parseRef` (`apps/server/src/memory/refs.ts`) to `{kind: "conversation"}`, which
`isEvidenceKind` opens as evidence. So both sides change: A adds a `chat` `RefKind` to `refs.ts` (a `chat:` prefix
branch before the `conversation` fallback, so `lifeLinksOf` tags it `chat` and `fetch("chat:…")` resolves as below,
never as a conversation id), and C adds `LifeLink.Kind.chat` (`Models/Decision.swift:144`) and the prefix branch.
`RootView.open` maps `.chat` to `.chatPage`; `LinkAction` stays as it is (it already passes any ref through). **Life's own
words reach that page only if the answer's tap opens it:** a `life:` link in an answer goes through
`LifeRefPage.opensFullScreenFromAnswer` (`ThreadItem.swift:414`, called from `Life/Thread/AnswerView.swift:46`), which
today passes only matter, profile and held-ask refs, so a `chat:` ref would unfold inline through `fetch`, the agents'
redacted view. C makes it return true for `.chat`. Opening a `.chatPage` from Life selects the Messaging tab (§10.1).
Kit test `LifeRefPageTests`: `chat:whatsapp|x` → `.chat`, `msg:whatsapp|x/1` → `.evidence`, `person:ben` → `.profile`
(case `msg-ref-keeps-evidence`); `opensFullScreenFromAnswer("chat:whatsapp|x", hasHeldAsk: false)` is true and
`msg:` stays false; `LifeRefPage("chat:whatsapp|x", kind: "conversation")`, `kind: "message"`, `kind: "chat"` and
`hasHeldAsk: true` are each `.chat` (case `chat-ref-in-answer-opens-page`). A test (`memory/refs.test.ts`, case
`chat-ref-parses-as-chat`): `parseRef("chat:whatsapp|x")` is `{kind: "chat"}`, and `lifeLinksOf` tags a card's
`life:chat:…` link `chat`.

- **One rule: a chat-draft card always opens its chat page**, from `life://open?ref=dec_…` and from its notification
  alike. Every agent card carries a plain no (the asker's "Don't send", or Life's "Drop", `withDropOf`,
  `memory/decisions/agent-question-state.ts:168`), so a rule keyed on "send and Later only" would never hold. The
  route reads the chat from the card's `draft.channel` and `networkIdentity.chat`, on the card as the inbox holds it
  or `read_inbox {pushId}` gives it in memory, never from userInfo (§8.1). On the page, the dashed draft draws **every
  option** of the card (its send, its plain no, any alternative, Later) from `read_chat_page`'s `draft.options`
  (§4.2), plus a "See card" row that opens the card itself (its question, context and evidence). A card with no chat
  draft keeps opening the card. No `&draft=` parameter: `ref=dec_…` already lands with the draft, and a suggestion
  lands through `NotificationRoute.suggestion`, so `LinkAction` stays as it is.
- **Notification routes** (`NotificationRoute.swift`, PR D). One new case, parsed by `kind` **before** the `pushId`
  fallback, so a suggestion payload never parses as `.decision`:

  ```swift
  /// A quick suggestion Life made (`kind` `chat.suggestions_ready`): its `pushId`, and the ids the service kept
  /// (`DraftReadyNotification.keptKey`: the suggestion id and its bubbles' digest) with its pairing stamp.
  case suggestion(String, kept: String?, life: String?, client: String?)
  ```

  Neither draft-ready kind keeps its chat on disk (§8.1), so both resolve by one read before they draw:

  | Tap on | Read it resolves with | Lands | Gone |
  |---|---|---|---|
  | `.suggestion` | `read_quick_suggestions {pushId}` (a pairing stamp from another pairing reads nothing and lands on the Messaging list) | Messaging, the named chat's page, the suggestion's bubbles in the composer | the named chat's page, empty composer, "That draft was already handled" |
  | `.decision` with no kept card (a chat-draft card, or the service timed out) | `read_inbox {pushId}` | the card's chat page, its bubbles drawn at once; the card itself when it has no chat draft | the chat page if the read names one, with "That draft was already handled"; else the inbox's existing "already handled" |
  | `.decision` with a kept card | none first | as today (the card), with one whole read checking it | as today |

  **While it resolves:** a neutral resolving skeleton (`PageLoadingSkeleton`) over the tab the tap selects (Messaging
  for `.suggestion`, the current tab for `.decision`), before the first frame; never the inbox list, never the last
  or default screen, no keyboard autofocus. **How it ends, always:**
  - the read answers: the landing above;
  - Life out of reach (Mac asleep, no internet): the skeleton shows the out-of-reach notice
    (`OutOfReachNotice.of(why:)`, §10.3) and reads again once when reach returns, then lands;
  - the read fails in reach, or 15 s pass with no answer: the skeleton gives way to the Messaging list (`.suggestion`)
    or the inbox (`.decision`) with the line "Couldn't open that draft: <reason>". Never a skeleton that stays.

  The chat ref never rides in the APNs payload (it holds phone numbers), nor in userInfo: it is read in memory only.
  Kit route test cases above (`draft-ready-opens-chat`), the resolver as one Kit type with a fake clock and reach.
- Server side, `fetch("chat:…")` resolves, so Life's own words can link a chat. `fetch` is on the connector and the
  `reads` surface and is not his-only (`host/http/tools/memory-read-tools.ts:110-125`), so it serves the **agents'
  view**: the same redacted messages `read_chats` gives for that chat (name, source, newest page), never a Messaging
  read (S1, S2). His app opens a `chat:` ref with `read_chat_page`, never through `fetch`.
- A chat card's strip in his inbox gains a "See full chat" row (`DraftBlock`'s chat strip, LifeUI) that pushes the same
  page: the in-Life half of D3, **in PR D**. `DraftBlock` draws the row only when handed an open action; the app hands
  one, the notification extension never does (it can't push a page, §8.1).
- Case `draft-ready-opens-chat`, Kit route tests: each cell of the table above; a card with "Send", "Don't send" and
  "Later" opens its chat page (by `ref=dec_…` and by its notification) with all three options drawn and "See card"; a
  `chat.suggestions_ready` payload never parses as `.decision`; the notification text (title "Draft for Mai is
  ready", every bubble whole in the body, no attachment); the gone line "That draft was already handled".

### 9.2 Out (D3)

The chat page's out-link is a new descriptor member, `chatOpenOf?(chat, handles)` (the exact thread in the app on
the phone) with `appOpenUrl` (the app root), set where `chatLinkOf` is set today (the `Network` data in
`server/sources/shared/networks.ts`, passed through by `bridged.ts`; the iMessage and WhatsApp descriptors their own), and read
only by `read_chat_list` and `read_chat_page`'s `open`.

**`chatLinkOf` stays as it is.** It is a different thing: a handle's link that opens anywhere (`https://wa.me`,
`https://t.me`, `sms:`, `mailto:`), read by reach (`memory/reach.ts:135`), `network-identity`'s `openUrl`, the inbox,
`memory/sources.ts`, and named in `read_inbox`'s description. Those reach agents and the Mac, where custom schemes may
not open, so they keep their https forms and their tests. Glossary: `chat open link` ("the exact thread in its app, on
his phone; not `chatLinkOf`, a handle's link that opens anywhere").

| Network | Exact thread | Fallback |
|---|---|---|
| WhatsApp | `whatsapp://send?phone=<digits>` (1:1 phone) | `whatsapp://` |
| iMessage | `sms:<handle>`; group `sms:/open?addresses=a,b` | `messages://` |
| Telegram | `tg://resolve?domain=<user>` | `tg://` |
| Messenger | `fb-messenger://user-thread/<id>` (1:1) | `fb-messenger://` |
| Instagram | `https://ig.me/m/<username>` (1:1), from the ghost's `instagram:<username>` identifier in the Meta bridge's database (read-only, `withBridgeDb`; shape confirmed in A's probe); else, and for groups, `https://www.instagram.com/direct/t/<thread id>/` from the portal id | `instagram://direct-inbox` |
| LINE | none (see below) | `line://` |
| LinkedIn | `https://www.linkedin.com/messaging/thread/<id>/`, `<id>` the conversation's own id (the `2-…` part of the portal's `urn:li:msg_conversation` id) | `linkedin://messaging` |

- **Universal links.** The `https://` exact links are opened with `UIApplication.open(url, options:
  [.universalLinksOnly: true])`: if the app isn't installed or doesn't claim the link, the call fails and the phone
  opens the fallback root instead, never Safari. They need no `LSApplicationQueriesSchemes` entry.
- **Where D3 falls short, on purpose and written down** (in `docs/use/messaging.md` and this table's PR):
  - **LINE:** its links open a chat only with an official account (`line.me/R/oaMessage/…`); a friend's or a group's
    chat has no link, and the bridge knows only LINE's internal `mid`, which no link takes. "Open LINE" lands on the app.
  - **Groups on WhatsApp, Messenger and Telegram, and Telegram users with no username:** no public link opens them
    (WhatsApp's group links are invites). Those chats get the app root.
  - In each case the label says "Open <app>", not "Open in <app>", so he knows where the tap lands, and Life's own
    chat page is the full conversation (D3's other half).
- Each exact link is proven live on the phone in PR D (one 1:1 per network, plus an Instagram group); a link that
  lands anywhere but the thread drops to the root for that network and is recorded in the list above. The drop is
  D's change to that network's `chatOpenOf` (bridged networks in `server/sources/shared/networks.ts`; WhatsApp in
  `server/sources/whatsapp/whatsapp-source.ts`; iMessage in `server/sources/messages-app.ts`, a send-path file under strict
  review) with its row in `networks.test.ts` moved to the root, and the shortfall line in `docs/use/messaging.md`, all
  in PR D.

- The server sends `open: {url, label, fallback}`. The label is "Open in WhatsApp" for an exact thread, or "Open WhatsApp" for
  the app only, so he knows where the tap lands. `fallback` is the table's Fallback root, sent exactly when `url` is
  `https` (Instagram, LinkedIn): `canOpenURL` of an `https` URL is always true, so the phone gates the button on
  `canOpenURL(fallback)` and opens `fallback` when `.universalLinksOnly` fails. A custom-scheme `url` carries none.
- **Tested in PR B** (`sources/shared/networks.test.ts`, case `chat-open-link-exact-or-root`), one row per table line:
  - WhatsApp 1:1 from a phone handle gives `whatsapp://send?phone=<digits>`; an `@lid` handle or a group gives the root;
  - iMessage 1:1 gives `sms:<handle>`, a group `sms:/open?addresses=a,b` from its members' handles;
  - Telegram with a username gives `tg://resolve?domain=<user>`; no username, or a group, gives `tg://`;
  - Messenger 1:1 gives `fb-messenger://user-thread/<id>`; a group the root;
  - Instagram 1:1 with an `instagram:<username>` ghost identifier gives `https://ig.me/m/<username>`; without one, and
    for a group, `https://www.instagram.com/direct/t/<thread id>/`; both with `fallback: "instagram://direct-inbox"`;
  - LINE, 1:1 or group, gives `line://`;
  - LinkedIn gives `https://www.linkedin.com/messaging/thread/<id>/` with `<id>` cut from the `urn:li:msg_conversation`
    portal id, with `fallback: "linkedin://messaging"`;
  - `fallback` is present exactly when `url` is `https`, never for a custom scheme;
  - the label is "Open in <app>" exactly when the URL is a thread, "Open <app>" for every root;
  - `chatLinkOf`'s outputs are unchanged (its readers' existing tests pass untouched);
  - `fetch("chat:<source>|<chat>")` (the `fetch` tool, `host/http/tools/memory-read-tools.ts`; test beside its existing
    ones in `connector-tools.test.ts`) resolves to that chat's name, source and newest page as `read_chats` gives
    them, and an unknown chat ref answers "No such chat" rather than throwing. Case `fetch-chat-is-agents-view`: on a
    paired agent's token, the answer holds no field only Messaging reads carry (`reactions`, `readThrough`,
    `deleted` text, `/chat-files` tokens, unredacted text) and equals `read_chats`' redaction.
- The app's `LSApplicationQueriesSchemes` (in `project.yml`, `:131`; the plists are generated by xcodegen) gains `whatsapp`, `tg`, `instagram`, `fb-messenger`, `line`,
  `linkedin`, `sms` and `messages`. `canOpenURL` decides whether to show the button.

---

## 10. Phone UI

Built from `.claude/skills/life-design/SKILL.md`, light and dark, and passed by the UI review (fresh reviewer plus
design critic, D29). Every new component:

- is listed in `docs/design/not-designed-yet.json` until it passes;
- appears in the Component Gallery;
- respects `scripts/design-system.test.ts` caps, which only go down;
- has no colour literal outside `ChatLook` (`scripts/brand.test.ts`).

Reduce Motion cross-fades every transition.

### 10.1 Shell (C)

- `RootView.swift` wraps today's `NavigationStack` in an iOS 26 `TabView` (Liquid Glass bar) with two tabs:
  - **Life**: the thread unchanged, Pendant button kept.
  - **Messaging**: its own `NavigationStack`, in `Life/Messaging/MessagingTab.swift`, badge as in §8.3.
- The tab bar always shows in full, never minimized (UI review, 9 Dec: minimized, the Life tab vanished). It is hidden on a chat page (`.toolbar(.hidden, for: .tabBar)`),
  as Messages does. On Life, the thread's bottom `safeAreaBar { askField }` stays where it is and the system insets it
  above the tab bar; no `tabViewBottomAccessory` (the list has no field).
- **No tab bar before Life is his:** during Welcome and onboarding, and while unpaired, RootView draws no `TabView`
  (today's single stack, as now) and `selectedTab` is `.life`. A pairing lost later (`life.isPaired` false) shows
  Life's re-pair screens the same way; Messaging is never shown unpaired, so it needs no unpaired state.
- **A tab switch dismisses the keyboard** (`.onChange(of: door.selectedTab) { dismissKeyboard() }`), as a page
  opening does today (`onChange(of: door.shown.count)`), so a focused Life field never keeps it up over the list.

**One door, a path per tab.** `OutsideThreadDoor` (`Life/Root/OutsideThread.swift`) keeps one `shown` list. Its
bookkeeping moves to a pure Kit type, `TabbedPages<Page>` (`Kit/Sources/LifeConnector/Navigation/TabbedPages.swift`),
generic over the page: `OutsideThread` is app-side and holds closures, `PhotosPickerItem` and `UIImage`, so Kit sees
a page only through one protocol, `TabbedPage` (`tab`, `isPushed`, `isFieldPage`, `askID: UUID?`), which
`OutsideThread` adopts in one place (`isFieldPage` false for `.file`, `askID` the `.ask` page's id: today's filters at
`OutsideThread.swift:85-98`). `fieldPages`, `askPages`, `topField` (today's `topOverlay`), `isTopLayer(_:in:)` and the
`gone` bookkeeping of every close path live in `TabbedPages`; the door only forwards them, so the Kit tests below run
the code RootView calls, never a copy. `Navigation/` is a new folder named by what it holds (#2651): the door's
bookkeeping, `AppTab`, the launch rule and the link parser (`LinkAction` and `ScreenLink` move there from
`Incidents/`, which keeps only the pendant's incidents, with `LinkActionTests`, since C adds `ScreenLink.messaging`
anyway). So it is unit-tested:

- Each `Shown` records its `tab` (`AppTab`: `.life`, `.messaging`): the tab it was opened from, except `.chatPage`,
  which is always `.messaging`. A pushed page goes on its tab's path (a `.file` opened from a chat page is
  Messaging's, a profile opened from Life's thread is Life's). Modals (`.settings`, `.confirm`, `.chatInfo`,
  pickers…) cover both tabs while shown.
- Two paths: `lifePath` (today's `overlayPath`, renamed, bound at `RootView.swift`'s `NavigationStack`) and
  `messagingPath` (bound in `MessagingTab`). Each holds only its tab's pages.
- `selectedTab` lives on the door. **Opening a page of the other tab selects that tab**: `open(.chatPage…)` from
  Life (an answer's `chat:` link through `RootView.open`, `replaceAll: false`) selects Messaging, so the page is
  never pushed out of sight. `toThread()` and `openScreen(.thread)` select `.life` as well as closing Life's pages.
- **Life's field reads Life's pages, whatever tab is selected.** `fieldPages`, `askPages` and `topField` (today
  over every overlay) read only the pushed pages whose `tab` is `.life`. So a tab switch, a chat page or a modal
  opened from Messaging never changes them, and their three readers stay as they are:
  - RootView's `.onChange(of: door.fieldPages.map(\.id))` (which sets `life.asks.naming = nil` and calls
    `cancelDraftEdit()`, `ThreadAsks.swift:542`) never fires on a trip to Messaging: his hand-edited draft and a
    naming survive it, as D's §10.5 promises;
  - `ComposerOwner.current(door:life:)` (`AskField.swift`) is computed from Life's pages, so the owner never changes on
    a tab switch and `AskField`'s `onChange(of: owner)` cleanup (`AskField.swift:137`) never runs for it;
  - a push or link into Life (`replace`) still changes them, so `.thread` → `.ask` still clears the thread's words
    exactly as today.
- **The whole-list readers, each scoped:**

  | Reader | Reads after C |
  |---|---|
  | `RootView.swift:91` `.environment(\.isTopLayer, door.shown.isEmpty)` (the thread follows) | `door.isTopLayer(nil, in: .life)`: Life selected, no Life page and no modal shown |
  | `OutsideThread.swift:196` `OverlayPage`'s `.environment(\.isTopLayer, page.id == door.shown.last?.id)`, read by `ScrollsToBottomWithKeyboard` (`DesignSystem/PageShell.swift:218-247`, `isFollowing = isTopLayer && isNear`) | `door.isTopLayer(page.id, in: page.tab)`: its tab is selected, it is the last page on its tab's path, and no modal is shown. So a Life ask page left under a chat page opened in Messaging still rides its end up with the keyboard when he comes back to Life, and the thread never follows the list's `.searchable` keyboard while Messaging is selected |
  | `RootView.swift:456` `isOpeningShown: … door.shown.isEmpty` (the setup interview's Send) | no Life page and no modal shown |
  | `Onboarding/OnboardingFlowView+Pair.swift:118` `isInlineCameraActive` | `door.shown.isEmpty`, unchanged: no tab bar while unpaired, so Messaging holds nothing then |
  | `RootView.swift:136` `onChange(of: door.shown.count)` (keyboard) | unchanged (any page opening dismisses it) |

- `closeOverlays()` pops the selected tab's pages. `closeAll(in: tab)` closes every modal and that tab's pages, then selects it.
  `replace(with:)` (a link or a push) closes every modal and **the target's tab's pages only**, selects that tab,
  then opens the target: a push for a chat never closes Life's open ask, and a link to an ask never closes an open
  chat. **A modal target** (`openScreen(.settings)`, `.pendant`, the capture route's `.pendant`, `RootView.swift:
  212-215, 421-431`) has no tab: it closes every modal and Life's pages (today's close, scoped to Life, where those
  screens are opened from), keeps Messaging's pages and the selected tab, then opens. So the capture route's
  `.pendant` branch stops calling `closeAll()`: it is `replace(with: .pendant)`, and an open chat survives the
  pendant sheet. **`screen=messaging`** closes every modal and Messaging's pages and selects Messaging: it lands on
  the list.
- **`closeAll()` stays, whole, for two callers only:** every modal and both tabs' pages, on the pairing change
  (`onChange(of: life.asks.pairing)`, `RootView.swift:194-200`) and `LifeStore.startOver()`, so no chat page outlives
  the pairing whose `MessagingStore` was just emptied. `toThread()` and `openScreen(.thread)` become `closeAll(in:
  .life)` plus selecting `.life`.
- **Every close path drops its pages' temp files.** Each path (the path setters, `close(from:)`, `closeModal`,
  `closeAll(in:)`, `closeAll()`) already funnels the pages it closes through one `gone` list (`OutsideThread.swift:
  104-109, 145-158`); in `TabbedPages` that list also calls `PageTempFiles.drop(id)` for each, so no opener has to
  pass a `closed:` closure for it (§10.1 "Media").
- Kit test `TabbedPagesTests` (case `messaging-thread-boundary`): a `.messaging` page never appears in `lifePath`, nor
  a Life page in `messagingPath`; `open(.chatPage)` with Life selected selects Messaging; `toThread()` selects Life;
  `replace` into Messaging keeps Life's pages and the reverse; a modal `replace` (`.pendant`, `.settings`) keeps
  Messaging's pages and the selected tab; `screen=messaging` empties `messagingPath` and keeps Life's;
  `closeAll(in: .life)` keeps Messaging's pages; `closeAll()` empties both and every modal; every close path calls
  `drop` once per page it closed. **`isTopLayer`:** with a Life ask open, selecting Messaging and opening a chat page
  makes the ask's `isTopLayer` false while Messaging is selected and true again once Life is selected; the thread's
  (`isTopLayer(nil, in: .life)`) is false while Messaging is selected; any modal makes every page's false.
- Kit test (case `chat-page-never-asks-life`), over `TabbedPages`' own `fieldPages`, `askPages`, `topField` and
  `isTopLayer`, the members RootView and `ComposerOwner.current` read through the door: with a Life ask open and a
  draft edit on it, selecting Messaging, opening a chat page, opening `.chatInfo` over it, and selecting Life again
  leave `fieldPages`' ids, `askPages` and `topField` unchanged at every step (so neither RootView's naming and
  draft-edit cleanup nor `AskField`'s owner cleanup runs), and the ask page's `isTopLayer` is true again once
  `.chatInfo` is closed and Life selected; a `.file` pushed from the chat page is not a field page; a `replace` with a
  Life ask while Messaging is selected changes them.
- `scripts/thread-covers.test.ts` changes on purpose, each named in C's PR body so the reviewer doesn't take it for a
  weakened guard:
  - it adds `Root/RootView.swift`'s `TabView` as the one allowed holder, pins `Messaging/MessagingTab.swift`'s layers
    to none, and pins `Messaging/ChatPage.swift` (the chat page's one file) to exactly its real layers: in C, the
    "3 new" pill's `.overlay(alignment: .bottom)`; the sticky date pills are pinned section headers
    (`LazyVStack(pinnedViews: .sectionHeaders)`), not layers; D adds its composer's `.safeAreaBar(edge: .bottom, …)`
    to that pin. RootView's pinned `LAYERS` list is unchanged;
  - the deep-link pin of `replace`'s exact body (`closeAll(animated: false)` then `open(what, animated: false)`,
    line 168) becomes a pin of `TabbedPages.replace`'s body: close every modal and the target tab's pages (Life's for
    a modal target), select the tab, open, all with no animation. Its reason, no flash of another screen, is
    unchanged.
  The "drawn only in the thread" pin (`Notices()`, line 127) is untouched: Messaging calls `OutOfReachNotice.of`
  (§10.3), which its regex never matches, and never `Notices()`.

**New `OutsideThread` cases, each with its presentation and its live `.open(` caller in C:**

| Case | Presents | Opened by |
|---|---|---|
| `.chatPage(ChatPagePresentation)` | pushed on `messagingPath` (`isOverlay`) | a list row, a search hit, a `chat:` ref (§9.1) |
| `.chatInfo(ChatPageTarget)` | sheet (modal) | a tap on the chat page's header name |
| `.messageVersions(String)` | small sheet, medium detent: `read_message_versions` oldest first | a tap on "Edited" |
| `.archivedChats` | pushed on `messagingPath`: the list over `archived: true` (§10.2) | a tap on the "Archived (N)" row |
| `.file(FilePresentation)` with a new source `.chat(token: String, name: String)` | pushed on the selected tab's path, Quick Look as today's `FilePage` | a tap on a photo, video or file bubble |

- No `.chatSearch`: search is the list's native `.searchable` field, which presents nothing.
- The reactions' "who" is a native `Menu` on the pill (read-only labels: "❤️ Mai, Ben"), which presents nothing.
- The Forward sheet and the Unsend confirmation (`.confirm`) are D's (§10.5), with their callers.

**The composer: no new owner in C.** Messaging draws no field in C, and `ComposerOwner` stays as it is, in
`AskField.swift`, computed from Life's pages (above), so a tab switch never changes it and no `.messaging` case or
cleanup exemption exists. (An exemption would leak: he types in Life, switches to Messaging, a push opens an ask in
Life, and the owner going `.messaging` → `.ask` skips the cleanup, so his thread words land in the ask's field.) D
adds `.chat(ChatPageTarget)` with the composer (§10.5), and moves the enum and its send route into Kit as one pure function,
`ComposerOwner.sendRoute`, which RootView's `send()` calls, so D's `composer-words-per-owner` test covers the real
path.

**Launch rule**, one pure Kit function `launchTab(last:awaySince:now:target:)` (`LifeConnector/Navigation/`):

- A cold launch, or a return after 5 minutes away, opens Life (Welcome unchanged).
- A notification or link opens its target's tab, whatever is selected: an ask push, `life://open?screen=thread`
  and `toThread()` select Life; a `chat:` ref and `screen=messaging` select Messaging.
- Otherwise the last tab.
- Kit test `LaunchTabTests` (fake clock): cold → Life; back after 4 min 59 s → last tab; after 5 min → Life; a push
  for a chat while Life is selected → Messaging, a push for an ask while Messaging is selected → Life;
  `screen=thread` while Messaging is selected → Life.

**Kit** (`Kit/Sources/LifeConnector/Messaging/`):

- Wire models (`ChatRow`, `ChatMessage`, `ChatTakes`, `ChatRef` (a `chat:` ref only), and `ChatPageTarget` = `.chat(ChatRef)` or `.person(String)`, the key of a chat page) decoded against
  the server's fixtures. Every new wire enum (`kind`, networkReach `state`, `delivery`, `draft.by`, `changes`) is
  `UnknownTolerant` with an `unknown` case and joins `LifesEnumsTests.lifesEnumsAreTheServers`. A file's kind decodes
  into the existing `FileKind` (`Models/ChatStrip.swift`), widened if a server value is missing; `ChatMessage.kind`
  is its own enum (it holds `call`, `system`, `link`, `text`).
- `LifeAPI` wrappers, including `readChatFile(token:form:) -> Data` (like `readCardFile`, through `MCPClient.files()`
  with its new `timeout` parameter at 60 s, kept out of `LifeConnection`) and `pollChatChanges(wait:)` (the MCP
  read's per-call `timeout`, `wait + 15 s`, noted in `LifeConnection` like any read) (§4.7 "Phone loop").
- **The reach seam.** `LifeConnection` stays one, private to `LifeStore` (`Life/Connector/LifeStore.swift:84`), written
  only by `recordConnection` (`:353`); `isOutOfReach` stays app-side (`:144-148`, with the app's `NetworkPath`).
  `LifeStore` builds `MessagingStore` with two closures: `noteRead(event, asked)`, which is
  `recordConnection(event, asked:)` itself, and `isOutOfReach: () -> Bool`. The list, page, search and held-poll reads
  call `noteRead` like `LifeStore`'s own reads; `readChatFile` never does. Every write asks `isOutOfReach()` before any
  call. No second `LifeConnection` exists, so the Messaging tab goes out of reach while only Messaging's reads run.
  Kit tests drive the two closures: a `read_chat_list` failing `.unreachable` reaches `noteRead`, and with a real
  `LifeConnection` behind the fake closures `isOutOfReach` turns true (case `held-poll-reach`, §4.7).
- `MessagingStore` is the one thing `LifeStore` builds and empties, holding the reach seam and three stores, split
  along their latest-token reads so none grows into a second `LifeStore`, each with its own tests: `ChatListStore`
  (the list's pages, filter, row shape, merged marks and the tab badge's reads), `ChatPageStore` (the open page's
  pages, the `watch` lease, others' typing and its expiry, read on open) and `ChatSearchStore` (the query and its
  pages). All follow `ios/AGENTS.md`'s phone rules:
  - every read is a `ReadState` checked against `PairingGeneration`: a read begun under an earlier pairing applies
    nothing;
  - **newest asked wins, by a token, not by `ReadFlights`.** `ReadFlights.runChecked`
    (`Kit/Sources/LifeConnector/ReadState.swift:186`) lets a read asked while one of its kind is queued join that
    queued pass, which runs the first queuer's closure: "a" runs, "ab" queues, "abc" joins "ab", and "abc" is never
    read. So search, chat-page and list reads each take a latest token when asked (the query; the open page's id and
    cursor; the list's shape and filter) and run side by side; an answer applies only if its token is still the
    latest. `ReadFlights` keeps only the held poll (one of a kind, same request). The 150 ms debounce stays, for cost
    only. `ios/AGENTS.md`'s phone rule ("every read runs one at a time per kind, `ReadFlights`") gains this exception
    in C (§11.5);
  - a pairing change (and `LifeStore.startOver()`) empties the store;
  - never `ReadCache`, which writes to disk;
  - every mark he taps (`change_chat_marks`: pin, mute, archive, read, unread, hide, unhide, including the Read swipe
    and "Mark read"; B's `act_in_chat`) runs in `LifeActions` with its `ActionState`, refused out of reach (§10.3), so
    a tap that fails always tells him;
  - **read on open, and only it, is a quiet write**, not a `LifeActions` action: nothing was tapped, the server treats
    the advance as a read (§3.6), and an `ActionState` and a `life.action` event every 2 s per open chat would be
    noise. `ChatPageStore.advanceRead` calls `LifeAPI` directly: refused (not queued) out of reach, failure silent, no
    `ActionState`; the next list read shows what landed. A tap never goes through it.
- **Memory, no cap within a session.** An open chat page keeps every page it read while it is open (60 fps over 2,000
  loaded messages is C's measurement; about 2 MB). When the page closes, its pages are dropped but the newest one.
  `// ponytail: no window; evict far pages and re-read with keyset cursors if a whole-history scroll measures badly.`
- **Media stays off the phone's disk** (S1): photos, thumbnails and image stickers are decoded from `Data` in memory
  (`UIImage(data:)`; `CGAnimateImageDataWithBlock` for animated `image` stickers; lottie-ios's
  `LottieAnimation.from(data:)` for `lottie` ones, §10.4); group chat pictures from `read_person_pictures` are held in
  `MessagingStore` (never `PictureCache`, which writes to the app group's caches; people's faces keep using
  `PictureCache` as today). The things that need a URL, a GIF's or `video` sticker's mp4 (`AVPlayerLooper`) and Quick
  Look of a file, use **one temp-file helper shared with cards**: today's card copy (`LifeStore.fileOnPhone`,
  `LifeStore+Asks.swift:61`, `URL.temporaryDirectory/card-files/<id>`, removed in `FilePage.onDisappear`) is
  generalized into Kit `PageTempFiles` (`LifeConnector/Navigation/PageTempFiles.swift`, in `Navigation/` because a
  file's lifetime is its page's: the door's close paths are its only deleter):
  - `URL.temporaryDirectory/page-files/<page id>/`, complete file protection;
  - **one file per page and token**: asking again for a file already there returns it without a read, so
    `FilePage`'s `.task(id: presentation.id)` (`Life/Items/FilePage.swift:43`), which restarts on every tab switch
    back, never downloads the file twice;
  - the page id reaches a bubble deep in a chat page through an environment value (`\.pageID`) its page sets, so no
    bubble needs its `Shown`;
  - the folder is deleted by the door itself, `PageTempFiles.drop(id)` in every close path's `gone` list (above),
    never by an opener's `closed:` closure (today's card-file opener passes none) and never `onDisappear`, which fires
    on a tab switch while Quick Look still shows the file; `FilePage.onDisappear`'s removal goes;
  - the whole `page-files/` folder (and the old `card-files/`, never swept today) is deleted at every launch.
  Kit test `PageTempFilesTests` (case `chat-files-temp-deleted`): a card's and a chat's file are gone once their page
  closes by each close path, survive a tab switch, are read once when asked twice for the same page, and the folders
  are emptied at launch.
- Grouping of a page's messages (same-sender runs, sender names on a run's first message, day breaks) is one pure Kit
  function, `ChatRuns`, extracted from `Decision.Draft.chatLines` (`Models/ChatStrip.swift:70`), which then calls it.
  The two callers' inputs differ (`Recent` with `Party` and one `file`; `ChatMessage` with `files[]`), so `ChatRuns`
  takes only what grouping needs, a small protocol `RunItem {senderRef, isOwner, at, timeZone: String?}`, and returns
  index runs; each caller builds its own lines from them. Its parameters:
  - `gap`: none for the strip, 2 minutes for the page;
  - `showsNames`: the strip keeps its rule (two or more others wrote, since its wire has no members); the page passes
    `isGroup`;
  - day breaks, per `zoneAt`: each adjacent pair's days are compared in each item's own `timeZone`, as `chatLines`
    does today (`Models/ChatStrip.swift:70-95`); a `ChatMessage` has none (nil), so the page bounds days in the
    phone's current zone.
  The strip's existing tests pass unchanged.
- The Duo keeps the single column.

### 10.2 Chat list (C)

**Layout:**

- Large title "Messaging".
- `.searchable` "Search chats and messages", collapsing on scroll.
- Platform filter: a glass row of `NetworkMark` chips (All, then each network with its unread count), from
  `read_chat_list.networkReach`, never a Swift list. Long press offers "Only this one".
- The out-of-reach mark at the top of the content column (§10.3).
- Pinned rows first, then the rest.
- A final muted row "Archived (N)", N from `archivedCount` (§4.1). A tap pushes `.archivedChats` on `messagingPath`
  (§10.1's table): the same list view over `read_chat_list {archived: true}`, titled "Archived", with no filter row and
  no "Archived" row of its own; back is the system's back to the list.
- **Paging:** page one is `limit: 50`; the next page (`before: earlier`) is asked when the row 15 from the end of the
  loaded rows appears, with a small spinner row, until `earlier` is null (about 80 pages at 4,000 chats, read only as
  he scrolls).

**Row** (`ChatListRow`, new):

| Part | Content |
|---|---|
| Leading | 52 pt `Face` or `StackedFaces` (up to 3 at 20 pt, then "+N"); a 16 pt network mark badge (a merged row shows up to 2) |
| Line 1 | name (semibold when unread) and time ("08:12", "Tue", "3 Dec") |
| Line 2 | 2 lines muted: "Ben: see you at 6", "You: …", "📷 Photo", "🎤 Voice note 0:42", "Sticker", "Missed call" |
| Typing | replaces line 2 with `TypingDots` "Mai is typing" |
| Draft | "Draft: 8 works…" in `ai`, dashed tag |
| Trailing | unread capsule (`ai`), pin and mute glyphs |

**Gestures** (every one a Life-only mark through `change_chat_marks`, on by the rule in §10.3):

- Tap zooms into the chat page (`zoom-from-row`).
- Leading swipe: Read / Unread. Read writes what read on open writes (§10.4) from the row alone, as a tapped mark in
  `LifeActions` with its `ActionState` (§10.1), never through the quiet `advanceRead`: `change_chat_marks {chats:
  [{chat, readInLifeThrough: <row's last.id>}], markedUnread: false}`, then the receipt by the page's rule, `act_in_chat
  {read, message: <row's lastIncoming.id>}` only when the row's `signals.readReceipts` and `takes.readReceipts` are
  both true and `lastIncoming` is not null (§4.1 "Receipts from the list"). "Mark read" in the menu is the same call.
  Unread sets `markedUnread` only.
- Trailing swipe: Pin, Mute, Archive. "Only in Life" shows as a one-time tip, then as the menu's "Only in Life" section title.
- Long press: native context menu with a live preview (Mark read, Mark unread, Pin, Mute (1 h, 8 h, 1 week, Always),
  Archive, Open in <app>). "Notifications…" joins it in D with the notification settings (§8.3).
- Mute's choices are `mutedUntil` instants in his zone (`now + 1 h`, `+ 8 h`, `+ 7 days`), or `"always"`.
- **Pin sends `pinned: 1`**: a new pin goes on top, as in Messages and WhatsApp, and the server moves the others down
  (`changeChatMarks`, A's `chat-marks-one-writer`: "pinning a third chat at 1 moves the others down"). Unpin sends
  `null`. C has no reordering; his order is the order he pinned in.
- **On a merged row** each mark is one `change_chat_marks {chats: [<every member>]}` per tap, newest member first, so
  a pin puts the newest member at 1, the row folds at 1, and the other pins move down once by the member count (their
  order is unchanged). One write under one lock (§4.6): it lands on every member or on none, so a failed Archive never
  leaves a half-archived row that looks untouched; the row then shows their fold (§3.5).
- **Reading a merged row, one rule for the tap, the Read swipe and "Mark read":** one `change_chat_marks {chats:
  [{chat, readInLifeThrough: <its own merged[].last.id>} for each member], markedUnread: false}` (§4.1), then one
  `act_in_chat {read, message: <that member's lastIncoming.id>}` per member whose own `signals.readReceipts` and
  `takes.readReceipts` are both true. `markedUnread` is a row-level Life mark, so reading the
  row clears it on every member, and every member's own newest is at or before the merged newest he reads, so each
  advances to its own. Without this, last year's iMessage under today's WhatsApp, never on screen, would keep the dot
  and the tab badge after he read the chat.
- Pull to refresh.

**States:**

| State | Shows |
|---|---|
| First load | 8 skeleton rows (`PageLoadingSkeleton`) |
| No messaging source (`networkReach: []`, `read_chat_list` always offered, §4) | "Connect your chats on your Mac". Body: "WhatsApp, iMessage, Instagram and more show up here once Life reads them on your Mac." No button |
| Empty filter | "No chats on Instagram yet" |
| No search results | "Nothing found for '<q>'" |
| Out of reach (`life.isOutOfReach`) | the out-of-reach mark (§10.3); this session's in-memory list, else its words alone; every swipe and menu act off |
| Network down or signed out | the same mark's network line, "Telegram is signed out"; that network's rows stay fully usable (marks are Life-only) |

**Rows (D4, PR C).** The phone setting `messaging_rows` (key added by B step 13; the Kit case and the Settings →
Messaging "Show chats by" row in C, §8.3):

- `chat` (default): one row per chat, `read_chat_list {merged: false}`.
- `person`: `read_chat_list {merged: true}`. A merged row (`ChatPageTarget.person`) shows up to 2 network marks and the sum
  of its chats' unread (`merged[].unread`); its tap opens `read_chat_page {person}`, and reading it follows the
  merged rule above. On a merged page every act on a
  message (delete for me, unhide, read on open; D's reactions, edit, unsend, reply) names **that message's own
  `chat`**. The "via WhatsApp ▾" switcher over `sendVia` steers only new sends, so it ships in D with the composer.
- Changing the setting drops the list's pages and its `ifNot` version (the two shapes never share one) and re-reads
  page one in the new shape; an open chat page stays as it is.

**Search results.** Two sections:

- "Chats": rows. In `person` mode a name match on a merged person opens the merged page; otherwise its chat.
- "Messages": face, name, chat, date, and the snippet with its `\u0002…\u0003` spans in `fg` semibold, the rest
  muted. A hit always opens its own chat's page (not the merged page), `around` the hit with a flash.

Debounced 150 ms.

### 10.3 Out of reach (D18, pick P6)

One detector, one mark. No `ConnectionToast` and no phone-side `asleep` of Messaging's own:

- **Mac asleep or no internet** is `LifeStore.whyOutOfReach` / `isOutOfReach` (`Life/Connector/LifeStore.swift`,
  through Kit's `LifeConnection`), the same state the thread and every action already read. `MessagingStore` (Kit)
  reaches it only through the two closures `LifeStore` hands it (§10.1 "The reach seam"): its list, page, search and
  held-poll reads are noted there, `readChatFile` never is (§4.7), and every write asks `isOutOfReach` first.
- **A network down or signed out** is `MessagingStore.networkReach[source]`, from `read_chat_list.networkReach` and `networkReach` events
  (§4.1, §4.7); the server decides it, the phone only holds it.
- **The mark:** the thread's `NoticeBlock` (`Life/DesignSystem/ThreadComponents.swift`) with the title and mark
  `Notices` (`Life/Items/Notices.swift`) already chooses ("You're offline", "Your Mac isn't answering"). The title and
  mark choice moves into one function both call, `OutOfReachNotice.of(why:)`; the message line does not:
  `Notices.line` says "What you do waits" or "N waiting to go", true in the thread where answers queue, false in
  Messaging where nothing is queued (P6). Messaging's line is its own, chosen per reason by the same
  `OutOfReachNotice.of(why:)` (it returns the title, the mark and Messaging's line), so the two screens never disagree:
  "Nothing is sent until your Mac answers" when the Mac isn't answering, "Nothing is sent until you're online"
  when the phone is offline; plus its network lines ("Telegram is signed out"; on a chat page only that
  chat's network). "Back online" stays the thread's only.
- **Where it shows: on every Messaging screen**, at the top of its content column, never an overlay: the list, the
  chat page, `.chatInfo`, `.messageVersions` and a `.file` page opened from Messaging. **This reads D18's "global
  toast" as one inline mark on every screen, not a toast** (P6): the thread's own notice is inline too, and a toast
  over a chat would cover its newest messages. C's PR body and the morning email name it for his veto, as D31's are.
- (`ios/AGENTS.md` names this mark `SyncMark`, cites `offWhileOutOfReach` and `SyncMark.readEvery`, and none of them
  is in the tree; C fixes all three pointers: `NoticeBlock`/`Notices`, the out-of-reach refusal in `LifeStore`, and
  the reads that actually run, §4.7.)

**What each state turns off:**

| State | Off | Still on |
|---|---|---|
| Out of reach | every write: marks, swipes, menu acts, read on open (it waits, and runs when reach returns if the newest is still on screen); D's Send, reactions, edit, unsend, forward | reading what this session holds; the composer types and keeps his text (D) |
| A network `down` or `signed_out` | that network's acts that touch the network: D's Send, reactions, edit, unsend, forward; receipts and typing (never called) | every Life-only mark: Pin, Mute, Archive, Mark read (Life-only), Mark unread, Delete for me, Unhide |

- An off control renders at 40%, is disabled, and carries an accessibility hint with the mark's words.
- **Nothing is queued**: a queued send would break "once, on his answer". Today `LifeStore.answer`
  (`Life/Connector/LifeStore+Actions.swift:83`) queues by default (`queueIfOutOfReach ?? (life == nil)`), and
  `AnswerRoute.of` (`Kit/Sources/LifeConnector/AnswerRoute.swift:29`) then keeps the answer across launches under
  `queued_answers` and sends it when reach returns. So every Messaging answer (a typed card's `answer_decision` after
  its `request_decision`, edit-as-is on the returned ref, Try again, a held Send, a reaction, a forward, an agent
  draft answered on the chat page) goes through one entry, `MessagingStore.answerSend`. `queueIfOutOfReach: false`
  alone is not enough: with `mayQueue` false and Life out of reach, `AnswerRoute.of` returns `.sendNow`
  (`AnswerRoute.swift:29-32`) and `LifeActions` then tries the call 3 times. So `answerSend` itself asks
  `isOutOfReach()` and the chat's network reach (`MessagingStore.networkReach[source]`) **before each call** (the
  `request_decision` and the `answer_decision` after it), and when either is not `ok` calls nothing, puts his words
  back in the composer, and shows the mark; the open typed card lapses on its own (§5.1). Its calls go through two
  closures `LifeStore` injects, as the reach seam's are (§10.1): `answer: (AnswerRequest) async ->
  ActionState<ActionProof>`, which is `LifeStore.answer(_:for:queueIfOutOfReach: false)`, and `commitDraftEdit:
  (ThreadAsks.DraftEditSubmission) async -> String?` (the returned ref), which is `LifeStore.commitDraftEdit(_:for:
  mayQueue: false)`; plus `prove: () async -> Bool` (§8.3). The Kit test drives those fakes.
- **The same no-queue rule for a chat-draft card answered anywhere.** His inbox row, the ask page and the Life
  thread's hand edit answer the same agent card through `LifeStore.answerTapped`, whose `SendTap.mayQueue` is false
  for a card with a chat draft (§8.3): today they pass `queueIfOutOfReach: true` (`ItemRow.swift:44`,
  `AskFullScreenView.swift:480,535`, `commitDraftEdit`'s `:155`), so the card that refuses on its chat page would
  queue from the inbox and send later, unseen. Every other card keeps today's queue-on-tap.

### 10.4 Chat page (C)

**Header.** `ChatPageHead` (new, `Life/DesignSystem/`), built from `Face`, `StackedFaces` and `NetworkMark`. Card's
`ChatHead` (`LifeUI/DraftBlock.swift:320`) stays private and unchanged: it is driven by a `Decision`'s draft (a guessed
recipient with "~", a mail subject) and laid out left-aligned, while this one is centred in the nav bar with a typing
subline, a members count and a merged chat's marks, so one view would need modes. It shows:

- back;
- a centred `Face` or `StackedFaces` (28 pt), the name and a subline ("WhatsApp · 7 people", or "typing…" in `ai`);
- trailing, a glass button with the network mark and the `open.label`.

A tap on the name opens the info sheet (`.chatInfo`). A merged chat's subline shows its networks' marks; D adds the
"via WhatsApp ▾" switcher over `sendVia` with the composer.

**Read on open (D7, PR C).** Reading a chat in Messaging is what marks it read; no tap is needed.

- When the page shows its newest message (opened at the newest, or scrolled back down to it) while the app is active
  **and Messaging is the selected tab** (the `TabView` keeps the chat page mounted while he is on Life, so a burst
  landing then, or a `reread`, marks nothing he hasn't seen; it advances when he comes back to Messaging with the
  newest on screen), the phone calls `change_chat_marks {chats: [{chat, readInLifeThrough: <newest message id>}],
  markedUnread: false}`, which advances
  `readInLifeThrough` and clears the dot. The list fold's unread for that chat drops to 0 in `MessagingStore` at once, before any
  re-read.
- A message arriving while he is at the bottom advances it again, at most once per 2 s (one call for a burst).
  Scrolled up, or opened `around` an older message, nothing advances until the newest is on screen.
- Then, only when `chat.signals.readReceipts` (his per-network switch, §5.6) and `takes.readReceipts` are both true,
  one `act_in_chat {act: "read", message: <newest incoming id>}` per advance. With either false it is never called, so
  nothing leaves (S5). Its failure is silent and never rolls back the Life-only mark.
- A merged page, once its newest message is on screen, advances **every member** to its own newest
  (`chat.merged[].last`, §4.2) with `markedUnread: false`, in one `change_chat_marks {chats}` naming every member (one
  whole write of `chat-marks.json` per advance, not one per member): the same rule as the merged row's Read (§10.2).
  So a member with unread messages none of which is in the loaded window is still read. Its receipts: one `act_in_chat
  {read, message: <that member's merged[].lastIncoming.id>}` per member whose own `signals.readReceipts` and
  `takes.readReceipts` (on its `merged[]` entry) are both true; none for the others.
- It is a quiet write (`ChatPageStore.advanceRead`, §10.1): no `ActionState`, failure silent.
- Out of reach, nothing is called; the advance runs once reach returns if the newest is still on screen (§10.3).
- The list's Read swipe and "Mark read" menu item write the same marks and receipts from the row (§10.2), but as taps
  in `LifeActions`, never through `advanceRead`.

**Hidden messages (D8, PR C).** "Delete for me" calls `change_chat_marks {chats: [<the message's own chat>], hide: [id]}` and the bubble leaves at once.
The chat info sheet's "Show hidden messages" toggle (per chat, this session only, off on every open) draws hidden
messages in place, dimmed, under a small "Hidden in Life". Long press on one offers "Unhide", which calls
`change_chat_marks {unhide: [id]}`; it then draws as any message.

**Body.** Bottom-anchored (`defaultScrollAnchor(.bottom)`):

- Older pages load at 15 messages from the top, with a small spinner, and position is kept.
- At the start: "Start of your WhatsApp history with Ben · since 28 Apr 2011".
- Sticky glass date pills.
- An "Unread" divider above the first incoming message after `readThrough.mine` (per member's `mine` on a merged page,
  §4.2), captured when the page opens, **before** read on open's own call advances it (else it would never show). It
  stays where it is for that open; the next open reads it afresh.
- New messages slide in with `Motion.appear` when he is at the bottom. When he has scrolled up, nothing jumps: a
  "3 new" pill appears (23 Nov pick).

**Bubbles** (`MessageBubble`, lifted from `DraftBlock`'s bubble and side shapes into LifeUI, so cards and pages share
one shape):

- `ChatLook` per network: his messages right in the sent colour, theirs left in Life's grey.
- Runs of the same sender within 2 minutes share tails. Groups show the sender's name on the first of a run (Kit's
  `ChatRuns`, shared with the chat strip, §10.1).
- Links in indigo.
- "Edited" muted at 12 pt after the time. A tap opens `.messageVersions` (§10.1), listing the versions oldest first
  from `read_message_versions` (§4.2).
- On every bubble, as each network's app draws it: the time and, on his, the receipt glyph (single or double tick,
  read in `ai`) (UI review, 9 Dec).

| Kind | View |
|---|---|
| Photo, video | `FileBubble`: thumb 260 pt max, aspect kept, `form=thumb` then `full`, decoded from `Data` in memory; a tap opens `.file` with source `.chat` (Quick Look from its temp file, §10.1; `files-open-full-page`). `present:false`: "Not on your Mac" with the app link |
| Sticker | `StickerView`: no bubble, 140 pt, by `sticker.format` (§4.2): `image` decoded from `form=full`'s bytes in memory (ImageIO `CGAnimateImageDataWithBlock` when animated); `video` (Telegram's WebM stickers) played by `LoopingVideo` over `form=playable`'s mp4 in its `PageTempFiles` file; `lottie` (WhatsApp's `.was`, Telegram's `.tgs`) rendered from `form=lottie`'s JSON in memory by lottie-ios (`LottieAnimation.from(data:)`, `LottieView`, looping). The alt emoji when a form fails to load or parse, or `format` is `unknown`. lottie-ios (Airbnb, Apache 2.0, SwiftPM, pinned to an exact version in `project.yml`'s `packages`) is the app's first third-party package: it renders on the phone and reaches no network; C's PR body and the morning email name it for his veto |
| GIF | `LoopingVideo` (`AVPlayerLooper`, muted autoplay) over its temp file (§10.1) |
| Link | `LinkCard` extended (not duplicated): image, title, description, host; only what the network sent |
| Voice | in C, the file bubble's voice line ("Voice message, 0:08") and `voice.transcript` as muted text; D replaces it with `VoiceNoteBubble` (§10.6) |
| Call | `CallLine`: centred muted "Missed video call · 21:04", "Call · 12 min" |
| Deleted by others | `DeletedLine`: the text at 13 pt muted under a small "deleted" (D12) |
| System | centred muted line |
| Reply | quote bar in `ChatLook`, sender, one-line preview; a tap jumps `around` |

- **Reactions** (`ReactionPills`): capsules overlapping the bubble's bottom corner (mirrored for his side), emoji and
  count, his own filled `ai`. A tap opens a native `Menu` listing who (read-only labels). Adding and removing are D's.
- **Typing:** a `TypingDots` bubble at the bottom, with the typer's face in groups. Drawn from the latest `chat.changed`
  payload; an event with `typing: []` clears it, and with no event it clears itself 15 s after the last one that named
  the typer (the server's own expiry, §4.7), so the dots never stick.
- **An open draft** (agent or suggestion) and incoming translation are D's (§10.5, §6.2): C draws neither.

**Long press a bubble (C).** `MessageFocus` lifts the bubble with its reaction bar and menu. Its items, each shown only where it applies:

- Copy / Copy image
- Delete for me ("Only in Life"), or Unhide on a hidden message shown (§10.4 "Hidden messages")
- Open in <app>

D adds the reaction bar, Reply, Forward…, Edit, Unsend and Translate / Show original with their targets (§10.5), and
swipe to reply with the reply bar. C ships no gesture or item whose target is D's.

### 10.5 Composer and sends (D)

**Superseded 9 Dec: no Face ID.**

**The field on a chat page.** The chat page's destination in `MessagingTab` takes `.safeAreaBar(edge: .bottom) {
field(.chat(ref)) }`, the `AskField` view built by RootView and passed in, bound to that chat's slot in
`ComposerStore` (below). Its Send asks a typed card and nothing else; Life's words never show there, nor a chat's in
Life.

- **Each placement passes its own owner; no owner is computed across tabs.** Today `AskField.owner` is computed
  inside every instance (`ComposerOwner.current(door:life:)`, `Life/Field/AskField.swift:27,99`), and its
  `onChange(of: owner)` clears `text` and `attachments` (`:137-143`). The Life tab's field and a chat page's field are
  two live `AskField`s in the `TabView`, so a global owner would flip `.ask` → `.chat` in both on a tab switch and wipe
  his ask's words (what C rules out, §10.1, case `chat-page-never-asks-life`). So `AskField` takes its owner from its
  placement: Life's field passes C's Life-pages-only `ComposerOwner.current(door:life:)` and keeps today's text,
  attachments and `onChange` cleanup exactly; a chat page's field is built with the fixed owner `.chat(ref)`, which
  never changes for that instance (another chat is another page, another field). No swap, no cross-tab cleanup.
- **`ComposerOwner` moves to Kit, `current` stays.** The pure enum (with the new `case chat(ChatPageTarget)`), `resolvedInto`
  and the send route, `ComposerOwner.sendRoute` (which RootView's `send()` calls: `.chat` asks a typed card through
  `MessagingStore.answerSend`, never `ask` or `tell`), move from `AskField.swift:19` to
  `Kit/Sources/LifeConnector/Thread/ComposerOwner.swift`. `current(door:life:)` reads `OutsideThreadDoor` and
  `LifeStore`, so it stays in the app as an extension in `AskField.swift`.
- **What a chat keeps: one store, keyed by chat.** `ComposerStore` (Kit, `Kit/Sources/LifeConnector/Messaging/
  ComposerStore.swift`, new) holds, per `ChatPageTarget`, the text, bubble rows, attachments and their uploads, the reply or
  edit target, `seenUpTo` and the translation, in memory for the session; a slot is dropped once empty, and all on a
  pairing change. It is the only copy: the chat field, `MessagingStore` and RootView's bindings read it. It is generic
  over its attachment, `ComposerStore<Attachment: Equatable>`, so Kit never sees UIKit: the app uses
  `ComposerStore<AskAttachment>` (`AskAttachment` holds a `UIImage`, `Life/Field/AskAttachment.swift:10`), the Kit test
  a plain value. Life's field keeps its own state as today (no `.thread` slot is added), and Life's UUID-keyed overlay
  owners keep today's clear on a change, so no stale text reappears on an overlay and no slot grows per UUID. So a
  chat's half-typed message, "Your draft" (D16) and his text after an out-of-reach stop (D18) survive tabs, chats,
  sheets and the page being popped. An upload that ends after he left the page lands in the slot of the chat it
  started in (`AskField.add(_:pairing:owner:)`, `AskField.swift:240`, writes to `ComposerStore[ref]` for a `.chat`
  owner instead of dropping it).
- **One draft edit per card, wherever it is open.** `ThreadAsks` holds one `draftEdit`, one `draftEditWords`, one
  session and one matter hold, and `beginDraftEdit` starts with `cancelDraftEdit()`, which hands the held matter back
  (`ThreadAsks.swift:124`, `:491`). An agent's chat-draft card shows both in his Life inbox and as the dashed draft on
  its chat page, so keying edits by field would let both fields edit the same card. D keys `ThreadAsks.draftEdits` by
  **card ref**, each edit naming where it is open (`chat: ChatPageTarget?`, nil for Life's field), with its own session and
  words per bubble; at most one edit per field (beginning one ends that field's previous edit, as today). Opening a
  card already open in the other field **moves** the edit there (words, session and hold kept; the other field's bar
  closes), so one card never has two edits and its second commit can never land on a ref the first withdrew. Matter
  holds are **counted**: `holdMatter(m, true)` on the first open edit naming matter `m`, and `holdMatter(m, false)`
  only when the last open edit naming `m` ends (`LifeStore.holdMatter(_:isHis:)`, `LifeStore+Actions.swift:44`, stays
  one boolean on the wire; `pendingMatterTakes` stays keyed by matter, `ThreadAsks.swift:149,505`). A card ref never
  changes key while its edit is open, unlike `.ask(UUID, ref:)` which resolves (`resolvedInto`), so an edit opened on
  a loading ask overlay survives the ask resolving.
- Kit test (case `composer-words-per-owner`): words, bubbles, attachments, a reply bar and a draft edit set for two
  chats stay apart across chat switches, a page popped and pushed again, and a sheet opened and closed over a chat
  page; an upload finishing after the page was left lands in its start chat's slot; Life's overlay owner (`.ask`)
  still clears on a change, and an `.ask` resolving keeps its words; the same card opened in Life then on its chat page
  has one edit, moved with its words, and `holdMatter(_, false)` is recorded once, when that edit ends; two cards of
  one matter edited at once release the hold only when the second ends; a `.chat` send's `sendRoute` records
  `request_decision` with its `typed` part (§4.6), never `ask` or `tell`. Life's own field is app state, so its half
  is one E2E flow in D (`ios/LifeE2E/Flows.swift` and its scenario, the same case id): words typed in a Life ask
  survive a switch to a chat page, typing there, and a switch back, and the chat page's words survive too.

**Moved here from C's page, each with its target:**

- The "via WhatsApp ▾" switcher on a merged page (`sendVia`, newest first, default the first): it steers only new
  sends.
- The reaction bar over a long-pressed bubble: `takes.reaction`'s keys, else the 6 most used plus "+" (P3); his
  current reaction ringed, a tap on it unreacts (`act_in_chat unreact`). A pick asks a reaction card (§5.5) on the
  message's own `chat`; it pops in with `Motion.react` at 50%, solid on `confirmed`; on refusal it springs out with
  "Reaction not sent: <why>".
- Swipe to reply: drag right, arrow, `.impact(.light)` at 60 pt, spring back; sets the reply bar. Only where
  `takes.reply`; otherwise it rubber-bands at 12 pt.
- Menu items: Reply (the reply bar), Edit (the edit bar, his message within `takes.edit`), Unsend (his message within
  `takes.unsend`: `.confirm` naming the window, then `act_in_chat {unsend, confirmed: true}`), Forward…, and Translate /
  Show original (`MessageTranslation`, §6.2, which also draws under incoming bubbles).
- **Forward…** is a new `OutsideThread` case, `.forward(ForwardPresentation)` (sheet): a searchable chat list; a pick
  shows the preview (what goes, into which chat) with Send, which asks a typed card with `forwards: {message,
  digest}` (the digest of the text and files previewed) into that chat and answers it (Face ID per §8.3); the server
  refuses it if the message changed since the preview (§5.1), so it is sent exactly as previewed. Its `seenUpTo` is
  the target chat's newest message, never the source chat's: the list row the sheet picked from may be minutes old,
  so opening the preview re-reads the target's newest (`read_chat_page {chat, limit: 1}`), shows it as the preview's
  last line ("Ben: see you then"), and takes its id. A message landing after that still refuses with the server's
  words, which the preview shows as "Ben wrote since you opened this. Check and send again", reloading its last line.
  Off while out of reach or the target's network is down.
- Open drafts (agent or suggestion) as dashed bubbles at the bottom in the `DraftBlock` look, "Life drafted this" or
  "Suggested", with `EditChips`. An agent card's dashed draft draws **every option** of the card from `draft.options`
  (its send, its plain no, alternatives, Later) and a "See card" row (§9.1).

`AskComposer` in `.chat` mode:

- Placeholder "Message Ben on WhatsApp".
- "+" for attachments, only where `takes.file` allows.
- Send, or dictation when empty.

Stacked above the field as needed:

- **One bar for reply and edit.** `AskField`'s existing `editBar(draftEdit)` is generalized rather than doubled: kinds
  "Replying to Mai" (a quote with ×), "Editing message" (his message's original, muted, with ×, the field prefilled)
  and "Editing draft" (an agent draft, today's `ThreadAsks.DraftEdit(.byHand)`). No separate `ReplyBar` or `EditBar`.
- **Attachment tray** (`AttachmentTray`, `ios/Life/Field/AskAttachment.swift`): up to 10, uploaded at once with a
  ring. Send is muted until all are up.
- **Translation row:** "Write in English → Thai", the bubble that goes, and "Better wording".
- **Suggestion chips:** up to 3 glass chips with the first bubble's words, plus a stack mark when there are several
  bubbles. A tap loads them as editable bubble rows.
- **Agent draft:** a tap on its dashed bubble moves it into the composer as edit-as-is through the existing
  `ThreadAsks.beginDraftEdit(.byHand)`, which holds the matter (`holdMatter`) so the agent doesn't redraft mid-edit.
  Every bubble shows as its own row.
  - Send, through `MessagingStore.answerSend` (no queue, §10.3): Face ID once (§8.3), then, when he changed any
    bubble, **one** `answer_decision {ref, edit:
    {bubbles: [{i, text, translation?}]}}` (§5.2, through the injected `commitDraftEdit`) whose answer is the copy's
    ref, then `answer_decision` with the
    outgoing option **on that returned ref**. Unchanged, it answers the card's own ref. Case
    `edit-as-is-answers-returned-ref` (D: a fake `LifeAPI` that returns `dec_2` from the edit records the send on
    `dec_2`, never `dec_1`).

**His typing (D11, PR D).** Only when `chat.signals.typing` (his per-network switch, §5.6) and `takes.typing` are both
true; otherwise the composer never calls it, so nothing leaves (S5).

- His first keystroke that changes the field's text sends `act_in_chat {act: "typing", typing: true}`.
- While he keeps typing, it is renewed every 10 s (the network's timeout is 15 s, §5.6), never more often.
- 10 s with no keystroke sends `typing: false`; the next keystroke starts again.
- Send, emptying the field, leaving the page and the app going to the background each send `typing: false` at once;
  the background one runs inside `beginBackgroundTask`, as `LifeStore.answer` does, and should it still not go, the
  network's own 15 s timeout clears his dots.
- Loading a suggestion, an agent draft or a translation into the field is not typing; only his own keystrokes count.
- Calls are fire-and-forget: a failure is silent and never blocks the field.

**Send transition** (`SendFlight`, pick `send-flies-to-bubble`):

1. The bubble lifts from the field and springs into place, drawn at 60% with a small clock while sending.
2. It turns solid with a tick on `confirmed`.
3. Delivery ticks come later from `chat.changed`'s `receipt` (`/sync` `m.receipt` for bridged chats; the in-place
   receipt diff for iMessage and WhatsApp, §4.7 step 3), drawn from its `readThrough` ids.

Draft bubbles turn from dashed to solid one by one, driven by the `notifications/progress` steps, never a timer.

**Thread moved** (D16):

- New messages insert with a spring while he types.
- On a "wrote since" refusal, the sending bubble fades out of the page (no return flight: `SendFlight` only flies
  forward), his words stay in the field, Send shakes once, and the new message flashes.
- **His typed card:** a glass banner over the composer reads "Mai wrote while you were typing. Your text is kept."
  Send with his words unchanged is "Try again" on that card, which now counts from the block (`sinceOf`, §5.1 check
  4), so it can succeed; once he edits them, Send asks a new typed card with the newest `seenUpTo` (the stale one is
  withdrawn by it, §5.1 check 3).
- **An agent draft** (as drafted, or edited by him): "Mai wrote since this draft. Life is redrafting…", the dashed
  bubbles shimmer. An edited one's words leave the edit (its bar closes, the matter's hold is released) and stay in
  the composer as "Your draft", plain text. **One flow:** its Send asks a **new typed card** with the newest
  `seenUpTo` that preempts the agent card (§5.3), never a Try again on the hand-edit copy, which keeps the agent
  card's `at` (`memory/hand-edit.ts:80`) and would be blocked again. Fresh suggestions follow (§5.3). Case
  `try-again-after-block-sends`.

**Not sent** (`NotSentBubble`, D17):

- The bubble stays in place, dimmed to 70%, with a small `flag` exclamation at its side.
- Under it, at 12 pt: "Not sent: <exact reason>", and one retry for every `not sent`, "Try again": a new answer on
  the same card, never automatic. After a "wrote since" stop it counts from the block (§5.1 check 4), so it is never
  refused again by the message that stopped it.
- The rest of a bubble run stays dashed, each marked "Not sent"; Try again answers the remainder card's ref, so it
  sends only those (§5.2). `LifeActions.ending` (`Kit/Sources/LifeConnector/LifeActions.swift:82`) today maps any
  `mayHaveGone` to a failure with no retry; D makes it read the answer's `stopped` (§4.6): with a `remainder`, the
  first `sent` bubbles turn solid and the rest are Not sent with Try again on the remainder; with `remainder` null,
  it is a real may-have-gone.
- "May have gone: check WhatsApp" carries an "Open WhatsApp" button and no retry.
- Try again (or a "Your draft" Send, or a held Send) on a typed card past its 1 h lapse asks a new typed card with the
  same words and the newest `seenUpTo` (§5.1 "Outcomes").
- Held Sends behind it (§5.1 "Several in a row") are back in the composer as his draft.

**Face ID** shows the system sheet when his switch is on (§8.3), once per Send tap through the injected `prove`: before
`request_decision` for a typed card, before the first call of an agent card's Send (§5.1 check 5); never again for
the answer that follows or its repeats.

### 10.6 Voice notes (D)

- `VoiceNoteBubble`: play or pause, a waveform drawn from duration (no new data), time, and speed 1x, 1.5x or 2x.
- The transcript shows under it at once from `voice.transcript`, with a "Transcribing…" shimmer while missing.
- On play, `read_voice_note_words` loads the timings:
  - passed words light in `fg`, the rest stay muted;
  - a tap on a word seeks.
- This reuses `ReadAlong` (`ios/Life/DesignSystem/ReadAlong.swift`), generalized to `ReadAlongSource {audio, text,
  words}` where `audio` is `.clip(job)` (today's voice-server job) or `.chatFile(token)`. `PlaybackStore` gets the one
  loader for both, so the view and its timing stay one.
- **Nothing on the phone's disk (S1).** Today's path writes a job's audio to Caches (`ClipAudio.file`,
  `Life/Playback/ClipAudio.swift`) and plays a file URL. A chat note never goes there: `PlaybackStore` fetches
  `form=playable` through `LifeAPI` (his token, over the Mac link) and plays the bytes from memory on the **one**
  engine it already has, `AVPlayer` (its position observers, `heardPosition`, end notification and exact seek stay
  the only ones): an `AVURLAsset` with a custom scheme whose `AVAssetResourceLoaderDelegate` serves the bytes from
  memory, which writes nothing to disk. A new `play(_ data: Data, …)` entry sits beside `play(_ file: URL, …)` and
  builds that asset; no `AVAudioPlayer`. The speed control (1x, 1.5x, 2x) is one `PlaybackStore.setRate(_:)` over
  `AVPlayer.rate`, for both entries. The bytes are dropped when playback leaves. Case `voice-note-plays-from-memory` (D: playing a chat note creates no file under
  Caches or `tmp`).
- **No new timing code.** `words` are the contract's `TimedWords` triples (§4.5); the lit word is Kit `Wire`'s
  `spokenIndex(at:)`, the word ranges its `ranges(in:)`, a tapped word's seek time `words[i][0]`, exactly as
  `ReadAlong` already reads them; `WireFormatTests` already covers before the first word, a gap, past the last and
  pairs refused, so D adds no timing test. What is new is the `ReadAlongSource.chatFile` path: case
  `voice-note-words-highlight` pins it (a chat note played from memory lights the word `spokenIndex(at:)` gives for
  the player's position, and a tap on word `i` seeks the player to `words[i][0]`).
- Without timings it shows the words whole, as `ReadAlong` already does.
- `MessageTranslation` sits under the transcript when needed.

### 10.7 Components

Screens draw nothing by hand (`scripts/design-system.test.ts`): `Life/Messaging/` holds screens only (`MessagingTab`,
the list, the chat page, the info sheet) at zero caps. Every component lives in `Life/DesignSystem/`, or in `LifeUI/`
only when the notification draws it too.

| Reused as is | Lifted or generalized | New |
|---|---|---|
| `Face`, `NetworkMark`, `PageShell`, `PageLoadingSkeleton`, `SentLine`, `SendFlight`, `EditChips`, `AttachmentTray`, `Motion`, `Glass`, `SelectableText`, `SegmentedChoice`, `NoticeBlock` | `ChatLook` (internal → `public`, `LifeUI/DraftBlock.swift`), bubble shape → `MessageBubble` (LifeUI), `LineTranslation` → `MessageTranslation` (LifeUI), `ReadAlong` → `ReadAlongSource`, `DraftDelivery` per bubble, `LinkCard` extended, `Notices`' out-of-reach words (§10.3) | In `Life/DesignSystem/`: `ChatListRow`, `ChatPageHead`, `StackedFaces`, `PlatformFilterBar`, `ReactionPills`, `TypingDots`, `FileBubble`, `StickerView`, `LoopingVideo`, `CallLine`, `DeletedLine`, `DateSeparator`, `UnreadDivider` (C); `ReactionBar`, `VoiceNoteBubble`, `TranslationRow`, `SuggestionChips`, `NotSentBubble`, `ForwardPreview` (D); the reply and edit bars are `AskField`'s `editBar` generalized (§10.5), not new. Screens: `ChatInfoSheet` (C), `MessagingSettings` (C row, D rest) |

Chat pictures share `PictureCache` with people's (the owner's ruling of 23 Dec 2026).

---

## 11. Rule and doc changes

All text here is approved through the plan review (D31).

### 11.1 `docs/design/philosophy.md`: picks under "### 9 Dec 2026"

Each pick is dated "his rulings of 8 Dec, approved by the plan review", carries a `picks:` id, and each superseded line
gets "**Superseded in scope:**".

| Pick | Text | Supersedes | PR |
|---|---|---|---|
| P1 `messaging-tab` | "Two tabs: Life (the one thread, unchanged) and Messaging, every chat of his but mail. The system's Liquid Glass tab bar. The edge, the field, the count and the pendant are always there on the Life tab; Messaging has its own list and chat pages, with no field in C and the chat's own composer from D." | "No tab bar" (lines 25, 73, 773), for the root only; and the "always there" parts of lines 73 ("Always there: the edge, the field at the bottom, the count (left) and the pendant (right)") and 773 ("The edge, the field, the count and the pendant on every screen"), scoped to the Life tab, each marked "**Superseded in scope:**". "Judgment instead of navigation" stays Life's thread's rule | C |
| P2 `messaging-full-history` | "In Messaging a chat page scrolls its whole history, paged, opening on the newest." | "never an endless scroll" (line 255), in Messaging only; the chat strip stays bounded | C |
| P3 `messaging-network-reactions` | "In Messaging, reactions are the network's: any emoji the chat takes, in colour." | line 415, in Messaging only | C |
| P4 `messaging-message-menu` | "In Messaging, a message's menu may reply, react, forward, edit, unsend and hide; every send still goes only as his card's answer." | "native context menus, never a send" (line 561), in Messaging only | D (C's menu holds no send) |
| P5 `full-conversation-both` | "A card's chat head opens its chat page; Open in <app> is one tap away on every chat page and in the head's menu." | refines the 28 Nov arrow (line 258) and `chat-window` | D (its behaviour, the strip's "See full chat", ships in D, §9.1; C's chat pages already carry Open in <app>) |
| P6 `messaging-offline-muted` | "Bridge down or Mac asleep: one mark, the app's own out-of-reach notice plus the network's line, inline at the top of every Messaging screen; it reads his 'global toast' (D18) as that mark, never a toast over a chat, and is named in the morning email for his veto. Mac asleep mutes every act, a network down mutes only what touches that network; nothing is queued." | "everything queued, nothing greyed" (23 Nov, line 378), in Messaging only | C |
| P7 `messaging-not-doing-scope` | "'Not doing: many conversations, a sidebar' means AI-chat conversations; Messaging's chats are his real chats." | scopes the line 479 section | C |
| P8 `draft-ready-notification` | "A chat draft notifies 'Draft for X is ready: <draft>'; the tap opens that chat page with the draft in a loading state, never the last screen. Messages never notify." | consistent with line 367 | D |

**The life-design skill** (`.claude/skills/life-design/SKILL.md`) gets one Core UX line: "Messaging tab: chats look like
their app (`ChatLook`); his composer is the one `AskField` in chat mode; picks P1 to P8." Its lookup table adds
`Life/Messaging/`.

### 11.2 `SECURITY.md`

| # | Section | Line (drafted) | PR |
|---|---|---|---|
| S1 | What leaves the Mac | "His chats in Messaging (`read_chat_list`, `read_chat_page`, `read_message_versions`, `search_chat_messages`, `/chat-files`, chat pictures, voice-note timings): to his apps on his token only, never a paired agent: his phone over the Mac link (end to end encrypted), and any app on his token that is a chat with a model (his Claude or ChatGPT connector), which passes what it reads, unredacted, to that model's provider, as for the IBAN above. Off: don't connect that app, or remove its sign-in. Nothing is kept on the phone's disk (his ask of 8 Dec 2026): text, images and chat pictures stay in memory; a GIF's video or a file he opens full page goes to a protected temp file deleted when its page closes and at every launch." D appends: "One exception: a draft-ready notification (an agent's draft into a chat, or a quick suggestion) keeps its title and the draft's words, which iOS stores with the notification until it is removed; its stored details hold only the push id, a digest of the words shown and the pairing, never the chat, its handles or its messages, and the phone reads those again from the Mac when he taps or sends. Other cards' notifications keep the card, as before." (True from D on: D stops keeping a chat-draft card's JSON, §8.1.) | A (worded for C's rule, §10.1); D (the notification clause) |
| S2 | Models / redaction paragraph (line 46) | "One exception (his ask of 8 Dec 2026): Messaging reads show his messages as their app does, unredacted, to his token only, so also to the provider of a model app on his token (S1). Model calls on them (suggestions, translation, chat styles) take the same path as every other model call." | A |
| S3 | What leaves, the chat send line | Adds to "a card's draft": "a typed card from his app's chat page; a draft's bubbles in order 1 s apart, each once, the rest stopped on a failure or a new message; an edit of his own message's text where the chat allows it; a forward of a message into another chat of his. Each exactly as shown, on his answer (typed cards, bubbles and forwards: his rulings of 8 Dec 2026; the edit of his own message: approved by the plan review he delegated it to, D31, and named in the morning mail)." | B |
| S4 | What leaves, replacing "On his Undo of a sent card" | "On his tap in Messaging, with no card because no words leave (approved by the plan review he delegated it to, D31, 8 Dec 2026, and named in the morning mail): a delete for everyone of one of his own messages, after a confirmation naming the chat's window, and the removal of his own reaction. His Undo of a sent card stays as before. Never mail." | B |
| S5 | What leaves, new | "Only for networks he turned on (off by default, his choice of 8 Dec 2026): a read receipt when he reads a chat in Messaging, and his typing while he types there, through its bridge or iMessage automation. Off: Settings → Messaging." | B |
| S6 | Models | "To his chosen provider (his yes of 8 Dec 2026): for quick suggestions, an unanswered chat's last 30 messages and its style, on his open or on arrival for chats whose notifications are on; on his tap of Better wording (`translate_text`), his words, the target language, the chat's last 10 messages and its style; for each chat style (groups, and 1:1s and mail recipients with no page), a sample of that chat's messages, his and others', made on demand when a draft needs one, on events and at night. Translation is otherwise on his phone; nothing leaves. Off: mute the chat or set its notifications off (arrival suggestions); don't tap Better wording; chat styles stop with Life's model calls (Settings → AI), as person styles do today. Voice-note words (`read_voice_note_words`, from any app on his token, on play): a note the voice server has not heard, or heard before word times were kept (once), is heard by its transcription provider (ElevenLabs Scribe), the note's audio leaving as every heard note's does today; off: the voice server's transcription switch." The tool's description says the same in one line. | B |
| S7 | Push line's fixed list | Adds `chat.suggestions_ready`, ids only. | B |
| S8 | Known risks, Accessibility | "Life asks Accessibility and Automation at iMessage setup for iMessage automation (his yes of 8 Dec 2026): it drives Messages' own window on this Mac to do what his card or tap asked, never while Messages is frontmost (each act is then refused before it starts, so it never lands in a chat he is typing in nor races his clipboard, which it restores after). The grant is Life.app's, so every agent's, as above. Off: turn off 'Let Life react, reply and edit in Messages'." | B |
| S9 | Downloads | "`imessage-cli` from GitHub, once, when he turns iMessage automation on, checked against its pinned sha256." Or, if L1a finds no release binary, "`imessage-cli` is built into Life.app from its pinned tag; nothing is downloaded" (§5.7: one path) | B |
| S10 | Where the data is | "Messaging's Life-only state under `LIFE_STATE_DIR`: `chat-marks.json`, `chat-read-through.json`, `portal-joins.json`, `imessage-automation.json`, `suggestion-pushes.json`, `style-wants.jsonl`, `draft-files/` (until no card names the file); the chat file token's key, `chatFileKey`, beside `pushIdKey`. Derived and rebuildable, never in an export or backup: `chat-search.sqlite`, `chat-changes.sqlite` and its stamp, `chat-leases.json`, `chat-files/`, `quick-suggestions/`. None of it is memory." (A writes its own entries: `chat-marks.json`, `chat-read-through.json`, `portal-joins.json`, the double-puppet registration under `BRIDGES`, `chatFileKey`, `chat-search.sqlite`, `chat-changes.sqlite`, `chat-files/`; B adds the rest, `chat-leases.json` included) | A, B |
| S11 | Network | "One Matrix `/sync` long-poll to his own homeserver (loopback). His account joins a bridged room two ways only: a card's send joins its one room, as before; Life joins the other invited portals only after the one-room join proof passed. Double puppeting: one appservice registration on his homeserver, local, turned on per network (LinkedIn first) only after that proof passed, since it joins his account to every portal of that network, and turned off again by code on a failure. Its token can send as him on every network it is on: it is a secret (`SECRETS`, 0600), and the bridge configs that carry it are written 0600 too, dated copies included (the conservative defaults he took on 8 Dec 2026, `decisions.md`: open-questions §3 item 4's recommended default)." | A |
| S12 | Known risks | "Typed cards (his own messages, silent: never pushed, never in his inbox), asked **and answered** (Send, edit), his chat acts (removing a reaction, unsending his message for everyone, read receipts, typing) and turning receipts or typing on are taken only from a sign-in his phone proved over the Mac link (the `phone` claim, kept on that sign-in and re-read at every token), never from another app holding his token (claude.ai, ChatGPT), never from the main session and never from `bun life answer-decision`. A sign-in made before this (his phone's, until he pairs again) holds no claim. Another client on his token can still ask and answer an ordinary card, as today: that card pushes to his phone and stays in his inbox." | B |
| S13 | Model provider line (line 145, "his phone changes since his last ask") | "his Thread, Appearance, Face ID before Send and Show chats by settings" (the `messaging_rows` value, `chat` or `person`, is a `PhoneChange` reported with his next ask) | C |

| S14 | What leaves, iMessage automation | "On his tap only (the setup step, or an access card's 'I'm at my Mac'; never on its own, also after a macOS update), Life's iMessage automation test sends one message `Life automation check` to his own note-to-self chat, reacts, replies, edits and unsends it; iMessage carries these through Apple. Every test message ends unsent and never enters memory (approved by the plan review he delegated it to, D31)." | B |

`scripts/what-leaves.test.ts` needs no new host; each PR body states it. A test asserts the S5 switches default off.

### 11.3 `.claude/rules/acts-and-sends.md`

**In PR A** (A ships the first write and route, so their permitting lines land with them; the rule's "never add a tool
that sends or edits anything beyond this list", line 88, and its list of routes, line 121, cited in
`http/ask-files-routes.ts:25`):

- **"The connector"** adds `read_chat_list`, `read_chat_page`, `read_message_versions`, `search_chat_messages`
  (reads, his token: any of his apps, a model's connector included, never an agent; SECURITY S1) and `change_chat_marks` (a write of Life-only state, his token, never a network; each line in the action log names the app that made it);
- **"Life serves no page"** adds `/chat-files` (his app's token; a sealed token is the only key);
- **"Life acts in one place"** adds Life-only chat marks, and his account's joins to bridged rooms, which take exactly
  two paths through one function (`joinRoom`, `sources/matrix/matrix-homeserver.ts`): a card's send joins its one room (as
  today), and `chat-sync` joins the other invited portals, and double puppeting (which joins them) is turned on per
  network, only after `portal-joins.json`'s proof passed, and off again by code when it fails;
- `docs/tasks.md` "The connector" is mirrored.

**In PR B:**

- **"Life sends only a card's draft"** adds:
  - typed cards, asked and answered only from his phone (the `phone` claim) by the connector's `typed` part (silent delivery, in the
    same append as the ask; a new-message card preempts an agent's pending card through the existing Send withdrawal,
    a reaction or edit never contests; `seenUpTo`, own sends exempt by id; one send
    per chat at a time);
  - draft bubbles ("one draft per card; a draft may be several bubbles into its one chat");
  - edits (typed only, `replacesMessage`) and forwards as drafts;
  - iMessage automation's live test, only on his tap, in his note-to-self chat (S14).
- iMessage's "(no reply, reaction or mention)" becomes "(reply, reaction, edit and unsend only through iMessage
  automation after its live test; never mention)".
- **New section "His chat acts"** (`actInChatByHisWord`): the four acts, their checks and switches, his phone only
  (the `phone` claim), never an agent nor another client on his token.
- **"Life acts in one place"** adds his switched-on receipts and typing.
- **"The connector"** adds `read_quick_suggestions`, `read_voice_note_words`, `translate_text` (reads, his token),
  `act_in_chat` (a write, his phone only) and the `messaging` part of `change_setting` (his phone only).
- **`/files`** uploads also feed a typed card's files.
- `docs/tasks.md` "The only sends" and "The connector" are mirrored.

### 11.4 Root `AGENTS.md`

- **"Sends"** appends: "; a typed card is his own card, answered by his Send; his chat acts (unreact, unsend,
  receipts, typing) only on his tap through `actInChatByHisWord`; iMessage automation's test only on his tap."
- **"Life acts in one place"** appends, **in PR A** (A ships these acts): "Life-only chat marks; his account's joins to
  bridged rooms, only a card's send into its one room or, after the one-room join proof passed, `chat-sync`'s joins of
  invited portals; double puppeting per network after that proof, off again by code on a failure
  (`acts-and-sends.md`)"; and **in PR B**: "his read receipts and typing on networks he switched on."
- **"Nothing draws over the thread except `OutsideThread`'s cases"** appends (PR C): "and the system tab bar
  (`TabView`, the Life and Messaging tabs); each tab has its own path on the one door."
- **New invariant line:** "**Quick suggestions are words, never acts:** Life's model may write reply suggestions for an
  unanswered chat (derived, no tools); they are never a card, never sent, and push ids only. `host/quick-suggestions.ts`."
- The send-guard pointer becomes `desk/runtimes/send-guard.ts`.
- **Strict paths** add, in PR A, `host/chat-marks.ts` (a state writer), `host/chat-sync.ts` (joins his account to
  portals) and `host/bridges.ts`'s `bridgeConfigOf` (double puppeting); in PR B, `host/chat-acts.ts`,
  `memory/draft-send-parts.ts`, `host/draft-files.ts`, `host/quick-suggestions.ts` and `host/style-refresh.ts` (a `memory/` writer).

### 11.5 Other docs

| Doc | Change |
|---|---|
| `.claude/rules/sources.md` | A: dated OK line for `reactions`, `message_details`, `stickers` (bridged), `messages_by_chat_at` in every message archive (his yes, 8 Dec 2026); the `m.reaction`/`m.sticker` copy, never into `messages`; the archive loop's copy asks (`COPY_NOW_DIR`, one stamp per source) and `CHATS_CHANGED`; line 36's "never pass `new Date(0)`" gains its one exemption (gateway list reads over the `(chat, at)` index, never a desk-polled reader, §3.5); stores held open by another app (chat.db, ChatStorage) are read by stat, never a watch. B: iMessage automation's live test; "drafts never learn from drafts" refined (§7.3) |
| `.claude/rules/memory.md` | `communication-styles/` holds chat styles (groups, and 1:1s with no paged person) and refreshes on events, still written only by `memory/communication-styles.ts` under `locked`, called by the night and `host/style-refresh.ts`; reads never write a style, they append a want to `style-wants.jsonl`; `communication-styles/` also holds mail styles for recipients with no page (`mail-<sha8>.json`); a wanted style is made only by `host/style-refresh.ts`, under `locked`; `decisions.jsonl` gains two `sendOnAnswer` writes, named as writers: the `send-started` line and the remainder's `asked` line (`remainderOf`, `since`, in the same append as its silent `delivered` line), plus `origin: typed`, the hand-edit copy's `since`, the `delivered … silent` line in the same append as a typed card's `asked` line, and `SendFailed.wrote.id`/`sameSecond`; no new `withdrawn` reason (his Send's preemption keeps "he sent a newer draft into its chat instead", now for new-message drafts only); no `sends.jsonl` |
| `.claude/rules/one-way.md` | "the only feature switches are the personal add-ons…" adds "and his Messaging signals (`messaging.readReceipts`, `messaging.typing`, per network, off by default: they send a signal, so they are his)" |
| `.claude/rules/derived.md` | A: state `chat-marks.json`, `chat-read-through.json`, `portal-joins.json`; rebuildable (and in `KEPT_OUT`) `chat-search.sqlite`, `chat-changes.sqlite`, `chat-changes.stamp`, `chat-files/`. B: state `imessage-automation.json`, `suggestion-pushes.json`, `style-wants.jsonl`, `draft-files/`; rebuildable `chat-leases.json`, `quick-suggestions/` |
| `.claude/rules/models-and-prompts.md` | Three new prompts on his provider |
| `docs/SCHEMA.md` | Archive tables, `chat-marks.json`, `Person.languages`, the draft fields (`seenUpTo`, `bubbles`, `translations`, `replacesMessage`, `forwards`, `fromSuggestion`) and `origin`/`remainderOf`; `communication-styles/`: chat styles, and "rewritten … a week old" gains "or on an event, at most once a day per target" (§7.3) |
| `docs/architecture.md` | `chat-sync` as a supervised process, what it writes (`chat-changes.sqlite` and its stamp) and what it asks (`COPY_NOW_DIR`), its timers apart from the `/sync` loop, and why the gateway waits on a stamp and chat.db and ChatStorage are read by stat; `host/chat-list.ts`, `host/chat-page.ts`, `host/chat-changes.ts`; the `matrix-*` split, flat in `sources/` with the reason (§3.3, audit item 7); `MessagingReads` with `chatOfRoom` and `inPlaceFiles`; `MessagingReads`; `memory/chat-deletions.ts` |
| `docs/sources.md` | Read through per source, double puppeting, the 720 h unread threshold ("older than 30 days shows read") |
| `docs/product.md` | The Messaging tab, the states, the draft-ready notification |
| `docs/prompts.md` | Regenerated (`bun scripts/prompts-doc.ts`) |
| `docs/helpers.md` | `chatOpenOf`, `isTranslated`, `languageCodeOf`, `styleForChat`, `bubblesOf`, `typedRequestOf`, `actInChatByHisWord` |
| `docs/use/messaging.md` (new) | Only in Life, receipts, iMessage automation |
| `ios/AGENTS.md` | `.searchable` allowed; the Messaging tab as a holder; the door's path per tab (`TabbedPages`); the out-of-reach mark's pointer fixed from `SyncMark` (absent from the tree) to `NoticeBlock`/`Notices`, with Messaging's own line and network lines; `offWhileOutOfReach` and `SyncMark.readEvery` (both absent) replaced by what runs (`LifeStore`'s refusal; the foreground and push reads, §4.7); Kit's `Navigation/` folder (with `LinkAction`, moved from `Incidents/`); Messaging's media rule (memory, page-scoped temp files the door deletes on close); the read rule's one exception: Messaging's list, page and search reads run side by side and apply only the newest asked (a latest token), because `ReadFlights` would let a later query join an earlier queued pass and never be read; the held poll stays on `ReadFlights`; Messaging's reads reach `LifeConnection` only through `LifeStore`'s injected `noteRead` and `isOutOfReach` |
| `docs/glossary.md` | Per §2 |

---

## 12. PR plan

### 12.0 Shared

- One Gemini plan review over this spec.
- Then A, then B, then C, then D. C's UI may start on A's fixtures while B builds, but C merges after B, because its
  menus call B's writes. No conditional UI.
- Every PR:
  - a debt plan;
  - in-workflow adversarial checks;
  - `bun run check` once (pre-push);
  - a Gemini debt verdict on its head, then merge (D30, D32);
  - a `## Debt plan` ending with its `Regression case:` ids.
- All four PRs touch strict paths (`host/http/`, sends, `memory/` writers, `prompts/`, a migration), so none takes the
  fast lane.
- One `install:phone <sha>` at the end of D. Then the morning email (Resend, `alerts@send.ericedouard.com`): what
  merged, live proofs passed or failed, spend, and the waits on him.

### PR A: Mac data (depends on nothing)

**Order** (pure moves and renames first, so fallow's 800-line cap never forces an unplanned split mid-PR):

1. Pure moves and renames, no behaviour change. This commit touches strict paths (`desk/`), so its review is a
   strict-path review even though it is a move:
   - `sources/matrix.ts` splits flat into `sources/matrix/matrix-homeserver.ts`, `sources/matrix/matrix-login.ts` and
     `sources/matrix/matrix-send.ts` (§3.3), and `matrix.test.ts` with it; `scripts/imports.test.ts` re-pins `running(MATRIX_SEND)` to `sources/matrix/matrix-send.ts`;
   - the `/join` call moves out of `matrixSend` into `joinRoom(room)` in `sources/matrix/matrix-homeserver.ts`, which
     `matrixSend` calls exactly as before; `scripts/imports.test.ts` pins the `/join/` endpoint to that file and
     `joinRoom`'s callers to `sources/matrix/matrix-send.ts` (and, from step 9, `host/chat-sync.ts`) (§4.7 step 1);
   - `setRegistration(network, on)` (`host/bridges.ts`) takes the registration's path instead (callers pass
     `join(BRIDGES, network, "registration.yaml")`), so step 10's registration goes through the same one writer of
     `app_service_config_files`;
   - `isHis` moves from `ask-files-routes.ts` beside `verify` (§4.4);
   - `host/messaging-status.ts:22`'s inline rule (`state === "working" || state === "connecting"`) becomes
     `isIntegrationWorking` in `host/integration-health.ts` (glossary, §2), read by it and by `networkReachOf`, named
     apart from the desk's `isWorkingOf`;
   - `readNetworkIntegrationReads` is split out of `readIntegrationReads` (`host/integrations.ts:74`), which calls it
     (§4.1);
   - `events/events.ts`'s `Messaging`/`messaging()` become `ListenedSource`/`listenedSources()` (glossary, §2), so
     "messaging reads" has one meaning, with every user: `events/ended-calls.ts`, `host/matter-waits.ts`,
     `desk/store/desk-writes.ts`, `desk/test-support/test-desk.ts`, and the tests that cast to it
     (`events/events.test.ts`, `desk/wakes/matter-net.test.ts`, `desk/wakes/wait-on-payments.test.ts`,
     `desk/wakes/wait-on-own-messages.test.ts`).
2. Read-only probes and counts on copies, no text logged:
   - ChatStorage: where reactions live and the index to read them by stanza id, quoted parent, `ZMESSAGESTATUS` values, the revoke row;
   - ChatStorage: why `copyWhatsapp`'s dedupe re-added the churned null-chat row 13,059 times (§3.2 "The churn's
     cause"), and whether `ZMESSAGESTATUS`, `ZUNREADCOUNT` and reaction changes reach `ChatStorage.sqlite-wal` (the
     stat trigger's files, §4.7 step 3);
   - chat.db: what an unsend leaves (`text`, `attributedBody`, `message_summary_info`'s `ec`), so the unsend test
     matches the real thing (§4.2);
   - `archive/telegram.sqlite`: notice rows `telegramCallOf` would read as calls (§3.3, "Telegram calls");
   - each pinned bridge's source: the double-puppet join path (bridgev2 portal sync, legacy `ensureUserInvited`), the
     lines recorded in the PR body (§4.7 step 1); and each live bridge config's current `tag_only_on_create` and
     `mute_only_on_create` values, the values the gate restores (step 10);
   - **his real-app messages' sender under double puppeting**: what `archivedVersion` (`sources/bridges/bridged.ts:174`) would
     store as `messages.sender` for a message he sent from the real app once double puppeting is on (the raw
     `@owner:life.local` rather than his ghost's network id), recorded for step 10;
   - the `read` and `incoming` baseline for `memory-reads-unchanged` (below), on a `sqlite3 .backup` copy.
3. The WhatsApp window-function query, with a page's bounded range (§3.2); the churn's fix and its case if step 2 found
   the cause, else its debt issue.
4. Archive schema and copy, in the archive process only: `archived.ts` (schema, `message_details.stream` and
   `editedAt`), `sources/bridges/bridged-details.ts` (reactions, stickers, details deduped and in the copier's transaction,
   `versionOf` routing, every edit's details row with its `editedAt`, the backfill on its own cursor writing each row's
   own `stream`), `sources/whatsapp/whatsapp-details.ts` (details deduped null-safe, the one-time fill); `AppStore.copy` returns
   `{ messages, chatRows }` for every store and `host/archive.ts`'s `ended` touches `MESSAGES_ARRIVED` and
   `CHATS_CHANGED` from it (§3.2); the archive loop's copy asks (`COPY_NOW_DIR`, one stamp per source, coalesced to one
   copy per store per second, `host/archive.ts`).
5. `MessagingReads` (with `chatOfRoom` and `inPlaceFiles`) and `Picture.chat` in `contract.ts`,
   `records/chat-message.ts` (with `sticker.format` and the list's `lastIncoming`, §4.1, §4.2), the `chat` `RefKind` in
   `memory/refs.ts` (§9.1), and the chat readers (`sources/bridges/bridged-chats.ts`, `sources/whatsapp/whatsapp-chats.ts`,
   `sources/imessage/imessage-chats.ts`) with chat keys (`chatKeyOf`), `chatOfRoom`, call lines, live WhatsApp reactions,
   `versions`, `inPlace` and `ChatFile`; `callsWith` on `phoneSource` (§3.3); `telegramCallOf` in `networks.ts` (wired
   as step 2's count decides); `memory/chat-deletions.ts` (`chatMessagesShownOf`).
6. `host/chat-marks.ts` and `records/chat-marks.ts` (with `seq`/`changed`; `chat-read-through.json`, its own `seq`, its
   stale entries dropped at each write; stored keys folded through `chatKeyOf` at read; `OwnerChange.act` gains
   `"chat-marks"`, `core/owner-changes.ts`, each line naming the app that made it); `openCardsByChat`
   (`memory/draft-contest.ts`); `peopleStampOf` (`memory/who.ts`); `host/chat-list.ts` (the all-time fold, its cache
   keyed on each source's own end position read by the gateway, a miss recomputing only the chats that moved);
   `host/chat-page.ts` (the page, Phone & FaceTime calls merged); `host/network-reach.ts`.
7. `memory/chat-search-index.ts` (mark-free, `secure_delete`, first build in slices, sources turned off dropped, query
   quoting, hits checked at answer); chat pictures through `pictures()` (`memory/person-pictures.ts`, `memory/party.ts`, failed sources' `chats` carried over); `host/export.ts`'s `KEPT_OUT` gains `chat-search.sqlite`, `chat-changes.sqlite`, `chat-changes.stamp` and `chat-files/` (`chat-marks.json`, `chat-read-through.json` and `portal-joins.json` stay in: they are state).
8. `core/chat-file-token.ts` (`chatFileKey` in `core/secret.ts`'s names).
9. `host/chat-sync.ts` as a supervised process (`supervisedOf` on the Mac only, `life app`): `/sync` with Matrix typing
   resuming from its stored `next_batch`, rooms turned into chats through `chatOfRoom`, copy asks per source; the stat
   triggers (`statEveryMs`) over each source's `inPlaceFiles` running `changed` and `inPlace`; `changed` on
   `MESSAGES_ARRIVED` and `CHATS_CHANGED`; network reach and the search index's first build on their own timers, never
   in the `/sync` loop; `chat-changes.sqlite` and `CHAT_CHANGES_WRITTEN` rewritten after each commit; portal joins
   through `joinRoom` behind `portal-joins.json` and `join-proof`. `host/chat-changes.ts` and `host/event-poll.ts` (the
   `chat.changed` poll, his token only; `signalOf` takes a list of files and waits on the stamp, never the `-wal`; a
   `marks` cursor past the kept entries answers `reread`). iMessage typing is B's (§4.7 step 6). **Then L4 on the live
   Mac**: `join-proof` on one Messenger and one WhatsApp portal, 10 min watched, `--pass` or `--fail` recorded. From PR
   A's worktree it runs with `LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state"` (as `AGENTS.md` asks for
   `bun life pair`), or `portal-joins.json` lands in the worktree's `derived/` and the live app never sees `passedAt`.
   `--pass` then sets `doublePuppet: ["linkedin"]` and runs `healBridges` once, so `bridgeConfigOf` applies at once
   rather than at the next daily heal.
10. Double puppeting, the whole of `open-questions.md` §1.2's fix, in `host/bridges.ts`, **rolled out per network**
    (L7: LinkedIn first). The code lands either way, gated at runtime by `portal-joins.json` (double puppeting joins
    every portal of its network, §4.7); the PR's scope never depends on L4, whose outcome the PR body records:
    - one appservice registration, `BRIDGES/doublepuppet/registration.yaml` (empty `url`, a non-exclusive user
      namespace for `@owner:life.local`, its own unique `sender_localpart` (`life-doublepuppet`), a random `as_token`
      made once and never printed), listed in the homeserver's `app_service_config_files` by its one writer,
      `setRegistration(path, on)` (step 1). Its path is added to `SECRETS` (`core/secret.ts`, as `matrix:
      bridges/owner.json` already is: a secret is known by its place), so it is written through `writePrivate` (0600,
      atomic), never `writeYaml`; the `as_token` lives there and in the config of each bridge it is on;
    - **bridge configs are written privately too**: they carry the token, so `host/bridges.ts`'s config writes (today
      `writeYaml`, default mode, `:61`) write 0600, and each dated `config.yaml.<date>` copy is made 0600;
    - one config function, `bridgeConfigOf(config, {network, asToken, gate})` (built on `withKeys`), replacing
      `withCatchUp` at both call sites (`healBridges`, `:159`, and the add path, `:304`): it applies the catch-up keys
      as today and, **only while `portal-joins.json` has `passedAt`, no `failedWhy`, and lists `network` in
      `doublePuppet`**, `double_puppet.secrets` gains `"life.local": "as_token:<token>"` (the example `example.com` entry
      kept: no account lives there, so mautrix never uses it, and keeping it lets a closing gate restore the config
      exactly), `bridge.tag_only_on_create: false` and `bridge.mute_only_on_create: false`. Without the two flags, his
      real-app mutes and pins after a room's creation still never reach Matrix, so §3.6's bridged `network` marks would
      stay empty;
    - **the gate closes as well as opens.** `withKeys` keeps every existing key, so "not adding" is not enough: when the
      gate does not hold for a network (no file, `failedWhy` set, the file deleted, or the network not in
      `doublePuppet`), `bridgeConfigOf` removes `double_puppet.secrets["life.local"]` and sets both `*_only_on_create`
      flags back to the values step 2 recorded (the bridges' default, `true`). When no network is listed, the
      registration is removed through `setRegistration(path, false)`. So a `--fail`, a `failedWhy` or a deleted file
      undoes double puppeting at the next heal, which `--fail` runs at once; L7's revert is done by code, the dated
      copy is only the last resort;
    - **per-network rollout**: `--pass` lists LinkedIn alone; `bun life chat-sync double-puppet <network>` (or
      `--remove <network>`) widens or narrows `doublePuppet` through `recordPortalJoinProof`, then heals at once. The one
      bridges job restarts on each heal as today, but only the listed networks' configs change, so a session lost to
      double puppeting can only be LinkedIn's in the first step. After LinkedIn's L7 check (his `m.read` seen, every
      bridge reconnected), the builder widens one network at a time, each followed by the same reconnect check, and
      records each outcome in the PR body; a network that fails is removed and named in the morning mail;
    - before a network's first rewrite, its config is copied once to `config.yaml.<date>`, then the one job restarts
      and each bridge must answer (`healBridges`' existing check);
    - **his sender stays the same**: once double puppeting is on, his real-app messages arrive from `@owner:life.local`
      rather than his ghost. `archivedVersion` (`sources/bridges/bridged.ts:174`) maps a sender equal to his own Matrix user
      (`readOwnerAccount`) to his ghost's id for that network (the id `hisIds` already knows), so `messages.sender` is
      written exactly as before and `memory-reads-unchanged`'s "same sender words" holds by this code, checked against
      step 2's probe;
    - the bridged `readThrough` reads his `m.read`, `m.tag`, `m.marked_unread` and room push rules (§3.3).
11. `host/http/tools/messaging-tools.ts` (`read_chat_list`, `read_chat_page`, `read_message_versions`,
    `search_chat_messages`, `change_chat_marks`), with `isOffered` over enabled sources; `host/http/chat-files-routes.ts`
    with its caps on untrusted files (§4.4); registration; `ask-files-routes.ts`'s route comment.
12. Wire fixtures; `scripts/bench-messaging.ts`; `sources/messaging-query-plans.test.ts` (below).
13. Docs, every line that permits what A adds, in A: SECURITY S1, S2, S10 (A's entries), S11; `acts-and-sends.md`'s
    A lines (§11.3: `change_chat_marks`, the four reads, `/chat-files`, the two join paths, double puppeting per
    network); root `AGENTS.md` "Life acts in one place" A line (§11.4: chat marks, portal joins, double puppeting) and
    strict paths for `host/chat-marks.ts`, `host/chat-sync.ts` and `bridgeConfigOf`; `docs/tasks.md` "The connector";
    `derived.md` A lines; `sources.md` (the `new Date(0)` exemption, the copy asks, stat-read stores); SCHEMA;
    architecture (with why the matrix split stays flat, §3.3); glossary A lines (§2).

**Tests:**

- **Memory untouched** (`memory-reads-unchanged`, `sources/tests/memory-reads-unchanged.test.ts`): on a fixture homeserver
  and WhatsApp store, `read` and `incoming` output for every bridged source and WhatsApp is identical before and after
  the backfills, the one-time WhatsApp fill and a live copy that carries reactions and stickers; his own real-app
  message copied after double puppeting (sender `@owner:life.local`, not his ghost) is stored with his ghost's id by
  `archivedVersion`'s mapping (step 10) and reads back exactly as before (`fromMe` through `hisIds`, same sender
  words); `messages` gains no
  row; `MESSAGES_ARRIVED` is not touched by a pass that wrote only reactions, stickers or details. Measured too on a
  copy of his archive (below).
- **One id rule** (`chat-ids-are-read-refs`, `host/chat-page.test.ts`): for a bridged, WhatsApp and iMessage
  fixture message, the page's `id` equals `messageRefOf(source, <read's id>)`; `around`, `readThrough`, `replyTo` and
  `read_message_versions` take and give the same ids; a card's `onMessage` naming a **message row** resolves. A
  bridged sticker's id (from its own `stickers` row, no `messages` row) is a page id only in A: `deleteFromMemory`,
  `onMessage` and `ownEventOf` look in `messages` and can't resolve it, so stickers become reaction and reply targets
  only from B onward (B's resolvers read `stickers` too), and A files a debt issue that a sticker can't be deleted
  from memory on its own (its file can, through `fileRefOf`).
- **Deletions** (`chat-read-applies-deletions`, `memory/chat-deletions.test.ts` and `host/chat-page.test.ts`), each
  through `deleteFromMemory` on the `read` ref: each reader's page `text` is byte-identical to `read`'s for the same id
  (WhatsApp type 8 and a notice, an iMessage `attributedBody` row, a bridged edit); a whole deletion is absent from pages, versions, search, the list's
  `last.preview` and `/chat-files` (404), and a reply to it carries `{id, gone: true}` with no preview; a cut is blanked
  in page text and the list preview, the cut message answers no earlier versions (also where the cut word sits at
  other offsets in an earlier version, "Joe's bar" vs "ok, Joe's bar"), no link title or description, no voice
  transcript and no file names, a reply quoting it has no preview, and a search for the cut word finds nothing and no
  snippet prints it; a file deleted on its own is
  gone from the page's files and its token is a 404 while the message stays; a page whose rows are all deleted still
  gives an `earlier` cursor that reaches the rows before.
- **One archiver** (`chat-sync-never-copies`, `host/chat-sync.test.ts`): a `/sync` timeline id in a LINE portal
  rewrites `COPY_NOW_DIR/line.stamp` and calls no `copy()`; the archive loop copies LINE's store once and no other
  store (WhatsApp's 7-day re-read does not run); asks inside one second coalesce into one copy after it;
  `scripts/imports.test.ts` pins that only `host/archive.ts` calls a store's `copy()`. `host/archive.test.ts`: a pass
  that wrote only `chatRows` touches `CHATS_CHANGED` and not `MESSAGES_ARRIVED`.
- `bridged-details.test.ts` (`sources/bridges/bridged-details.ts`): reaction add and remove (a removal is a `removed = 1` row; a change, redact then add, shows only the new key); two passes over one window add no details row; sticker to `stickers`, never `messages`,
  and its redaction; reply, preview, a `fi.mau.gif` event `kind:"gif"`, an MSC3245 voice event `kind:"voice"`,
  `thumbnail_url` in `thumbnail`; an edit carrying a new preview and no `in_reply_to` keeps `replyTo` (per-field read);
  every edit writes a details row with its `stream` and its own `editedAt`; two passes over a null-chat WhatsApp row
  add one details row (`chat is`); on a made-up homeserver.
- Backfill: on a made-up homeserver whose events predate the copier's cursor, the one-time copy fills `reactions`,
  `stickers` and `message_details` on its own cursor and stops at the live cursor captured at its start; with the live
  copier taking the same reactions meanwhile, each reaction is one row (unique key); every pre-existing `messages` row is
  unchanged (same count and rowid-ordered digest), the copier's cursor is unchanged, and a second run adds nothing.
  WhatsApp's one-time fill the same over a fixture ChatStorage (details only; its reactions are read live).
  **The live copier wrote the newer version first** (`backfill-after-live-keeps-order`): message M (stream 100, with
  `in_reply_to` X and preview P1) is edited after A (stream 900, preview P2, no reply); the live copier writes the
  edit's details row, then the backfill writes M's original row with a higher rowid. M reads `replyTo` X, preview P2,
  `edited.at` the edit's own `ts`, `approximate: false`. A pre-A reaction redacted live (its `removed = 1` row written
  first), then backfilled (its add row after), reads removed; the same for a sticker.
- `whatsapp-window.test.ts`: the window query equals the old one on the fixture of §3.2 (null chat, interleaved type-14
  placeholders, versions on both sides of `since`), for `read`, a 10-minute since and a page: identical rows, and an
  `EXPLAIN QUERY PLAN` with no correlated subquery (never a wall-time assertion); a `before` page in a fixture group of
  10,000 rows ranks only the rows above its probed lower bound (the plan and a row counter) and still returns `limit`
  rows when versions crowd the range.
  `whatsapp-chats.test.ts`: live reactions (§3.2: changed and removed). Chat keys: a phone-JID row and a `@lid` row
  of one chat give one list row (canonical key), one page holding both, one unread count; marks written on the
  canonical ref apply to both; a card drafted to the `@lid` shows on the phone-JID row (`chatKeyOf`). Key drift
  (`whatsapp-lid-key-drift`): marks, read-through and a search row stored under a `@lid` canonical ref still apply
  after a phone mapping for it appears. In place (`whatsapp-in-place-receipt`): on a fixture ChatStorage, a
  `ZUNREADCOUNT` change (and a -1, marked unread) with no new row, written through a connection held open, fires the
  stat trigger within its interval and adds exactly one `receipt` row; a reaction changed in place adds `reaction`.
- `imessage-chats.test.ts`: tapbacks become chat reactions and are not chat messages, and a tapback is never a chat's
  `last`, while `readImessage` output is unchanged; one `chat_identifier` with an iMessage and an SMS `chat` row gives
  one list row, one unread count, one page with both rows in order, and one `inPlace` fingerprint.
- Details per source (D10, D11, open-questions §3 item 9; `whatsapp-details.test.ts`, `imessage-chats.test.ts`): WhatsApp on a fixture ChatStorage: type 7 gives `link`
  {title, url, thumb}; types 15, 11 and 3 give `kind` from `type` with no `message_details` row; a quoted row `replyTo`
  its parent's read id; with the probe's fallback (no quote column) `replyTo` is null and nothing fails. iMessage on a
  fixture chat.db: `is_sticker` gives `kind:"sticker"`, `is_audio_message` `kind:"voice"`, a `payload_data`
  `LPLinkMetadata` blob `link` {url, title}, `thread_originator_guid` `replyTo` the parent's id.
- `versions` per source: a bridged and a WhatsApp message edited A→B→A give 3 texts oldest first (no distinct
  collapse); an iMessage row with a made-up `message_summary_info` gives its earlier texts; a bridged version's `at`
  is its `editedAt`, also for history a bridge copied from a catch-up long after the edit (`approximate: false`); a
  WhatsApp version row seen within 20 minutes of its original is exact, one seen later (a first full copy, a
  catch-up) is `approximate: true`; a message deleted from memory, or with a cut, gives none.
- Deleted by others (D12): a bridged `m.room.redaction` by the message's sender, a WhatsApp delete-for-everyone (the
  revoke row the probe finds) read back with `deleted: {at}` and the earlier text. An iMessage unsend, on a fixture
  shaped as step 2's probe found the real row (text and `attributedBody` cleared), reads back `deleted: {at}` with
  empty text; `read_message_versions` on it gives only its `ec` edits, none when it was never edited.
- Calls (D6): `bridged-chats.test.ts`, a Meta start and end notice give one `kind:"call"` message with its seconds, also when
  the end lies past the page's edge; a LINE "Missed voice call" gives `missed`; a notice no `callOf` reads stays
  `system`. `whatsapp-chats.test.ts`: a call (a type-59 row with its `phone_calls` details) gives exactly one
  `kind:"call"` line in its page. `host/chat-page.test.ts`: a Phone call from `+33 6 00 00 00 00` lands by `at` in
  the page of the iMessage chat `+33600000000` (contact keys, `callsWith`), an email chat gets none, and paging across
  it with one cursor has no gap or duplicate; a bridged page with two rows in one millisecond pages with no gap or
  duplicate (stream compared as a number). `networks.test.ts`: `telegramCallOf` on made-up notices.
- `bridged-chats.test.ts`, network marks: rows in `room_tags`, `room_account_data` and `push_rules` for his user give
  `network.pinned`, `archived`, `markedUnread` and `mutedUntil: "always"`; none give nulls. Pages and the list leave out
  versions `asReadOf` drops (bridge backfill before a cutover); an export-only chat key is its own read-only row.
- `host/chat-list.test.ts`: merge order, pinned order, archived; `unreadChats` counts every chat past page one,
  skipping muted and archived ones and counting `markedUnread`; `archivedCount`; a merged row's `merged[].unread`
  sums to its `unread` and each `merged[].last` is that member's own newest `{id, at}` (also in
  `read_chat_page {person}`'s `chat.merged`, with each member's `mine`); with no messaging source, `read_chat_list`
  is still registered for his app and answers `chats: []`, `networkReach: []` (case `chat-list-offered-with-no-source`),
  while the other Messaging tools are not offered; and its marks fold as §3.5 says (smallest pin, latest mute, archived only when all are); a
  pinned chat whose last message is 3 years old is first on page one; `before` pages the fold with no gap or duplicate.
  `unread` (§3.5): network count lower, Life read further, an unjoined room with and without his reply. The version
  moves on an in-place unread change, a card asked, a people-stamp change and a network reach change, and not on
  typing; it moves when the archive copies a row while `chat-sync` is stopped (the gateway reads each source's own end
  position); a miss after one WhatsApp arrival re-reads only that chat (a fake reader counts the chats asked); a
  `readInLifeThrough` advance writes `chat-read-through.json` only, moves that chat's `unread`, leaves `chat-marks.json`
  untouched and emits no `marks` event. A muted bridged room counts its unread (`unread_count`). With every messaging
  source turned off, the other Messaging tools are not offered (`isOffered` over enabled sources).
- `host/chat-list.test.ts`, pictures (D15): a group with its own picture gives `{id}`; a group without one gives
  `{stack, more}` from its members' person pictures, at most 3 ids, members with no picture skipped, `more` the rest of
  the members (none when 0); a 1:1 gives the person's picture.
- `host/chat-list.test.ts`, receipts from the list (§4.1): each row's and each `merged[]` entry's `lastIncoming` is its
  newest message from someone else (null in a chat where only he wrote), also when `last` is his own; the same
  entries in `read_chat_page {person}`'s `chat.merged`.
- Sticker format (§4.2), in each reader's test: a PNG, WebP or GIF sticker reads `format: "image"`, a WebM one
  `"video"`, a `.tgs` or `.was` one `"lottie"`.
- `memory/refs.test.ts` (`chat-ref-parses-as-chat`, §9.1): `parseRef("chat:whatsapp|x")` is `{kind: "chat"}`, never
  `conversation`; `lifeLinksOf` tags a card's `life:chat:…` link `chat`.
- `memory/person-pictures.test.ts`: a source's `pictures()` entry with `chat` is written as the same 216 px JPEG under
  its digest id, and the index gains `chats: {"<chat ref>": id}`; a group whose picture is removed loses its entry; a
  source whose read fails for a pass keeps its `chats` entries and files.
- `host/chat-marks.test.ts` (`chat-marks-one-writer`, D8):
  - exactly one of `chats`, `person` or `source`, else refused; `hide` or `unhide` with more than one chat refused;
  - several `chats` in one change are one write: each gets the change (its own `readInLifeThrough`), a refusal of any
    writes nothing, one `seq` raise and one `changed` entry per chat; `pinned: 1` over three chats pins them 1, 2, 3
    in the listed order and moves a chat pinned at 1 before to 4;
  - `pinned` is an order: pinning a third chat at 1 moves the others down, unpinning closes the gap, and the list
    follows that order;
  - `mutedUntil`: a past instant reads as unmuted (and as `notify` unchanged), `"always"` never lapses, `null` unmutes;
  - `hide` past 500 ids in one chat is refused with words, `unhide` removes;
  - a change that would make a 4,001st marked chat is refused ("too many chats marked"), and nothing is written; read
    on open in a 4,001st chat still works (read-through doesn't count);
  - read-through: an advance at or behind the network's read through drops that chat's entry; an advance past it
    keeps it;
  - pin, mute, archive, marked unread, hide and notify each write one `recordOwnerChange` line (`act: "chat-marks"`,
    `allowedBy` naming the app's OAuth client: a fake Claude connector's pin reads as that app's, not his phone's) and
    the file whole; a read-through advance and an unhide write no line;
  - each write raises `seq` and appends its scope to `changed` (at most 200 kept);
  - `person` with any field but `notify` is refused ("Marks are per chat");
  - two concurrent changes both land (`oneAtATimeAcross`).
- `host/network-reach.test.ts`, network reach (D18): over faked `integrationHealthOf` answers, `working` and `connecting` are
  `ok` (as `messaging-status.ts` reads them, one `isIntegrationWorking`), `waiting_on_user` is `signed_out` with its `why`,
  `broken`/`off` are `down`; facts with `read.ok` and `bridgeDown` give `down` with `reads: true`; no row yet answers `ok`; a state change
  writes one `network_reach` row. `scripts/source-names.test.ts` finds no source name in `host/chat-*.ts`.
- `host/chat-sync.test.ts`:
  - in place: on fixture copies of chat.db and ChatStorage, an in-place change of `date_read` (or `ZMESSAGESTATUS`, or
    `ZUNREADCOUNT`) adds one `receipt` row with the new `readThrough`; a `date_edited` change adds `edit` and the
    search index then finds the new text, not the old; a `date_retracted` change adds `delete`; an unchanged pass adds
    none; a chat with no stored fingerprint adds none;
  - portal joins (`portal-joins-wait-for-proof`): with no `portal-joins.json`, with `passedAt` null, or with `failedWhy`
    set, a pass over a made-up homeserver with 3 invited portals calls no join (the fake records none), and
    `bridgeConfigOf` adds no double-puppet secret; `join-proof <room>` joins only that room; after `--pass` each invited
    portal is joined once, a second pass joins none, and `bridgeConfigOf` adds the secret to LinkedIn's config only;
    `double-puppet messenger` adds Messenger's, `--remove messenger` takes it out again; a card's send into an
    unjoined room joins that one room through `joinRoom` whatever the gate says, and no other path calls `/join/`;
  - rooms to chats: a `/sync` answer naming a LINE portal room, a WhatsApp portal room and an unknown room asks every
    descriptor's `chatOfRoom`, gives the LINE chat ref and the WhatsApp JID ref, and ignores the unknown one;
  - restart: `next_batch` is stored after each answer and the next start's first `/sync` passes it (no initial sync);
  - timers: a network reach read that takes 10 s (fake) and a search-index first build of 20,000 rows don't delay a
    typing event from a `/sync` answer arriving meanwhile (written within 1 s, fake clock);
  - typing: a fake `/sync` answer with `m.typing` [ghost of Mai] in a joined room adds one `typing` row and one
    `changes` row with `typing: ["Mai"]`; his own user is never listed; an empty `m.typing` gives `typing: []`; with no
    renewal, 15 s later (fake clock) it gives `typing: []` by itself;
  - a WhatsApp portal room's typing names the chat by its JID ref;
  - two copy asks for one source before the archive reads give one copy of that store, none lost; asks for two
    sources copy each once.
  - iMessage stat trigger (`imessage-stat-trigger`): on a fixture chat.db held open by a writer connection, a new row
    committed to its WAL runs `changed` within the stat interval (a watch alone would not hear it).
- `host/supervised.test.ts`: `chat-sync` is supervised on the Mac, never on Windows.
- `host/event-poll.test.ts` (`chat-changed-wakes-on-stamp`): `chat.changed` wakes on any of its three files, never on
  the `-wal`; a commit from a held-open WAL connection followed by the stamp wakes the held poll in under 1 s; every
  agent event's poll is unchanged.
- `host/export.test.ts`: a stage leaves out `chat-search.sqlite`, `chat-changes.sqlite`, `chat-changes.stamp` and
  `chat-files/`, and keeps `chat-marks.json`, `chat-read-through.json` and `portal-joins.json`.
- `host/chat-changes.test.ts` (`chat-changed-survives-restart`): a cursor before a restart gets the rows after it; a
  cursor older than the kept rows, or past a rebuilt file, gets one `reread`; marks and card changes arrive through
  their own cursor parts; a cursor whose `marks` part is older than the oldest of the 200 kept `changed` entries gets
  one `reread`; an agent's token is refused.
- `host/bridges.test.ts` (`double-puppet-gate-closes`): `bridgeConfigOf` with the gate passed and the network listed
  sets the secret under `life.local`, keeps `example.com`, sets both `*_only_on_create` flags false, keeps every other
  key and the catch-up keys, and is idempotent; with the gate not passed (or the network not listed) on a fresh config
  it equals today's `withCatchUp` output; **a pass followed by a fail** (and, separately, a pass followed by deleting
  `portal-joins.json`, and LinkedIn removed from `doublePuppet`) returns that config to its pre-pass keys exactly, and
  with no network listed the registration is removed through `setRegistration(path, false)`; with only LinkedIn listed
  every other bridge's config is unchanged; the registration's `sender_localpart` is unique among the homeserver's
  registrations; the registration, every bridge config written and each dated copy are mode 0600, and the
  registration's path is in `SECRETS`.
- `sources/bridges/bridged.test.ts` addition (`owner-sender-mapped`): a message from `@owner:life.local` in a LINE room is
  stored with his LINE ghost's id as `sender`, as before double puppeting.
- `memory/chat-search-index.test.ts` (D28):
  - the first build fills from each source's `changed` cursor and stores the cursors; a new message advances its
    source's cursor and adds only its row; at rest a pass reads 0 rows;
  - an edit re-indexes its id: the old text no longer matches, the new one does, one row per id;
  - routing: a Thai-only row is in both tables, a Latin row only in `hits`; a Thai query reads `hits_thai`, a Latin one
    `hits`; a mixed Thai and Latin message is found by either; a 3-character Thai substring finds by trigram, a
    2-character Thai query finds by the `like` fallback;
  - order: newest first; `earlier` pages 30 at a time with no gap or duplicate, also when a newer message lands between
    pages;
  - deletions: a deletion made after indexing re-indexes its ref on the next pass and runs `optimize`; before that
    pass a read drops the hit;
  - the index module imports nothing from `host/` and reads no chat marks;
  - a source turned off loses its rows and cursor on the next pass;
  - the first build runs in slices, its cursor stored after each, and resumes where it stopped;
  - query quoting (`chat-search-query-quoted`): `q` holding `"`, `-`, `*`, `:`, parentheses or `NEAR` answers hits or
    none, never an FTS5 error;
  - a hit whose message is gone from the source's store (an iMessage row deleted in Messages.app, fake) or whose text
    changed is dropped at answer;
  - `chats` are at most 5 name matches;
  - a message whose text holds `<mark>` and `\u0002` reads back with only Life's `\u0002…\u0003` spans.
- `messaging-his-only` (`host/http/tools/messaging-tools.test.ts`): every Messaging tool refuses an agent's token and
  serves a non-agent app client that is no paired phone (S1 as written); `chat.changed` never reaches an agent's poll;
  `/chat-files` refuses an agent's token through the shared `isHis`. `search_chat_messages` never answers his hidden
  messages (dropped at read).
- `host/http/chat-files-routes.test.ts` (`chat-files-forms-and-gone`, §4.4, D10), on fixture files (a JPEG, an ogg and
  a caf voice note, a `.tgs`, a `.was`, a WebM sticker):
  - `thumb` is a JPEG at most 512 px on its long side, made by `toJpeg`; `full` is the stored bytes unchanged;
  - `playable` turns the ogg and the caf into AAC m4a and the WebM into an mp4 loop; `lottie` gives the `.tgs` and
    `.was` as Lottie JSON; with ffmpeg failing (a fake that exits non-zero) or a Lottie that doesn't parse, the thread
    answer's `sticker.alt` is the fallback and the route answers 404, never a 500;
  - a token for a link-preview image and a sticker each serve their file; a file's token still names its file after a
    sibling file before it is deleted on its own; an input past 100 MB is refused without running ffmpeg;
  - a token survives a fresh route instance (a gateway restart) with no stored state;
  - a message deleted from memory makes its token a 404, as do a file deleted on its own and a file gone from disk;
  - an iMessage `ChatFile` with `present: false` is a 410 with `{"reason": "On iCloud, not on this Mac"}`, while one
    with `present: true` and no file at its path is a 404;
  - a token not issued by Life (one flipped byte, a path such as `cf_../../etc`, a token sealed under the push-id key)
    is a 404, and no answer's body or header holds a Mac path;
  - the cache: a second `thumb` of the same file reads `derived/chat-files/` and runs no converter; with the cap set
    low for the test, writing past it evicts the least recently served file first, and the folder stays under the cap;
  - untrusted files: a `.tgs` that gunzips past 10 MB, a `.was` past 20 entries or 10 MB, and a `.was` with an entry
    named `../../x` each answer 404 with the alt fallback and write nothing outside the cache; a fake ffmpeg that runs
    past 30 s is killed and answers 404; an output past 50 MB is refused.
- Readers bound `m.at` or a `(chat, …)` index, **in the gate**: `sources/messaging-query-plans.test.ts` runs
  `EXPLAIN QUERY PLAN` on each reader's queries (list, page, `changed`, `inPlace`, the WhatsApp window) over the
  fixture stores and fails on a `SCAN` of `messages`, `reactions`, `stickers` or `message_details` without an index.
  `scripts/bench-messaging.ts` (his data, not in the gate) also fails on one.

**Regression cases.** `scripts/cases-check.ts` fails the gate for a case whose test is not under `apps/server/src/`
(or Kit's tests), whose `audit` file is missing from the data repo, or which has no `evidence`. A case is kept only
for a bug A fixes, with a test that fails before the fix and a real write-up to cite. The builder writes that one dated
audit (`docs/audits/2026-12-08-messaging-reads.md` in the data repo, no personal text) with the evidence (the 51 s scan
in `open-questions.md`; the churn's cause if step 2 finds it) and runs `cases-check` on the case files. **The case
files go into the data repo only after A merges**, never before (`docs/operations.md`: a case committed early names a
test no other branch has, and fails every other branch's gate). A's `## Debt plan` names them; the builder adds them
right after the merge and runs `cases-check` once.

| Case | Bug fixed | Test |
|---|---|---|
| `whatsapp-churned-row-reads-fast` | today's WhatsApp read takes 51 s over the churned row (correlated subquery) | `sources/whatsapp/whatsapp-window.test.ts`: identical rows to the old query, and a query plan with no correlated subquery; never wall time |
| `whatsapp-null-chat-copied-once` | only if step 2 finds the copier's cause: the null-chat row copied 13,059 times | `sources/whatsapp/whatsapp-details.test.ts`: two passes over a fixture null-chat row add one row |

`memory-reads-unchanged` and `imessage-tapback-is-chat-reaction` guard invariants and fix no bug (no test fails before
A), so they are **plain named tests**, not cases: `sources/tests/memory-reads-unchanged.test.ts` and
`sources/imessage/imessage-chats.test.ts`. Every other test above is a plain test too. A's `## Debt plan` ends with
`Regression case: whatsapp-churned-row-reads-fast` (plus `whatsapp-null-chat-copied-once` when step 2 found it).

**Measurement:**

- `bench-messaging.ts` against §3.1 (tripled history), including the all-time fold, the 1 to 2 character Thai fallback,
  the `inPlace` passes, and the WhatsApp window query for a 10-minute since, a 7-day read, a page and the churned row.
- `/sync` typing latency on one room; copy-ask arrival latency per source; iMessage and WhatsApp in-place receipt
  latency through the stat triggers; a one-chat list miss on WhatsApp; a 30-hit search with each hit checked.
- Search index first-build time and size.
- `chat-sync` CPU over 1 hour.
- No unit ids change: `read` and `incoming` output diffed on a copy of his archive before and after the backfills
  (step 2's baseline).

### PR B: Mac acts (depends on A)

**Order:**

0. **Gates before code.** (a) D31: none of these three is in `decisions.md`, and each is a new outward act beside a
   card's draft (`AGENTS.md` "Never: add a send beside a card's draft"): editing his sent text (`replacesMessage`),
   unsending any of his own messages for everyone (`act_in_chat unsend`), and the iMessage automation test's
   messages (`proveAutomation`). Each is built only if the Gemini plan review approved **it by name**; the PR body
   has one line per item, "approved: <the review's words>" or "parked". A parked item ships nothing of it (no
   `replacesMessage` field, no `unsend` act, Undo as today, no `proveAutomation` sends; with the test parked, iMessage
   automation stays unproven and its `TAKES` stay text and files). The debt verdict checks that S3, S4 and S14 cite
   that approval for each built item and **say nothing about a parked one**; the morning mail lists each built one
   for his veto and each parked one for his yes. (b) L1a settles the `imessage-cli` path (§5.7). (c) The
   `agentQuestionsNow` bench (§5.1), over 10 years of synthetic typed cards **with their `send-started` and
   remainder lines** (about 5 lines a typed send); past 100 ms, the settled-ids index is built in step 3.
1. **Pure moves, before any file passes 800 lines** (`scripts/imports.test.ts:61-70`'s guard):
   `memory/draft-send.ts` (785) into `draft-send.ts` and `draft-send-parts.ts`; `memory/decisions/agent-questions.ts`
   (678, gaining the `typed` flag, the one-append silent delivery and the narrowed preemption) moves the answer path
   (`answerAgentQuestion`, its Send path and preemption included, and its other acts) into `memory/decisions/answer-agent-question.ts`;
   `host/watch.ts` (787, gaining the `draft-files/` sweep and `style-refresh`) moves its job table into
   `host/watch-jobs.ts`, so each new job is one import and one row. Each move is its own commit, with no change.
2. Draft fields, `bubblesOf`, `draftProblemOf`, `resolveDraft` (forwards); `host/draft-files.ts` (uploads resolved in
   host as `{upload, name, type}`, `draft-files/<digest>/<name>`, its sweep keeping files under 1 h old).
3. Typed card: the `phone` claim (`host/http/oauth.ts`: `phone` on the stored client, set by `spendPairing` for a
   proved pairing on new and known clients, re-read in `tokens()` on every exchange and refresh; `mcp-tool.ts`
   `Caller.isHisPhone`; `read_chat_list.owner.sendsFromHere`); the connector-only `typed` part, the door's `omit` and
   its `askCard` refusal, `Caller` threaded through `WriteCaller.askCard` into `askCardAtConnector`
   (`shared-write.ts`, `decision-tools.ts`), `answer_decision` on `origin: typed` cards gated on `isHisPhone`,
   `typedRequestOf(typed, now)` with one `now` into `requestDecision`'s existing parameter, a plain "Don't send"; the
   `typed` flag; silent delivery in the same append as the ask (`agent-questions.ts`); `agentQuestionsNow` leaving
   typed cards out unless `withTyped` (§5.1 check 2, with the test over the keepers); the folded `chatKeyOf`
   (`draft-contest.ts`) for the contest, the withdrawal, `ownIdsOf` and the queue; the contest (`heldChatOf`: typed
   cards asked past it, the holder rule keyed on `origin: typed`, open typed cards and sending reactions and edits
   hold nothing); the existing Send withdrawal narrowed to new-message drafts, recording the shared "he answered
   himself" `take` only when the preempting card is typed; `sinceOf` over the `{at, id, sameSecond}` cursor from
   `since`, `seenUpTo` or the blocking second (`SendFailed.wrote.id` and `sameSecond`), `ownIdsOf` (`eventIdsOf`
   mapped by `messageIdOf`), `isReaction` on iMessage tapback rows from the one predicate and its skip in
   `wroteSince` (`imessage.ts`, `imessage-chats.ts`, `records/source.ts`, `draft-send.ts`, `answered-himself.ts`);
   one send per chat (`oneAtATimePer` in `core/lock.ts`, the `send-started` line, the wait timed from the running
   send's own limit, `queued` progress, in `decision-send.ts`, `agent-question-state.ts` and
   `host/answer-result.ts`); the CLI's refusal of chat Sends and typed cards (`host/command.ts`).
4. The bubble loop (`draft-send-parts.ts`: per-bubble txn, the `freshen` probe and gap, progress, `sendLimitMs` by
   bubbles), the stop's outcome and remainder card (`decision-send.ts`: `origin` copied, `fromSuggestion` dropped, its
   deadline rule, `since` the stopping second); `hand-edit.ts` widened, its copy keeping `at` and gaining
   `since: sinceOf(d)`; `sendLimitMs`'s gaps at the probe's cap.
5. `SendPath.edit`, `unreact`, `markRead`, `typing`; `unsend` widened behind `unsendLine` (iMessage's own, 2 min);
   widened `RoomFeatures`/`ChatTakes`; the iMessage react and reply routes returning their row's guid;
   `takes(chat).typing/readReceipts` from a synchronous homeserver membership read, benched on the list;
   `unsendDraft` refusing Undo on reaction and edit cards; `host/chat-acts.ts` and `act_in_chat`, every act his
   phone only (`read` advancing `readInLifeThrough` in the same call); the `messaging` part of `core/settings.ts`
   (phone only); `imports.test.ts` pins.
6. iMessage automation: the one `imessage-cli` path L1a chose, `messages-app.ts` `proveAutomation` (on his tap only,
   in his note-to-self chat found from his `truth/` handles, clipboard restored, every row carrying the fixed text,
   test messages unsent, each row's id recorded in `testRows`; `isLifeOutput` gains `id` and matches them), every
   `imessage-cli` act refused while Messages is frontmost, `readImessageTyping`, Mac setup step
   (`SetupSteps.swift`, `SetupSources.swift`) and the access card after an OS change; iMessage typing in
   `host/chat-sync.ts` through `readImessageTyping` (§4.7 step 6).
7. Languages: `records/truth.ts` (`languages`, the parse-only fold of `language`), `change-directory-entry.ts:80,397`
   and the tool description, readers (`naming-context.ts:579` included), `memory/languages.ts` (`languageCodeOf`).
   `ownerLanguages()` undefined means nothing is translated; `read_chat_list.owner.languages` nullable. No
   `host/migrate.ts` step. The 19 truth writes are step 15, after B runs in Life.app (§6.1). A `debt` issue names the
   parse-only fold, closed by D.
8. Styles: `styleForChat` (pure read; chat style for groups and unpaged 1:1s; mail style for unpaged recipients;
   `chatStyleSampleOf`, `MIN_HIS_MESSAGES`), `prompts/memory-chat-style.v1.md`, `host/style-refresh.ts` (the one
   maker: wants first, on each append, made and written under `locked`, the wants file rewritten under the appenders'
   `oneAtATimeAcross`, event refresh from the `chat-changes.sqlite` cursor), `style-wants.jsonl`, the
   style-digest refusal by the `typed` flag with "being made" (`decision-request.ts` and its `ask/draft` page,
   `read_chats`, `read_matter`, `read_people_and_organizations`), `sentDraftsOf` per bubble.
9. `host/quick-suggestions.ts` with `prompts/messaging-quick-suggestions.v1.md` through `begin`/`step.ask`, waiting
   up to 60 s for the maker's style; in the `chat-sync` process: the arrival debounce (`isChatWatchedByAgent`, `max(45 s, settle +
   15 s)` and its re-check), the after-block timer (watching `DECISIONS`), `suggestion-pushes.json` and its removals;
   `translate_text` with `prompts/messaging-translate.v1.md` through `begin`, also waiting for the maker's style;
   `scripts/prompts-doc.ts`. The `askOnce` pin is unchanged.
10. Voice server `words` plus `read_voice_note_words`.
11. Pushes: `core/push.ts` `chat.suggestions_ready`, `apns-request.ts`; the marks read, the `off` filter and `quiet` →
    passive in `pushNew` (both card paths), the pure `pushLevelOf`; the suggestion push and its `decisions.removed`
    from `chat-sync`; no suggestion push while he sleeps.
12. `chatOpenOf`/`appOpenUrl` beside `chatLinkOf` (unchanged); `fetch("chat:…")` on the agents' `read_chats` view.
13. `PHONE_SETTINGS` (`messaging_rows`; `face_id_before_send` unchanged, §8.3); the `read_chat_list` and `read_chat_page`
    zod records gain B's fields (§4, "Fields that arrive with PR B") and their wire fixtures are re-recorded (#2640).
    Fixtures are also written, each by the server test named, for every new answer D decodes: `read_quick_suggestions`
    (`ready` with `chat` and `recent`, `none`, `gone`; `quick-suggestions.test.ts`), `translate_text` and
    `read_voice_note_words` (`messaging-tools.test.ts`), `act_in_chat` (done, skipped, unsure, refused;
    `chat-acts.test.ts`), the typed card's `request_decision` answer, the `answer_decision` result with
    `{kind: "edited", ref}`, and a stopped bubble run's result with `stopped: {sent: 1, of: 3, remainder: "dec_…", why}`
    (`decision-tools.test.ts`), the `decisions.removed` payload with a suggestion pushId,
    and `language-rule.json` (`languages.test.ts`, §6.2). All are written to `fixtures/wire/life/` (checked
    in this tree); D's Kit decode tests, under `apps/ios/Kit/Tests/LifeConnectorTests/`, read each. (Every
    `ios/…` path in this spec, §8, §9 and B's included, is `apps/ios/…`, per the note at the top.)
14. Docs: S3 to S10, S12 (rewritten to the `phone` claim), S14, acts-and-sends, AGENTS.md (send-guard pointer,
    invariant, strict paths), tasks.md, memory.md (both new `sendOnAnswer` writes, the `send-started` line and the
    remainder's `asked` line, and no new withdrawn reason), one-way.md (the switches line), derived.md, SCHEMA.md
    (`SourceEvent.isReaction`, the cursor, `since`), models rule, glossary B lines.
15. **After merge, once Life.app runs B:** the 19 truth writes from the live checkout, quoting his 8 Dec words
    verbatim (§6.1), then `bun life validate`; the morning mail says they were made, or, only if his words were not
    found, asks for them. Then the morning mail's first wait: pair his phone again (§5.1, §13).

**B's debt plan names, beside its debt:** the parse-only `language` fold (§6.1, until step 15; its `debt` issue, closed
by D); `isLifeOutput`'s match on the test's recorded ids and `SourceEvent.isReaction` on tapback rows (memory reads
change forward-only, nothing re-processed); `wroteSince`'s cursor rule, which now also blocks an agent card on a
message in its ask's second (`readySend`, `withdrawDraftsAnsweredInChat`, `arrival-route.ts`); the agent packet's new
desk read of styles; `answer_decision`'s two `edit` shapes (the string and `{bubbles}`) kept side by side from B until
D, which moves the Life thread's hand edit to `{bubbles}` and deletes the string form on both sides
(`decision-tools.ts:150`, Kit `AnswerRequest.editing(_:to:)`; §5.2, PR D's plan), so the verdict reads it as planned.

**Regression cases: none of B's are `cases-check` case files.** `scripts/cases-check.ts` (`:18-23`, `:72-73`) fails a
case whose `audit` file is missing from the data repo or which has no `evidence`, and a case file is kept only where a
real write-up exists (PR A's rule). B is a feature: every id listed below is a **plain named test** (the test's name
carries the id, so a reviewer finds it), no case file is written, and B's `## Debt plan` ends `Regression case: none:
feature`. The one exception would be a bug with a dated audit in the data repo's `docs/audits/`; B's builder checks
for one on the `deliveryOf` push gap (§5.1 check 2) and, only if it exists, adds that one case file citing it. Every
"Case `<id>`" in §5 to §9 for B means such a named test.

**Tests:** as each regression case below, plus:

- edit refused past `edit_max_age`;
- unsend needs `confirmed` and `fromMe`;
- iMessage `TAKES` false until proven;
- `matrix-send` on a fake homeserver: `edit` sends one `m.replace` on his event and resolves on its archived version;
  `unreact` redacts only his own unremoved reaction of that key; `markRead` posts his receipt; `typing` puts his
  typing; each throws `not done:` for a WhatsApp chat with no portal;
- `messages-app.test.ts` with a fake runner: a reaction part runs `imessage-cli react`, a reply part `reply`, text and
  files osascript; an act absent from `imessage-automation.json` never runs the CLI and the card is refused at ask;
- `imports.test.ts`: the callers of `edit`, `unreact`, `markRead`, `typing` and `unsend` (§5.5);
- a suggestion builder without a style fails to compile or run;
- an agent's mail draft without the recipient's `styleDigest` is refused, and with `"none"` for a recipient with no
  style it is asked (§7.3);
- `pushLevelOf` precedence;
- forward (D11), `resolveDraft` with `forwards`: the source message's text and files are copied and stamped at ask, so
  a later edit of the source leaves the card unchanged; a source edited between the preview and the ask (its digest
  no longer the phone's) is refused "Not asked: that message changed since you previewed it" (case
  `forward-copies-at-ask`); a WhatsApp message forwards into a LINE chat; a forward with
  files into a chat whose `takes.file` is false is refused with words, and a text-only one is asked; a source message
  deleted from memory is refused through `deletedReadOf` ("Not asked: that message was deleted"), as is one no reader
  finds; `forwards` on a card that is not typed is refused (Forward is a typed card, §5.5);
- iMessage typing receive: with no `imessage-automation.json`, or one without `typing` in `acts`, no `watch` lease, or
  Messages frontmost, the fake runner records no `activity-status`; with all three, at most one call per 5 s, its
  result emits `chat.changed` `typing`, and the calls stop once the 60 s lease lapses;
- `takes.typing` and `takes.readReceipts` are false for a bridged room his account hasn't joined (§4.7);
- typed cards and the phone (§5.1, §5.2): a part's id is on its `Send` line before
  its `confirmed` step is reported (`onStep` progress carries it), and N's outcome line, with every confirmed id in
  `eventId`/`moreEventIds`, is written before card N+1's send runs ("One send per chat"), so N+1 answered right after
  N's last `confirmed` waits for that line and is not refused "wrote since" by N's echo; a new-message typed card
  without `seenUpTo` is refused; `typedRequestOf`'s card passes `Ask` with a ticking fake clock;
  `bubbles`, `replacesMessage` and `forwards` on an agent's card are refused until D deletes the constant (no joined
  `text` is written for any build); `answer_decision {edit: {bubbles: […]}}` changing 3 bubbles makes one
  withdrawn line and one copy, sets each changed bubble's `translation`, and returns the copy's ref;
- who may ask a typed card (§5.1): the `typed` part from the door's main session (its input has no such field, and a
  forced one is refused), from a paired agent's token, from a plain app on his token without the `phone` claim, and a
  plain request naming `origin` are each refused; a token from a Mac-link-proved pairing asks it; a card the main
  session asks as `OWNER_ASKER` without it must carry `styleDigest`; every `agentQuestionsNow(…, {withTyped: true})` caller is one of
  §5.1's keepers, and a default reader (Ask Life's prompt, `read_thread`, the push) sees no typed card;
- the contest (§5.1): card N+1 asked while N's `send` line is not yet written is asked (no "already asks a draft"
  throw) and its send starts only after N's outcome line; a typed text asked right after a typed reaction the same; an
  agent's bubble loop running when he answers a typed card finishes, then his card sends, neither withdrawn nor blocked
  by the other's messages; an open typed card does not make an agent's ask wait, nor stop §7.2's pre-check; another
  asker's second card into a held chat still throws as today;
- `wroteSince` with `ownIds` leaves out exactly those ids, given raw iMessage guids and raw Matrix `$event`s on the
  send line and read-format ids from the archive; `arrival-route.ts`'s call, without them, still sees his own sent
  message as an arrival he answered (unchanged behaviour); an agent card's send is blocked by a message in the same
  second as its ask; a tapback from Mai never blocks a send on iMessage, as a bridged reaction never does;
- one send per chat: a queued card waits out the running send's own `send-started.at + sendLimitMs + ACT_GRACE`,
  including a 10-file iMessage send and a 10-file Matrix send, and sends after it; a card behind a send past its own
  limit writes `not sent:` and sends nothing; a queued card with no `send-started` line never reads "may have gone";
  it reports `queued` progress every 10 s; an `@lid` card and a phone-JID card share one queue; `bun life
  answer-decision` refuses a chat Send and any typed card;
- bubbles (§5.2): bubble `i` goes with txn `<id>.b<i>` (`<id>.v<n>.b<i>` after a voided answer) and a fake homeserver
  that dedupes txns still gets n events; `sendLimitMs` of a 3-bubble draft is three `limitMs` plus 3 s (two probe
  caps); a stop after 2
  of 3 writes one `may have gone: 2 of its 3 parts…` line with both ids in `eventId`/`moreEventIds` (the card stays answered) and one
  remainder card holding bubble 3 as `text`, `at` the stop instant and `since` the stopping second; answering the
  remainder sends only bubble 3 and is not blocked by the message that stopped the loop, nor by another message
  stamped in that same second (second-precision fake); a next bubble that may have gone makes no remainder; the stopped
  card's `answer_decision` result carries `stopped: {sent: 2, of: 3, remainder: <the remainder's ref>, why}` (null
  `remainder` in the may-have-gone case), and `read_chat_page`'s `draft` shows the remainder with `remainderOf` and
  `notSent`;
- files (§5.4): an `{upload, name, type}` is resolved by host to `draft-files/<digest>/<name>` before `requestDecision` (no
  `desk-store` import under `memory/`, fallow); a hand-edit copy and a remainder keep a file the sweep would otherwise
  remove; a file no card names and older than 1 h is removed by the next sweep, and one copied a minute ago is kept;
  the stamped file keeps its name and mime;
- styles' writer (§7.3): `styleForChat`, `read_chats` and the refusal never write under
  `memory/communication-styles/` (a test over a read-only folder); a missing style with no writing reads `"none"`; one
  with writing appends one want and reads "being made"; `host/style-refresh.ts` makes it under `locked`, and with the
  lock held (fake) makes nothing until it frees, then makes it once; wants appended from the gateway, `chat-sync` and
  the desk at once make one call; an append during the wants file's rewrite is kept; a target with fewer than 5 of
  his messages reads `"none"` and makes no call; a group's style reads `chatStyleSampleOf`; a mail recipient with writing and no page gets `mail-<sha8>.json`; the refusal's words
  name `read_chats` and never the digest; one style-refresh pass at 10 years of synthetic history reads only the
  changed chats' rows (counted);
- teaching: a translated typed card's text is not in the sample; a picked suggestion's unchanged bubble is left out by
  its stamped digest even after `derived/quick-suggestions/` is deleted; an untouched agent card's bubbles are each
  left out; a typed ask whose `fromSuggestion` file is gone is refused, never stamped from the phone's bubbles;
- model calls: `quick-suggestions`, `translate_text` and the chat style each record a `begin` run (their spend in
  `read_spending`), and `imports.test.ts`'s `askOnce` list is unchanged;
- `change_setting {messaging}` and `act_in_chat` from the main session's door, and from a plain app on his token
  without the `phone` claim, are refused; from the phone's token taken; `act_in_chat read` with the switch off moves
  `readInLifeThrough` in that one call; `act_in_chat unsend` past `unsendLine`'s window answers `Not deleted: …`;
  `change_setting {phone: {face_id_before_send: "off"}}` from the main session says it waits for his Face ID; `act_in_chat`
  typing records its on and off changes in the action log, never a renewal;
- reaction cards (§5.1, §5.5): a typed `reaction` card in a chat with an open agent card leaves that card open and
  unwithdrawn, is sent although a message arrived after `seenUpTo`, is delivered silent (no push, not in his inbox),
  and a second open typed text card in that chat is still withdrawn by the next typed text card, with today's reason;
  the same on iMessage, where his tapback and unreact rows withdraw nothing within 30 s
  (`withdrawDraftsAnsweredInChat`) and record no `take`;
- iMessage automation's rows: `isLifeOutput` matches the test's message, tapback, un-tapback, reply and edit rows by
  the ids in `testRows`, and no other row, his own message saying `Life automation check` included;
- pushes: with the memory lock held (fake), `pushNewAgentQuestions` → `pushNew` pushes nothing for a card into an `off`
  chat and a passive push for a `quiet` one;
- styles (D39), `memory/communication-styles.test.ts` with a fake model:
  - `styleForChat` on a group gives the chat style (`chat-<sha8>.json`) even when every member has a person style; on
    a 1:1 the person's;
  - a missing style is made by `host/style-refresh.ts` with one model call from its want, a second want for it makes
    none, and two concurrent wants make one; a suggestion with no style and writing makes it first and is built with
    it;
  - refresh: two typed sends in a chat 5 min apart make one refresh 10 min after the last; a hand edit the same; the
    30th new message in the chat makes one, 10 min after it; a second trigger the same day makes none; a 21st refresh in an hour waits for
    the next hour;
  - teaching: the refresh's sample holds typed card text and a hand-edited draft's final text, and never an untouched
    agent draft's text or a typed card whose bubbles equal its `fromSuggestion`'s; the same card with one bubble
    changed is in the sample;
- quick suggestions (D25), `host/quick-suggestions.test.ts` with a fake model and clock:
  - the pre-check, one row per condition: newest message his, a later `fromMe`, the chat muted or archived in Life, a
    group message that neither names him, replies to him nor asks, a message 15 days old, an open card: each gives
    `{state: "none"}` and no model call; all holding gives one call;
  - arrival: three incoming messages 20 s apart make one call `max(45 s, wakeSettleSeconds + 15 s)` after the last;
    `notify: off` or muted makes none; an agent card holding the chat makes none; a chat a matter or standing wait
    watches makes none; an agent woken for the chat at 60 s (`arrival.confirmed` or `matter.woke`) makes none at 75 s;
    one woken before the first arrival's 2-minute window makes one; `needed: false` sends no push; while `ownerMomentNow` says he sleeps, no
    push; files older than 14 days are swept;
  - after a block (§5.3), the server's own timer: with no agent holding the chat, one call at once; an agent card
    blocked by the newest message with no `revises` within 2 min makes one call at 2 min and one
    `chat.suggestions_ready` push (per `notify`), with no phone read and no page open; one with a `revises` at
    1 min 59 s makes none;
  - `read_quick_suggestions {pushId}` answers `chat` and `recent` (3 messages) on `ready`, and still names the chat on
    `none` and `gone`; an agent's token is refused;
  - removal (§4.7), all in the `chat-sync` process: a suggestion push followed by a newer incoming message, or his own
    reply, sends its pushId once in a `decisions.removed` push; a pushId with no newer message sends none; two
    concurrent writes of `suggestion-pushes.json` (two passes, `oneAtATimeAcross`) both land;
  - the same `(chat, newestId, styleDigest, promptVersion)` is never paid twice.
- out-links (D3): `sources/shared/networks.test.ts`, every case listed in §9.2 "Tested in PR B"; `chatLinkOf`'s outputs
  unchanged; `fetch("chat:…")` resolving to the agents' view, and on an agent's token holding no Messaging-only field;
- languages: `changeDirectoryEntry` with `languages` writes the list and drops `language`, never writes `language`;
  an old `language: x` entry parses as `languages: [x]`; `languageCodeOf` has a code for every memory-language name;
  with his entry `[en, fr]` a French message from a contact is not translated, English neither, Thai is; with no value
  nothing is; a one-language person's page text, hash and naming-brief line are unchanged;
- the `phone` claim (§5.1): a refresh of a claimed client's token keeps `phone`; a client stored before B gets it only
  by a Mac-link-proved re-pair; `read_chat_list.owner.sendsFromHere` is false on a token without it; every
  `act_in_chat` act and `answer_decision` (Send and `edit`) on a typed card from a plain app on his token is refused;
- Undo on a sent reaction card and on a sent edit card is refused with words, and nothing is redacted;
- `isChatWatchedByAgent` goes through `matcherOf` (a filter `matcherOf` matches is watched; no second matcher in
  `desk-store/`);
- iMessage automation: every `imessage-cli` act while Messages is frontmost (fake) is refused before hand-over and the
  fake runner records no call;
- voice-note words (D27):
  - `voice-server-contract.test.ts`: the `POST /voice-notes/transcript` answer holds `words`, the contract's
    `TimedWords`: one `[start, end, length]` triple per word, starts rising, lengths summing to `text`'s UTF-16 count,
    and matches `openapi.json` (so Kit `Wire`'s `ranges(in:)` accepts it);
  - `routes/voice-notes.test.ts`: a second ask with the same key answers from the stored hearing, and the fake Scribe
    records one call in all; a stored hearing without word times is re-heard once, then served;
  - `read_voice_note_words` (`messaging-tools.ts`): an agent's token is refused `NOT_HIS`; a message deleted from
    memory gives no text and no words and calls no voice server (the fake records none); a known note gives the
    voice server's `text` and `words` unchanged.

**Named tests** (plain tests, no case files: `Regression case: none: feature`, above; overlaps merged: `typed-card-replaces-agent-draft` into `typed-preempts-at-answer`;
`typed-try-again-after-block` into `typed-send-after-thread-moved`; `chat-draft-carries-style`, `group-gets-chat-style`,
`chat-style-for-unpaged-one-to-one` and `style-made-once-on-demand` into `drafts-always-styled`; each id pins one
behaviour and one test names it):

- `typed-card-never-pushes`
- `typed-card-only-from-his-app`
- `typed-card-meets-sending-agent-card`
- `typed-n-plus-one-during-send`
- `multi-bubble-remainder-never-resends`
- `styles-written-only-under-lock`
- `fetch-chat-is-agents-view`
- `imessage-automation-test-only-on-tap`
- `face-id-turn-down-confirms`
- `typed-send-after-thread-moved`
- `typed-multisend-not-self-blocked`
- `reaction-keeps-agent-draft`
- `multi-bubble-stops-on-new-message`
- `hand-edit-keeps-files`
- `mail-draft-carries-style`
- `imessage-draft-routes-by-part`
- `send-path-acts-contract`
- `drafts-always-styled`
- `chat-signals-off-by-default`
- `unsend-only-his-own`
- `imessage-automation-unproven`
- `person-languages-list`
- `draft-ready-off-for-muted-chat`
- `forward-copies-at-ask`
- `imessage-typing-gated`
- `style-refresh-on-events`
- `style-learns-his-words-only`
- `suggestions-only-when-needed`
- `fresh-draft-after-block`
- `stale-suggestion-push-removed`
- `hand-edit-one-call`
- `typed-preempts-at-answer`
- `messaging-switches-off-the-door`
- `chat-open-link-exact-or-root`
- `voice-note-words-timed`

**Prompt cases** (`bun scripts/eval.ts`), 3 each, with outcomes stated in the PR:

- quick suggestions: French 1:1, Thai 1:1, group, plus a `needed: false` acknowledgment;
- translate: fr→th, en→th, a re-wording;
- chat style: 2 groups.

**Measurement:**

- `agentQuestionsNow` at 10 years of typed cards, before step 3 (the §5.1 threshold: past 100 ms, B builds the derived
  index of settled ids itself, never a move of lines);
- suggestion calls, `needed` rate and spend, live for 7 days;
- typed-send two-call latency p50 over the relay (target under 300 ms to "Sending…");
- group-style first-run calls.

### PR C: phone list (depends on A; merges after B)

**What C ships, exactly.** The tab shell and the door's path per tab; the list (filter, rows chat or person, search,
pinned, archived); every Life-only mark (Read, Unread, Pin, Mute, Archive, Delete for me, Unhide) from swipes, menus
and the info sheet; read on open; the chat page (bubbles of every kind, reactions shown, "Edited" versions, others'
typing, files full page); Copy and Open in <app>. **C sends nothing**: no card, no `act_in_chat` but the receipt that
read on open makes where he switched it on. No field on Messaging. Everything else of D11, D3's menu items and the
gestures that need the composer are D's (§10.5).

**Moved from the batch, said in C's PR body and the morning email.** The batch put reactions, long press, the context
menu and swipe to reply in C. C ships reactions shown (pills and who), long press and the context menu with Copy,
Delete for me, Unhide and Open in <app>; the reaction bar, swipe to reply and Reply, Forward…, Edit and Unsend move to
D, because each needs D's composer or a card to send and "C sends nothing". P5 (the card head's "See full chat") moves
to D with its behaviour (§11.1).

**C's Kit wire lands after A and B (piece C3b).** Wire models are tested against server-written fixtures (#2640), and
`read_chat_list*` / `read_chat_page*` and `messaging_rows` exist only once A and B are on main. So C3 ships the file
door alone (`files()`' query items and `timeout`, 410 as `MCPError.gone`, `readChatFile`), and piece C3b, built on a
main holding A and B, ships the rest of the Kit row: `Messaging/` models, `ChatRef` and `ChatPageTarget` with the fixture decodes and the
new enums in `lifesEnumsAreTheServers`; `call()`'s per-call read `timeout` together with `pollChatChanges(wait:)`, its
only caller; `MainSessionWire`'s `messagingRows`, `chat`, `person` and `phoneSettingsAreTheServers`;
`LifeRefPage.chat`, `LifeLink.Kind.chat` and cases `chat-ref-in-answer-opens-page` and `msg-ref-keeps-evidence`.
No hand-made wire shape stands in before then.
The stores built on that wire (`MessagingStore` with the reach seam, `ChatListStore` with the held poll, the badge
and marks, `ChatPageStore`, `ChatSearchStore`) land with or after C3b: each one's calls and tests name the chat
wire's models, so none is built before A and B are on main.
Piece C8 ships what needs no chat wire: `ChatOpenLink` (the `canOpenURL(fallback ?? url)` gate, `https` links opened
`.universalLinksOnly` and the root on failure, a custom scheme as is) under the head, files and loops, and the
networks' `LSApplicationQueriesSchemes`. The chat page itself (`ChatPage.swift` over `ChatPageStore`), `ChatInfoSheet`
as `.chatInfo(ChatPageTarget)`, `.messageVersions` over `read_message_versions`, `FilePresentation.Source.chat` with its
`readChatFile(form=full)` caller, `AID.chatPage`, the "3 new" overlay's thread-covers pin and the 2,000-message
Instruments pass land with C3b: each reads `ChatMessage`, `ChatRef` or the page store, none of them on main yet.
Piece C7 ships the shell: the `TabView` (paired and past onboarding only), `MessagingTab` with its stack on
`messagingPath` and the out-of-reach mark, `screen=messaging`, the keyboard on a tab switch, the launch rule
(`TabbedPages.wentAway` and `cameBack` call `launchTab` on a return from the background only, with the tab a link or
push selected meanwhile as its `target`), the thread-covers pins, and the picks (`messaging-full-history` and
`messaging-network-reactions` pending until the chat page).

**Unfinished in PR C until C3b (A and B on main):** the list's rows, pinned and "Archived (N)", search, swipes and
menus, the badge, `.chatPage` and `.archivedChats` with their callers, `AID.chatRow` and `chatSearch`, Settings →
Messaging with `SettingsKey.messaging` and S13, the first-paint measure, and the E2E over the chat wire (piece C9 shipped only the `msg:` flow, MS2): `FakeLife`'s held `events/poll` and `/chat-files/` route, the scenarios reading `read_chat_list*` and `read_chat_page*`, and the `chat:` link flows, since nothing calls those reads or opens a `chat:` link before C3b and this branch's base holds no chat fixture. They stay PR C's scope (decisions.md:
mute, archive, pin; search across all chats; a chat or a person, a setting; unread and mark read), each needs the
chat wire or B's `messaging_rows` key, and PR C asks for no debt verdict and never merges until they are in: the
tab's list shows its first load only inside the unmerged branch.

**Files:**

| Area | Files |
|---|---|
| Kit | `ios/Kit/Sources/LifeConnector/Messaging/` (models, `ChatRef`, `ChatPageTarget`; `MessagingStore` holding the reach seam, `noteRead` and `isOutOfReach` injected by `LifeStore` (§10.1 "The reach seam"), and three stores: `ChatListStore` (pages, filter, row switching, merged marks in one `chats` call, the badge's reads), `ChatPageStore` (pages, lease renewal, typing expiry, read on open as the one quiet write), `ChatSearchStore`; latest-token reads; `ChatRuns` with its `RunItem` protocol (`timeZone` per item), with `Models/ChatStrip.swift`'s `chatLines` calling it); `ios/Kit/Sources/LifeConnector/Navigation/` (new: `TabbedPages<Page>` with the `TabbedPage` protocol, `fieldPages`, `askPages`, `topField`, `isTopLayer` and the close paths' `gone` list; `AppTab`; `launchTab`; `PageTempFiles`; `LinkAction.swift` with `ScreenLink` and `SettingsKey`, moved from `Incidents/` with `LinkActionTests`, gaining `ScreenLink.messaging`; the app files that name `SettingsKey` import `LifeConnector`); `LifeAPI` wrappers (`readChatFile` through `MCPClient.files()` at 60 s, kept out of `LifeConnection`; `pollChatChanges` at `wait + 15 s`, noted in it); `ios/Kit/Sources/LifeConnector/MCPClient.swift` (a per-call read `timeout`, and a `timeout` parameter on `files()`, whose `request.timeoutInterval` is today `body == nil ? readTimeoutSeconds : 60`, `:118`); `ios/Kit/Sources/LifeConnector/Thread/MainSessionWire.swift` (`messagingRows`, `chat`, `person`; Face ID's values unchanged, §8.3); `ios/Kit/Sources/LifeConnector/Items/ThreadItem.swift` (`LifeRefPage.chat`, tested first in `init`; `opensFullScreenFromAnswer` true for `.chat`); `Models/Decision.swift` (`LifeLink.Kind.chat`) |
| Shell | `ios/Life/Root/RootView.swift` (`TabView`, no tab bar before pairing, keyboard dismissed on a tab switch, `open` maps `.chat`, `toThread()` and `openScreen(.thread)` select Life, the scoped `door.shown` readers of §10.1, `closeAll()` on a pairing change and `startOver` only, the capture route's `.pendant` as `replace(with: .pendant)`, the thread's `isTopLayer` from `door.isTopLayer(nil, in: .life)`); `ios/Life/Root/OutsideThread.swift` (`TabbedPages`, `OutsideThread: TabbedPage`, `.chatPage`, `.chatInfo`, `.messageVersions`, `.archivedChats`, `FilePresentation.Source.chat`; `OverlayPage`'s `isTopLayer` from `door.isTopLayer(page.id, in: page.tab)`; Life's field readers forwarded from `TabbedPages`); `ios/Life/Items/FilePage.swift` and `ios/Life/Connector/LifeStore+Asks.swift` (`fileOnPhone` through `PageTempFiles`, which returns the page's file when already there; the `onDisappear` removal goes, the door's close paths delete); `ios/Life/Connector/LifeStore.swift` (builds `MessagingStore` with `noteRead` = `recordConnection` and `isOutOfReach`); `scripts/thread-covers.test.ts` (the three changes of §10.1); `ios/Life/Root/AccessibilityIDs.swift` (`AID.messagingTab`, `messagingList`, `chatRow`, `chatPage`, `chatSearch`). `AskField.swift` and `ComposerOwner` are untouched |
| Screens | `ios/Life/Messaging/` (`MessagingTab.swift`, the list and its archived page, search, `ChatPage.swift`, the info sheet): screens only |
| Components | `ios/Life/DesignSystem/` (C's column of §10.7, with `ChatPageHead`); in LifeUI only `ChatLook` (made public in `DraftBlock.swift`) and `MessageBubble`, moved with its bubble and side shapes into its own `LifeUI/MessageBubble.swift`, so `DraftBlock.swift`'s padding count drops by what moved and the new file's cap is exactly that count (no geometry hidden, no total raised); `ChatHead` stays private in `DraftBlock.swift`; `Life/Items/Notices.swift` and `ThreadComponents.swift` (`OutOfReachNotice.of`: the shared title, mark and Messaging's line per reason); `project.yml` `packages` gains lottie-ios, pinned exact (§10.4 Sticker) |
| Settings | `ios/Life/Settings/` Settings → Messaging with its one C row, "Show chats by" (§8.3); `PhoneSettings.swift` (`.messagingRows`) |
| E2E | `ios/LifeE2E/scenarios/*.json` and `ios/LifeE2E/Flows.swift` (the flows); `ios/Life/E2E/E2ELife.swift`: `FakeLife.tool` (`:350`) answers `read_chat_list` and `read_chat_page` from the named fixtures, and the held poll with no events after a short hold (never an error, so the flows don't retry-loop), and its route switch (`:276`) answers `/chat-files/` with a fixture image as it does `/files/dec_`. The scenarios point at A's and B's server-written fixtures, `fixtures/wire/life/read_chat_list*.json` and `read_chat_page*.json`, as `L2.json` already points at `wire/life/answer_decision_added.json`: no hand-made chat reads, which `scripts/e2e-asks.test.ts` (asks' `isOpen` and that named fixtures exist) would never check against the zod records |
| Docs and design | `project.yml` schemes (`LSApplicationQueriesSchemes`, generated into `Life/Info.plist`); `ios/AGENTS.md` (§11.5); root `AGENTS.md` (the tab bar line, §11.4); `SECURITY.md` S13; `docs/glossary.md` (the "Messaging" line of §2, plus `AppTab` "the app's two tabs, Life and Messaging; not a page", launch tab "the tab the app opens on"; the stale "People tab" line (`:529`, a third tab not in the tree) deleted, and "page stack" (`:531`, `PageStack` and `AppRouter`, neither in the tree) rewritten as the one name for the door's pages per tab: "page stack (`TabbedPages`, Kit): each tab's pushed pages, and the modals over both; opening a page of the other tab selects it. Not the tab's list", so no second name is added); `docs/design/philosophy.md` picks P1 (with the lines 73 and 773 scopes), P2, P3, P6 (with its "one inline mark, not a toast" reading of D18), P7; `docs/design/not-designed-yet.json`, gallery; life-design skill; a debt issue for the in-app Face ID gap (§8.3) |

**Tests** (all Kit, fake `LifeAPI`, fake clock where timed; no snapshot harness: the looks are proved by the UI
review's screenshots, D29). Each regression case below is named by exactly one test, which carries its id:

- Kit decode of every fixture; every new wire enum decodes an unknown value as `unknown` and is in
  `LifesEnumsTests.lifesEnumsAreTheServers`; `sticker.format` decodes `image`, `video`, `lottie` and an unknown value.
- `phoneSettingsAreTheServers` (§8.3): every `PHONE_SETTINGS` key and value from `records/main-session-wire.ts`
  decodes and round-trips (`chat`, `person` new), with no exception.
- `TabbedPagesTests` (§10.1, case `messaging-thread-boundary`): a chat page never in `lifePath`; opening a page of the
  other tab selects it; `toThread()` and `screen=thread` select Life; `replace` and `closeAll(in:)` touch only their
  tab's pages; a modal `replace` (`.pendant`, `.settings`) keeps Messaging's pages and the selected tab;
  `screen=messaging` empties `messagingPath` only; `closeAll()` empties both tabs and every modal; every close path
  drops each closed page's temp files once; `isTopLayer`: a Life ask under a chat page is false while Messaging is
  selected and true once Life is, the thread's is false while Messaging is selected, any modal makes every page's
  false.
- Case `chat-page-never-asks-life` (§10.1), over `TabbedPages`' own members, the ones the door forwards to RootView
  and `ComposerOwner.current`: Life's `fieldPages`, `askPages` and `topField` are unchanged across `.life` →
  `.messaging` (a chat page, `.chatInfo` over it) → `.life`, with a draft edit on an open ask, and the ask page's
  `isTopLayer` is true again at the end; a `.file` pushed from the chat page is no field page; a Life `replace` while
  Messaging is selected changes them.
- `LifeRefPageTests` (§9.1, case `chat-ref-in-answer-opens-page`): `chat:` → `.chat`, also with `kind:
  "conversation"`, `kind: "message"`, `kind: "chat"` and `hasHeldAsk: true`; `opensFullScreenFromAnswer` true for
  `chat:`, false for `msg:`.
- `LifeRefPageTests` (case `msg-ref-keeps-evidence`): `msg:` → `.evidence`, `person:` → `.profile`, unchanged.
- `LinkActionTests` (moved to `Navigation/`): `screen=messaging` parses to `ScreenLink.messaging`; the existing rows
  pass unchanged.
- `LaunchTabTests` (§10.1): cold, 4 min 59 s, 5 min, a push for each tab while the other is selected,
  `screen=thread` while Messaging is selected.
- `ChatListStore` pages: merge and dedupe, cursor math, filter and "Only this one", `earlier` with no gap; the next
  page asked when the row 15 from the end appears, never twice for one cursor; `.archivedChats` reads `archived:
  true`. `ChatPageStore` pages: no cap while a page is open (2,000 messages kept), all but the newest page dropped on
  close.
- Latest-token reads (case `late-read-dropped-after-repair`): typing "a", "ab", "abc" with "ab"'s answer slowest
  shows "abc"'s hits and never "ab"'s after them, and "abc" is read; a late page answer for a page no longer open
  applies nothing; a list answer of the old shape after a `messaging_rows` switch applies nothing; a pairing change
  empties every store and an in-flight read begun under the old pairing applies nothing.
- The reach seam and the held poll (case `held-poll-reach`, §4.7, §10.1): a `read_chat_list` failing `.unreachable`
  reaches `noteRead`, and with a real `LifeConnection` behind the closures `isOutOfReach` turns true; a 50 s quiet
  poll and a 30 s `playable` read leave `isOutOfReach` false; a poll that cannot connect, with only Messaging's poll
  running, makes it true, and the next poll that returns makes it false; `readChatFile` never calls `noteRead`; a
  failed poll retries after 5 s.
- Tab badge (case `tab-badge-reads-outside-messaging`, §4.7): with Life selected, `read_chat_list {ifNot}` is read at
  launch, on foreground, on a card push, after a mark and every 60 s while active; none in the background.
- `ChatPageStore` `chat.changed` reducer: a `receipt` moves ticks from its `readThrough` ids without a page re-read;
  in `person` mode an event for `chat:x` updates the merged row holding it (`ChatListStore`).
- Typing (case `typing-dots-expire`): `typing: ["Mai"]` shows, `typing: []` clears, and with no event the dots clear
  15 s after the last naming event.
- Lease: an open page in front renews `watch` every 45 s (`{after: newest, limit: 1, watch: true}`), none in the
  background or after it closes.
- Out of reach (case `out-of-reach-mutes-every-write`, §10.3): with `isOutOfReach()` true, every write is refused
  before any call (the fake records none: marks, swipes, menu acts, read on open); back in reach, read on open runs
  once if the newest is still on screen; the title, the mark and Messaging's line come from `OutOfReachNotice.of`,
  the one function `Notices` also uses: "Nothing is sent until your Mac answers" for the Mac, "Nothing is sent until
  you're online" offline, never `Notices.line`'s "What you do waits"; every Messaging screen (list, chat page,
  `.chatInfo`, `.messageVersions`, a `.file` from Messaging) carries the mark.
- A network down (case `signed-out-keeps-life-only-marks`): on a `signed_out` or `down` network's chats, Pin, Mute,
  Archive, Mark read, Mark unread, Delete for me and Unhide still record their `change_chat_marks`; no `act_in_chat
  {read}` is called for it; other networks unaffected; a `networkReach` event back to `ok` restores the receipt.
- Marks: Pin records `pinned: 1` and Unpin `null`; Archive and Unread swipes record the right `change_chat_marks
  {chats}`; every tapped mark, the Read swipe and "Mark read" included, runs in `LifeActions` with an `ActionState`,
  and a failure shows; Mute's 1 h, 8 h, 1 week give `mutedUntil` instants in his zone, Always `"always"`; the tab
  badge is `unreadChats` and "Archived (N)" is `archivedCount`, never a count of loaded rows; the "No messaging
  source" state shows for `networkReach: []`.
- Row shape (D4, case `merged-rows-setting`): switching `messaging_rows` drops the pages, re-reads `read_chat_list
  {merged: true}` with no `ifNot`, and back; an open chat page stays; a merged row's unread is the sum of
  `merged[].unread`; reading one member zeroes only its count; its tap calls `read_chat_page {person}`.
- Merged marks (case `merged-row-marks-one-write`): Pin, Mute, Archive, Unread, the tap's read on open, the Read swipe
  and "Mark read" on a merged row each record **one** `change_chat_marks {chats: [<every member>]}` (never `{person}`,
  never one call per member), newest member first for Pin; the reads name each member's own `readInLifeThrough: <its
  merged[].last.id>` with `markedUnread: false`, so after Unread on a merged row with a year-old member, opening the
  page clears the dot and the badge count; a refused call leaves every member as it was; on a merged page, Delete for
  me names the message's own `chat`.
- Search (D28, newest first, §3.9, case `search-hit-opens-around`): typing debounces to one `search_chat_messages` per
  pause; `earlier` appends with no duplicate; a new query drops the old pages; a hit opens its own chat `around` its
  id, also in `person` mode; a name match opens the merged page in `person` mode, else its chat; a hit whose text
  holds a literal `<mark>` shows it as text, with only the `\u0002…\u0003` spans bold.
- Read on open (D7, §10.4, case `opening-chat-reads-it`): opening at the newest with Messaging selected calls
  `change_chat_marks {chats: [{chat, readInLifeThrough: <newest>}], markedUnread: false}` once, as the quiet write
  (`ChatPageStore.advanceRead`: no `ActionState`, a failure shows nothing), and the row's unread is 0 before any
  re-read; opened `around` an older message, no call until the newest is on screen; a burst of 3 arrivals at the
  bottom makes one call; a burst landing while Life is selected makes none, and the advance runs on coming back to
  Messaging with the newest on screen; the Read swipe and "Mark read" never go through `advanceRead` (they are
  `LifeActions` taps, above); the "Unread" divider sits after the `readThrough.mine` captured at open, still shown
  after read on open's call, and on a merged page after each member's `mine`.
- Receipts (case `read-receipt-only-when-switched-on`): with `signals.readReceipts` or `takes.readReceipts` false no
  `act_in_chat {read}` is called, with both true one per advance naming the newest incoming id, its failure leaving
  the mark; the Read swipe and "Mark read" on a row send it from the row's own `signals`, `takes` and
  `lastIncoming.id` (none when `lastIncoming` is null), with no thread read; a merged page or row sends one per member
  whose own `merged[]` switches are both on, each naming that member's `lastIncoming.id`, and none for the others.
- Hidden messages (D8, case `hidden-message-unhide`): "Delete for me" records `change_chat_marks {chats: [<the
  message's own chat>], hide: [id]}` and it leaves the page; "Show hidden messages" shows it marked hidden; Unhide
  records `{unhide: [id]}`; the toggle is off on the next open.
- Deleted by others (D12, case `deleted-by-others-shown-muted`): a `ChatMessage` with `deleted` maps to the deleted
  presentation (muted, small, under "deleted", its text kept), one with `hidden` to none unless shown.
- Stickers (D10): `StickerView`'s source for `image` is `form=full` decoded in memory, for `video` `form=playable` in a
  `PageTempFiles` file played by `LoopingVideo`, for `lottie` `form=lottie` parsed by lottie-ios from `Data`; a form
  that fails, or an `unknown` format, shows `sticker.alt`.
- `PageTempFilesTests` (case `chat-files-temp-deleted`): a card's and a GIF's, `video` sticker's or Quick Look's temp
  file is gone once its page closes by each close path and survives a tab switch; asking twice for one page's file
  reads it once; `page-files/` and the old `card-files/` are emptied at launch; photos, `image` and `lottie` stickers
  never write a file.
- `ChatRuns`: the chat strip's lines are unchanged (its existing tests pass as is, each item's own `timeZone`); the
  page's 2-minute runs; names on a group page with one other writer (`isGroup`), none on a 1:1; day breaks in the
  phone's zone when `timeZone` is nil.
- `thread-covers.test.ts`: each new case has its `.open(` caller; `MessagingTab.swift` layers nothing;
  `Messaging/ChatPage.swift` layers exactly the "3 new" pill's overlay; the new `replace` pin; the `Notices()` pin
  unchanged (§10.1).
- E2E (`ios/LifeE2E`, over A's and B's wire fixtures in `fixtures/wire/life/`): cold launch lands on Life; a
  `chat:` link lands on a chat page; a `chat:` link in an answer, and one in a card's context with its `kind`, land on
  the chat page in Messaging; a `msg:` link still lands on evidence.

UI review in light and dark (D29). Screenshots go in the PR body, never committed. The PR body and the morning email
name, for his veto: the moved items above, P6's inline mark for D18's "global toast" (§10.3), and lottie-ios as the
app's first third-party package (§10.4).

**Regression cases:** `messaging-thread-boundary`, `chat-page-never-asks-life`, `msg-ref-keeps-evidence`,
`chat-ref-in-answer-opens-page`, `held-poll-reach`, `tab-badge-reads-outside-messaging`,
`out-of-reach-mutes-every-write`, `signed-out-keeps-life-only-marks`, `deleted-by-others-shown-muted`,
`search-hit-opens-around`, `opening-chat-reads-it`, `read-receipt-only-when-switched-on`, `merged-rows-setting`,
`merged-row-marks-one-write`, `hidden-message-unhide`, `chat-files-temp-deleted`, `late-read-dropped-after-repair`,
`typing-dots-expire`. Each is named by the one test above that carries it (the verdict's "id no test names" check).

**Measurement:**

- list first paint under 400 ms from the tab tap (warm link);
- 60 fps scroll over 2,000 loaded messages (one Instruments pass), with the memory it holds noted.

### PR D: phone rest (depends on B and C)

`ios/…` paths are relative to `apps/` (as everywhere in this spec); `Kit/…`, `Life/…`, `LifeUI/…`,
`NotificationService/…` and `NotificationContent/…` are under `ios/`.

**Files:**

| Area | Files |
|---|---|
| Composer | `ios/Life/Field/AskField.swift` (the owner passed in by each placement, never computed across tabs: Life's field passes `ComposerOwner.current(door:life:)`, kept here as an app extension, with today's cleanup; a chat page's field the fixed `.chat(ref)`; `add(_:pairing:owner:)` lands a late upload in its chat's `ComposerStore` slot; the generalized `editBar` for reply, message edit and draft edit), `ios/Life/DesignSystem/AskComposer.swift`, `ios/Life/Field/AskAttachment.swift`, `Kit/Sources/LifeConnector/Thread/ComposerOwner.swift` (new: the pure enum moved from `AskField.swift:19` with `case chat(ChatPageTarget)`, `resolvedInto` and `sendRoute`), `Kit/Sources/LifeConnector/Messaging/ComposerStore.swift` (new: `ComposerStore<Attachment: Equatable>`, one slot per `ChatPageTarget`, §10.5), `Kit/Sources/LifeConnector/Thread/ThreadAsks.swift` (`draftEdits` keyed by card ref, each naming its field, `chat: ChatPageTarget?`, moved never doubled; matter holds counted; `commitDraftEdit` sends `{bubbles: [{i, text}]}`; the returned ref; `queued_answers` decoded entry by entry, below) (attachments, translation row, suggestion chips, agent draft edit-as-is, his typing, §10.5); `ios/LifeE2E/Flows.swift` and one scenario (`composer-words-per-owner`'s Life-field half) |
| Chat page acts | `MessagingTab`'s chat-page `safeAreaBar` building the field with `.chat(ref)`, reading `ComposerStore`; `MessagingStore.answerSend` (Kit: the one Messaging answer entry; checks `isOutOfReach()` and the chat's network reach before each call; injected `answer`, `commitDraftEdit` and `prove`, §10.3) and `MessagingStore.changeSignal` (§8.3); the `sendVia` switcher; reaction bar (add as a card, unreact); swipe to reply; menu Reply, Edit, Unsend (`.confirm`), Forward… (`ForwardPreview`, the target's newest re-read when the preview opens, `forwards: {message, digest}`), Translate / Show original; open drafts on the page with every option and "See card" (§10.5, §9.1) |
| Shell | `ios/Life/Root/OutsideThread.swift` (`.forward(ForwardPresentation)`), `scripts/thread-covers.test.ts` (its `.open(` caller) |
| Face ID and no queue | Kit `SendTap` (new, `Kit/Sources/LifeConnector/SendTap.swift`: `asksFaceID`, `mayQueue`, §8.3); `ios/Life/Connector/LifeStore+Actions.swift` (`answerTapped(_:on:for:)`, `proveOwner()` as the app's one `LAContext`, `commitDraftEdit` taking `mayQueue` instead of `:155`'s `true`; `LifeStore.answer` unchanged), `ios/Life/Items/ItemRow.swift` (`:44`), `ios/Life/Items/AskFullScreenView.swift` (`:435`, `:480`, `:535`, `:548-555`, `:564`, and redrafts tracked by the bubbles, not `draft.text`), `ios/Life/Items/AskActionsSection.swift` (its outgoing tap, `isSend`) all through `answerTapped`; `Life/Settings/PhoneSettings.swift` (calls `proveOwner()`; still the one turn-down gate), `Life/Settings/FaceIDRow.swift` (writes through `PhoneSettings.set`, today `FaceIDRow.swift:13` writes the Bool with no Face ID); `scripts/answer-taps.test.ts` (new, §8.3). `AppGroup.swift`, `AnswerRoute.swift`, `NotificationContent`'s `askOwner` and `IncidentNotifier` (never asks Face ID) unchanged |
| Send states | `ios/Life/Field/SendFlight.swift` per-bubble reveal; the held-Send gate (§5.1); thread-moved banner (his typed card: Try again; an agent draft: "Your draft" as a new typed card, §10.5); `NotSentBubble` with its one retry; muting per §10.3; `Kit/Sources/LifeConnector/LifeActions.swift` (`ending` reads `stopped`: a partial stop is k sent plus a Not sent rest whose Try again answers the remainder ref; `remainder` null stays may-have-gone); a lapsed typed card re-asked as a new one (§5.1 "Outcomes") |
| Cards with bubbles | `Kit/Sources/LifeConnector/Models/Decision.swift` (`Draft` gains only `bubbles` and `translations`, with `bubbleWords` and `bubbleTranslations`; `canHandEdit` reads `bubbleWords`, allows files and `onMessage`, refuses a reaction), `Kit/Sources/LifeConnector/LifeAPI.swift` (`AnswerRequest`: the string `editing(_:to:)` deleted, one bubbles edit), `ThreadAsks.swift`'s `queued_answers` load (`:166`, `:204`): today one JSON array decoded whole, so one queued string `edit` from the old build would drop every queued answer at the install; D decodes it entry by entry and drops only an entry that no longer decodes (its card stays in his inbox), `Kit/Sources/LifeConnector/Models/AnswerResult.swift` (`stopped`), `LifeUI/DraftBlock.swift` (every bubble from `bubbleWords`, never `text` beside it; the chat strip's "See full chat" row, drawn only when handed an open action), `Life/Items/DraftChangeSection.swift` (Edit as per-bubble rows; "Change something…" stays one field of his words to the agent about the whole draft, `AnswerRequest.revising`, which no server shape takes per bubble), the `read_inbox` wire fixture re-recorded from the server test (#2640); server: B's refusal constant, its error text and its test **deleted** (`memory/decisions/decision-request.ts`, §5.2, strict path), `answer_decision`'s string `edit` deleted (`host/http/tools/decision-tools.ts:150`, strict path) |
| Voice | `VoiceNoteBubble`; `ReadAlongSource` (Kit, `Kit/Sources/LifeConnector/Messaging/ReadAlongSource.swift`: `.clip(job)` or `.chatFile(token)`, its `words`, `litWord(at:)` over `spokenIndex(at:)` and `seekTime(ofWord:)` = `words[i][0]`), read by `ios/Life/DesignSystem/ReadAlong.swift`; `MemoryAudioAsset` (Kit, `Kit/Sources/LifeConnector/Messaging/MemoryAudioAsset.swift`: an `AVURLAsset` over a custom scheme whose `AVAssetResourceLoaderDelegate` serves the bytes from memory); `Life/Playback/PlaybackStore.swift` (`play(_ data: Data, …)` builds a `MemoryAudioAsset` for the one `AVPlayer`, `setRate(_:)`, never `ClipAudio` or `AVAudioPlayer`) |
| Settings | Settings → Messaging's rows beyond C's "Show chats by" (its Face ID row links to `FaceIDRow`); info-sheet notifications and switches (Face ID to turn on, through `MessagingStore.changeSignal`) |
| Notifications and links | `ios/NotificationService/NotificationService.swift` (branches on `categoryIdentifier`, as its calendar branch; a chat-draft card and a suggestion keep only `DraftReadyNotification.keptKey`, never `card.card` at `:148` for a chat-draft card), `NotificationContent/NotificationViewController.swift` and `NotificationCardView.swift` (a draft-ready notification drawn from `content.title` and `content.body` only, every bubble, no strip, no picture, no Life read; no entitlement or dialer change), `project.yml` (`UNNotificationExtensionCategory` gains `life.suggestion`, `life.suggestion.send`, `:326`; never the generated plist), `Kit/Sources/LifeConnector/Models/DraftReadyNotification.swift` (new, beside `DecisionNotification.swift`: `keptKey`, `{suggestion?, digest}`, the digest function, the title and body words), `Kit/.../Models/DecisionNotification.swift` (`drafted` over `bubbleWords`, never clipped; the digest checked on the re-read card before an answer), `Kit/.../Models/NotificationRoute.swift` (`.suggestion`) and the landing resolver of §9.1 (read, out-of-reach notice, re-read on reach, 15 s end), `Life/Root/IncidentNotifier.swift` (the categories; `answer` for `.suggestion` through `answerSuggestion`: re-read by `pushId`, digest checked, `queueIfOutOfReach: false`), `Life/Root/LifeApp.swift` (sets `capture.notifier.answerSuggestion` beside `answer`, `:139-145`), `Life/Root/RootView.swift` (the landings of §9.1: every chat-draft card on its chat page) |
| Out-links | `chatOpenOf` for any link the live proof drops to the root (§9.2): `server/sources/shared/networks.ts`, `server/sources/whatsapp/whatsapp-source.ts`, `server/sources/messages-app.ts` (strict path), with `networks.test.ts` |
| Languages | `server/records/truth.ts`: the parse-only `language` → `languages` fold deleted, with its test, once `bun life validate` shows no `language` key, run **from the live checkout only, never D's worktree** (root `AGENTS.md`), its output quoted in the PR body; else kept with a filed `debt` issue blocked on the 19 writes (§6.1) |
| Docs and design | P8 in `docs/design/philosophy.md`; the life-design skill's P8 line; `SECURITY.md` S1's notification clause (§11.2); `docs/design/not-designed-yet.json` and the Component Gallery for `ReactionBar`, `VoiceNoteBubble`, `TranslationRow`, `SuggestionChips`, `NotSentBubble`, `ForwardPreview`, the generalized `editBar` and `MessagingSettings`' D rows; `docs/product.md` (the draft-ready notification, its words and landings); `docs/use/messaging.md` (out-link shortfalls from the live proof); glossary lines it adds (`send tap`: "his one tap that sends or acts in a chat from the app, where Face ID per his switch is asked once; not the answer that follows"; `draft-ready notification` gains "keeps the words shown and ids only") |

**Strict paths D touches** (its debt plan names all four, so the verdict reviewer treats D as strict):
`memory/decisions/decision-request.ts` (B's refusal deleted), `host/http/tools/decision-tools.ts` (the `answer_decision`
edit shape), `server/sources/messages-app.ts` (iMessage's out-link) and the phone's send path (`answerTapped`,
`answerSend`, the notification's suggestion answer).

**Landing order** (in D's PR body): D's server half and the phone build land together: the server change (the string
`edit` refused, bubble cards asked) reaches the running Mac only after the D phone build is installed (`install:phone`
on D's merge sha first, then Life.app's update), because an old phone's string `edit` is refused and an old build shows
a bubble card as "To Mai" alone. Between B's merge and D's install, B's `chat.suggestions_ready` pushes reach a phone
that reads them as a card (`NotificationService.swift:59-64`, `NotificationRoute.swift:46`'s `pushId` fallback) and
lands on "already handled": B's PR body names this window, and D closes it.
**Tests.** Server, in D:

- an agent card with `bubbles` (and its `styleDigest`) is now asked; `read_inbox` gives every bubble and no `text`;
  the re-recorded `read_inbox` fixture comes from this test (case `bubbles-card-shown-whole`);
- `answer_decision {edit}` takes only `{bubbles: [{i, text, translation?}]}`; a string `edit` is refused (case
  `edit-as-is-answers-returned-ref`);
- `records/truth.ts`: an old `language:` key now fails validation (with the fold deleted; else the filed issue);
- the out-link rows moved by the live proof, in `networks.test.ts` (`chat-open-link-exact-or-root`).

Kit, fake `LifeAPI`, fake clock where timed; each bullet names its case:

- `composer-queue-holds-to-final-outcome` (§5.1), with per-part progress:
  - N+1 is not asked at N's `handed`, nor at N's part 1 `confirmed` of 3; it is asked once N's part 3 is `confirmed`;
  - N ends `not sent`, `may have gone` or refused: no further `request_decision`, and every held Send is back in the
    composer in order;
  - reach goes `asleep` (or the network `down`) while N+1 and N+2 are held: both are back in the composer, and when
    reach returns to `ok` nothing is recorded until he taps Send;
- `offline-send-never-queued` (D18, §10.3), on `MessagingStore.answerSend` with fake `answer`, `commitDraftEdit`
  and `prove` closures and the reach seam's `isOutOfReach`:
  - with Life out of reach or the chat's network not `ok`, Send, edit, unsend, forward and react are disabled and his
    typed text stays;
  - reach goes out of reach **right after** `request_decision` returns: the `answer` closure is never called (so
    `AnswerRoute`'s `.sendNow` and `LifeActions`' 3 tries never run), his words are back in the composer; reach
    returning, and a relaunch, record nothing until he taps Send again;
  - the same for edit-as-is before the edit and between the edit and the send (the `commitDraftEdit` closure is not
    called out of reach, and is the `mayQueue: false` one), for Try again, a held Send, a reaction and a forward;
  - `SendTap.of` gives `mayQueue` false for any card with a chat draft (so the inbox and ask page refuse out of reach
    too) and true for a card without one;
  - `queued_answers` holding one old string-`edit` entry beside two good ones loads the two good ones;
- `composer-words-per-owner` (§10.5), on Kit's `ComposerStore` (a plain attachment value), `ThreadAsks.draftEdits`
  and `ComposerOwner.sendRoute`, as §10.5's case lists: chats' slots stay apart across switches, a popped page and a
  sheet; a late upload lands in its start chat's slot; one edit per card ref, moved between Life's field and its chat
  page with its words; matter holds counted (released once, when the last edit naming the matter ends); an `.ask`
  resolving keeps its edit; `.chat`'s route is a typed `request_decision`, never `ask` or `tell`; Life's field across
  a tab switch is the E2E flow of the same case;
- Face ID (§5.1 check 5, §8.3), each on a Kit seam with `prove` injected and counted:
  - `face-id-before-typed-ask`: on `MessagingStore.answerSend`, Face ID cancelled records no `request_decision` and
    withdraws nothing; the typed path asks once, and the `answer_decision` after it (with 2 dropped answers repeated
    by `LifeActions`) asks no more; an agent card's Send on its chat page asks once before its first call, edit-as-is
    included (edit then send: one prompt); a reaction, an edit of his message, an unsend and a forward each ask once
    under `on` and never under `off`. On `SendTap.of`: an agent card's outgoing option **from the inbox or the ask
    page** asks Face ID under `on` and not under `off`; "Later", "Don't send", options without an outgoing send and a
    rating never ask. `scripts/answer-taps.test.ts` holds the app half: every in-app answer site goes through
    `answerTapped`, `LAContext` is only in `LifeStore+Actions.swift` and `NotificationViewController.swift` (so
    `IncidentNotifier`'s `.decision` and `.suggestion` answers never prompt), and the Face ID Bool is written only in
    `PhoneSettings.swift` (so `FaceIDRow`'s turn-down goes through its gate);
  - `messaging-switch-on-asks-face-id`: on `MessagingStore.changeSignal`, turning on "Send read receipts" or "Show
    when you're typing" calls `prove` once and records `change_setting {messaging}` only after it passed; `prove`
    failing records nothing; turning either off calls `prove` zero times;
- `bubbles-card-shown-whole`: the `read_inbox` fixture's bubbles card decodes with every bubble and no `text`;
  `bubbleWords` is `bubbles` when present, else `[text]`; `drafted` and `DraftBlock` write each bubble whole on its
  own line, never "To Mai" alone and never the words twice; an old-shape card with `text` still reads as today;
- `edit-as-is-answers-returned-ref`: 3 changed bubbles make one `answer_decision {edit: {bubbles}}`; Send answers the
  ref it returned (`dec_2`), never the withdrawn one; a 3-bubble card with a file has `canHandEdit` true and edits
  per bubble; a reaction card has it false; the inbox's Edit shows one row per bubble and
  commit `{bubbles: [{i, text}]}`, while "Change something…" stays one field committing `revising` with his words;
  the Life thread's one-text hand edit commits `{bubbles: [{i: 0, text}]}`;
- `bubble-run-stop-retries-remainder`: a fake `LifeAPI` stops after bubble 1 of 3 with `stopped: {sent: 1, of: 3,
  remainder: "dec_r"}`; bubble 1 is solid, bubbles 2 and 3 Not sent, and Try again records one `answer_decision` on
  `dec_r` only; with `remainder: null` the outcome is "May have gone" with no retry; a remainder shown by
  `read_chat_page`'s `draft` (`remainderOf`, `notSent`) after a lost answer draws the same;
- `try-again-after-block-sends` (with B's `typed-send-after-thread-moved`): after a "wrote since" stop, Try again (or
  Send with his words unchanged) records one more `answer_decision` on the same card and, against the fake server's
  `sinceOf`, is sent; after he edits the words, Send records a new `request_decision` with the newest `seenUpTo`; past
  the card's 1 h lapse (fake clock), Try again, a "Your draft" Send and a held Send each record a new
  `request_decision` with the same words and the newest `seenUpTo`, never an answer on the lapsed card; an agent
  draft he edited, then blocked, ends its edit (hold released once) and its "Your draft" Send records a new typed
  `request_decision` with the newest `seenUpTo`, never an `answer_decision` on the hand-edit copy;
- `seenUpTo` is set for each entry: a keystroke, a picked suggestion (its `forMessage`), the edit bar, and the forward
  preview, whose `seenUpTo` is the target's newest re-read when the preview opens, never a source chat message nor
  the list row's older `last.id` (case `forward-sent-as-previewed`); a loaded agent draft sets none (its answer
  carries none);
- `reaction-card-silent-two-calls` (§5.5): a pick records `request_decision` (typed, `reaction`, `onMessage`, the
  message's own `chat` even with another `sendVia` picked) then `answer_decision` with one `life/answerKey`, repeated
  unchanged after a dropped answer; Face ID asked only under `on`; pending at 50% then solid on `confirmed`, springing
  out with "Reaction not sent: <why>" on refusal; a tap on his ringed reaction records `act_in_chat {unreact, key}`;
- `unsend-needs-confirmation`: the item shows only on his messages within `takes.unsend`; Face ID under `on`;
  `act_in_chat {unsend}` is recorded with `confirmed: true` only after the `.confirm` naming the window, and never if
  he cancels;
- `edit-own-message-typed`: Edit of his sent message records a typed card with `replacesMessage` and `text`, is never
  held back by a newer message (no `wroteSince` stop on the fake server), and the item is gone past `takes.edit`;
- `forward-sent-as-previewed`: the preview shows the exact words and files and the target chat; Send records a typed
  card with `forwards: {message, digest}`, the digest over what the preview showed, into that chat and answers it;
  the fake server's "that message changed since you previewed it" refusal asks nothing more and shows the line; off
  while out of reach or the target's network is down (B's `forward-copies-at-ask` holds the server half); a message
  in the target after the preview's re-read gives the server's "wrote since" refusal shown as "Ben wrote since you
  opened this. Check and send again", with the preview's last line reloaded and nothing more asked;
- which menu items show, by `takes`, `fromMe` and age (Reply, Edit, Unsend, Forward…, Translate);
- `outgoing-translation-exact`: editing his words mutes Send until translated again; an edited translated bubble is
  sent exactly as edited, with its back-translation as `translation`; each bubble translates on its own; the card's
  `text` is the translation and `translation` his words (the language rule's table is C's `language-rule-one-table`,
  not repeated here);
- `draft-ready-opens-chat` (§9.1): every cell of §9.1's table, on `NotificationRoute` and the landing resolver (fake
  clock and reach): the read answering lands; out of reach shows the notice and reads again once on reach; a failed
  read or 15 s with no answer ends on the list or the inbox with "Couldn't open that draft: <reason>", never a
  skeleton left; a card with "Send", "Don't send" and "Later" lands on its chat page by `ref=dec_…` and by its
  notification, its dashed draft drawing all three and "See card"; a `chat.suggestions_ready` payload never parses as
  `.decision`; the title "Draft for Mai is ready", every bubble whole in the body, no attachment; for **both** a
  chat-draft card and a suggestion, the kept userInfo is only `DraftReadyNotification.keptKey` and the pairing stamp
  (no `DecisionNotification.userInfoKey`, no `chat:` ref, no `to`, no `networkIdentity`, no `recent`); a re-read card
  whose bubbles' digest differs from the kept one answers nothing ("That draft changed. Open the chat"); "That draft
  was already handled";
- `suggestion-sent-from-notification`: the `.suggestion` answer (a Kit function the notifier's `answerSuggestion`
  calls, with `LifeAPI` faked) re-reads `read_quick_suggestions
  {pushId}`, then records `request_decision {typed: {draft: {channel, to, bubbles, translations}, seenUpTo:
  forMessage, fromSuggestion: {id, digest}}}` (§4.6) and `answer_decision`, with one `life/answerKey` and no queue;
  a digest that no longer matches asks nothing ("That draft changed. Open the chat"); the kept ids from another pairing
  answer nothing; a "wrote since" reason shows as given, "You already replied in WhatsApp" included;
- `notify-settings-scoped`: the per-network row records `change_chat_marks {source, notify}`, the chat info sheet's
  row `{chat, notify}`, and "Notifications for <person>" `{person, notify}`, each with exactly one scope;
- "Redrafting…" shows after an agent draft's block until a `revises` card or a suggestion lands (a `chat.changed`
  `draft`); the phone itself never calls `read_quick_suggestions` on a timer (the server owns it, §5.3);
- a picked suggestion's typed card carries `fromSuggestion`; a hand-typed one doesn't;
- `composer-typing-renews-and-clears` (D11, §10.5): with `signals.typing` false (or `takes.typing` false) no
  `act_in_chat {act: "typing"}` is ever recorded; with both true, the first keystroke records `typing: true`, steady
  typing renews it at 10 s and not before, 10 s idle records `typing: false`, and Send, emptying the field, leaving
  the page and going to the background each record `typing: false` at once (the background one inside a background
  task); loading a suggestion or a draft records nothing;
- voice notes (§10.6), on Kit types: `voice-note-words-highlight`, `ReadAlongSource.chatFile`'s `litWord(at:)` is the
  word `spokenIndex(at:)` gives for a position, and `seekTime(ofWord: i)` is `words[i][0]`;
  `voice-note-plays-from-memory`, a `MemoryAudioAsset` over a short test clip's bytes loads its duration and is read
  whole with the Caches and `tmp` listings unchanged after (the speed control, one `AVPlayer.rate`, is checked in the
  UI review and the overnight proof);
- every new answer D decodes (§12 B step 13's fixtures): `read_quick_suggestions`, `translate_text`,
  `read_voice_note_words`, `act_in_chat`, the typed `request_decision` answer, `answer_decision` with `edited` and
  with `stopped`.

No snapshot tests: the tree has no snapshot harness, and most of D's components live in `Life/DesignSystem/`, not
LifeUI. The looks are proved as C's are: UI review in light and dark (D29) by a fresh reviewer and the design critic,
from the life-design skill, covering `NotSentBubble` (one bubble; a run with later bubbles unsent; May have gone), the
generalized bar (replying, editing message, editing draft), `TranslationRow`, `SuggestionChips`, `VoiceNoteBubble`
(playing, a word lit) and the expanded suggestion notification; screenshots in the PR body, never committed. Each new
component leaves `not-designed-yet.json` only once it passes.

**Live proofs.** His Face ID setting is `on` (since 30 Nov), so every Send needs his face, and a suggestion
needs an unanswered message from someone else, which a note-to-self chat never has. So:

- **Overnight, by the builder, no Send:** a voice note played with highlighting; a draft-ready tap landing on the
  chat page with the draft and every option, with the app killed and with the Mac asleep (the resolving skeleton),
  from an agent card asked into his note-to-self chat and left unanswered; each exact out-link to a 1:1 he already
  has and each root (§9.2). A link that lands anywhere but the thread drops to the root in its descriptor's file and is
  written in `docs/use/messaging.md`; the Instagram group link is proved in the morning.
- **The morning mail's 3-minute checklist, by him** (each with its expected result; the builder then checks the
  action log and fixes what failed): in his note-to-self chat, a two-bubble Send with a second Send held until the
  first's last bubble is sent; a block by a message from another device, then "Send again"; on the next real
  draft-ready notification, Send from it (one Face ID prompt); open one Instagram group from its chat page.

**Regression cases:**

- `draft-ready-opens-chat`
- `suggestion-sent-from-notification`
- `outgoing-translation-exact`
- `offline-send-never-queued`
- `composer-queue-holds-to-final-outcome`
- `face-id-before-typed-ask`
- `messaging-switch-on-asks-face-id`
- `bubbles-card-shown-whole`
- `edit-as-is-answers-returned-ref`
- `bubble-run-stop-retries-remainder`
- `try-again-after-block-sends`
- `composer-typing-renews-and-clears`
- `voice-note-words-highlight`
- `voice-note-plays-from-memory`
- `composer-words-per-owner`
- `reaction-card-silent-two-calls`
- `unsend-needs-confirmation`
- `edit-own-message-typed`
- `forward-sent-as-previewed`
- `notify-settings-scoped`

---

## 13. Risks and live proofs

Every proof runs on his Mac or phone, with made-up or note-to-self chats only.

| # | Risk | Proof before relying on it | Fallback |
|---|---|---|---|
| L1 | platform-imessage on macOS 27.2.1 (UI automation; clipboard; touching his Messages window) | `proveAutomation` on note-to-self, on his tap, watched once with Messages open; his clipboard restored after | iMessage keeps text and files; menu items absent by `takes` |
| L1a | No `imessage-cli` release binary | Check the pinned release in B | Build from the pinned tag into Life.app |
| L2 | Accessibility grant waits on him | The setup step shows its state; the phone shows the access card | As L1 |
| L3 | A WhatsApp version changes its receipt or quote fields | Fields pinned from a read-only SQLite backup on 10 Dec (§3.2), with reaction change/removal and quoted-parent tests | Absent stores give no live reactions; a quoted stanza must exist in its own chat |
| L4 | Joining 255 invited portals shows something on a network | Join one Messenger and one WhatsApp portal (`bun life chat-sync join-proof`); watch the other side and the bridge log for 10 min; record `--pass` or `--fail` in `portal-joins.json` (§4.7) | No joins: typing and receipts only in joined rooms |
| L5 | Meta `read_receipts` flag absent but handler present | One Messenger receipt to a test chat with the switch on | Not offered there |
| L6 | WhatsApp typing while presence is unavailable | Type to note-to-self from another device | Typing shows none for WhatsApp (no fake) |
| L7 | Double puppeting mis-tags receipts, or a restart loses a session | Per network (`portal-joins.json` `doublePuppet`, §12 A step 10): `--pass` turns on LinkedIn alone; read in the real app, see his `m.read`; every bridge reconnects; then one network at a time through `bun life chat-sync double-puppet <network>`, the same check after each | `--remove <network>` (or `--fail`): `bridgeConfigOf` takes the secret and both flags back out at the heal it runs, in code; the dated config copy is only the last resort |
| L8 | Apple Translation "offline models not available" for Thai | Real phone, en↔th and fr→en | "Translate with your provider" chip (S6) |
| L9 | iMessage files offloaded (4,058 of 4,213) | Re-check from Life.app's process (Full Disk Access) | `present:false`, 410, "Not on your Mac" |
| L10 | Lottie stickers on the phone | `form=lottie` for the 18 `.was` files (a copy) rendered by lottie-ios in C's build, plus one Telegram `.tgs` and one WebM (`video`) sticker | Each plays; one that fails shows its alt emoji, listed in C's PR body |
| L11 | Voice server re-hears instead of answering from its claim | One played note, spend checked | Bounded by plays; logged |
| R1 | Cold chat list past 250 ms at 10 years | Bench with tripled history | A derived chat-list table (derived: no ask) |
| R2 | `decisions.jsonl` growth | B's bench, before its step 3 | B builds the derived index of settled ids in the same PR; never a move of lines |
| R3 | Suggestion spend with no cap | 7-day live measurement in the mail | `notify: off` or mute per chat stops arrival calls |
| R4 | Owner preemption withdraws an agent draft he wanted | Only his Send of new words preempts (never a reaction, an edit, or a typed card he never sent); the withdrawn card stays in the action log; the agent may redraft on the arrival | |
| R5 | Two tabs change launch and back behaviour | Launch rule §10.1; C's E2E | |
| R6 | Clock skew in "since" | Own sends exempt by id (`ownIds`, `eventIdsOf` mapped to read's ids); `wroteSince` compares seconds against a `{at, id, sameSecond}` cursor, counting a same-second message unless it was shown (`seenUpTo.sameSecond`) or already read at a block (`SendFailed.wrote.sameSecond`), so one is never missed nor blocks twice; the bubble loop freshens the archive before each check | |
| R7 | Unredacted Messaging reads (S2) | His token only; `messaging-his-only` | |
| R8 | Bridge versions differ from pins | Features read from live rooms, never pins | |

**Waits on him** (the morning mail, D35):

1. **Pair his phone again**, first, before any Send from Messaging: Life's menu on the Mac, "Open Life on your phone",
   scan the code with the phone. His current sign-in predates the `phone` claim, so until then every Send, reaction,
   edit, forward, chat act and Messaging switch from the phone is refused, and the phone says "Pair again to send from
   Messaging" (§5.1). The mail's first line says so, with that one step.
2. Grant Accessibility and Automation in the iMessage setup step on his Mac.
3. Sign Telegram back in from Life on the Mac. Until then Telegram shows as signed out.
4. Nothing on his languages, normally: B's step 15 wrote them from his own 8 Dec words (his entry English and French,
   Thai translated; the 18 contacts as lists), and the mail says so with the words quoted. Only if those words could
   not be found does the mail ask him to say it in his own session, which writes the 19 entries with his words as
   `said` (§6.1).
5. Nothing for reaction memory: his 10 Dec decision is prospective; no historical backfill is requested.
6. A veto, if he wants one, on what the plan review approved for him by name (D31, B step 0): editing his sent
   messages, unsending his own messages for everyone, and the iMessage automation test's messages (S3, S4, S14); and
   his yes on any of the three it parked.
7. A veto, if he wants one, on D18's "global toast" drawn as an inline notice at the top of the list and the chat page
   (pick P6, "never an overlay"), a change of form the plan review made, not his words.
8. A veto, if he wants one, on Face ID before Send's reach (PR D, §8.3): his 30 Nov "on" now also asks for every chat
   reaction, edit of his message, unsend and forward in Messaging (so each 👍 needs his face), and for a card's Send
   from his inbox and the ask page, which no in-app Send asked until now. One switch stays; the veto would narrow
   `on` back to Sends.
9. PR D's 3-minute live-proof checklist (§12 PR D "Live proofs"): the Sends that need his face and a real chat.

**Skipped on purpose** (add when a budget or ruling needs them):

- read-state and typing tables;
- a stored chat-list table;
- a message push;
- a translation setting;
- a second Face ID setting, or a third value (`drafts only`) on the one switch;
- a Life chat-draft card.
