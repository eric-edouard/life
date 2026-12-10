# Chats tab: scoping research (8 Dec 2026, read-only maps + gap critique)



# Completeness critique: Chats tab scoping

## 1. Claims I checked in the code

All of these hold. I found no wrong claim.

1. **"No tab bar" was never superseded.** Confirmed at `docs/design/philosophy.md:25-27`: "Chat-first, one thread. No tab bar, no drawer, no screens… (owner, 23 Nov 2026)". The only part superseded is the always-on edge.
2. **"Never an endless scroll" and the arrow that opens the native chat.** Confirmed at `philosophy.md:254-259` (28 Nov). The same entry also asks for "every capability of the app's capability grid (reply, mention, reaction, file)".
3. **`SendPath` has no `edit` member, and `ChatTakes` has 4 fields.** Confirmed at `apps/server/src/sources/shared/contract.ts:79-117`. Unsend exists only as `unsend` + `unsendLine` ("His Undo of a send").
4. **The owner gets no priority in the draft contest.** Confirmed at `apps/server/src/memory/draft-contest.ts:56-57`: `isSameAsker` only compares `asker` and `agent`.
5. **Hand edit refuses drafts with files or a reaction.** Confirmed at `apps/server/src/memory/hand-edit.ts:51-55`.
6. **The bridge copy reads only two event types.** Confirmed at `apps/server/src/sources/bridges/bridged.ts:293`: `type in ('m.room.message','m.room.redaction')`. Reactions are never archived.
7. **`read_chats` needs a person or a chat and is open to agents.** Confirmed at `apps/server/src/memory/words.ts:714-716` (it returns `null` without one) and `apps/server/src/host/http/mcp.ts` around line 408 (no `hisOnly`).
8. **The owner-card pattern is allowed.** Confirmed at `SECURITY.md:324-330` ("his word of 19 Nov 2026"). Face ID is enforced only by the phone app (6 Dec).

Two corrections to the area maps:

- **iMessage tapbacks.** `imessage.ts:36,121,192` filter only on `item_type = 0`. Tapbacks are `item_type 0` rows with `associated_message_type ≠ 0`, so they are almost certainly read today as plain text rows ("Loved “…”"). That is a data-quality issue the Chats tab would surface, not just a missing feature.
- **`seenAt` is not read state.** In the archives (`bridged.ts:160,225`) it is the time Life's archive first saw the message. No map should treat it as unread or read state.

## 2. What the spec forgot or leaves open

**Thread list**
- What a "thread" is: per chat, per person merged across platforms (Beeper merges), or both.
- Unread and mark-read. No source stores it. Does marking a chat read in Life send a read receipt back to the platform? That would be outward data.
- Mute, archive and pin: in Life only, or synced to the platform (the bridges expose `archive` and `mark_as_unread`).
- Search across chats, and whether it reuses `search` or `read_chats`.
- Group avatars and names. Pictures exist per person only (`party.ts`).
- Calls: are they rows in the list, or only inside a thread?
- Mail: is Gmail a "chat" in this list or not? Its subject and thread model differ.

**Conversation view**
- How much history to load: paging, how far back, how fast at 10 years of data. There is no `at` index; `readChats` scans every source by time range.
- Media: a route that serves attachment bytes and thumbnails to the phone (none exists), a media gallery, and how image or video previews leave the Mac.
- Voice notes (playback, and transcription through Life's own voice pipeline?), stickers, GIFs, link previews (fetching a URL is outward traffic), locations, polls, contact cards.
- Mentions picker UI, forwarding, copy, select text.
- Edited and deleted labels. Edits are already stored as versions; deleted messages are the archive's "only live copy", so does the tab show what others deleted?
- Typing indicators, received ones and his own.
- Showing reactions others made needs new reads per source. The spec only says "long-press emoji reactions" on his side.
- Removing his own reaction, and changing it.
- Starting a new chat, and creating a group (no path exists).

**Composer and sends**
- Several quick messages in a row: each one is a card and they queue in the contest. Batch send is parked (`glossary.md:326`).
- Send failures: retry is forbidden ("once, never retried"). What does "Not sent" look like in a live chat? Does an offline queue exist (it cannot, under the invariant)?
- Face ID on every chat send: yes or no.
- **The gate.** Does an owner-composer card skip it (`desk/wakes/gate.ts` gates "an agent's card")? This needs verifying, or the gate could hold or send back his own send.
- "Someone wrote since": in a live chat, a message arriving while he types blocks the send. The UX for that is undefined.
- Sending a reply to an older message once the agent's draft is gone.

**Drafts and translation**
- What triggers a suggested draft: every message, open-only, or on demand. How many quick suggestions per thread.
- Whether a suggestion goes stale when new messages arrive.
- Model cost per incoming message at his volume, and the `monthlyUsd` impact.
- Which language a person "speaks": `Person.language` allows only en/fr/th and is optional. Nothing records language per chat, and groups mix languages.
- Translation engine: on-device Apple Translation (safe, English only today, packs must be installed) or his model provider (new outward text in `SECURITY.md`).
- Whether translations are cached, and where. They must never re-enter memory.
- Back-translation check: show his words, send their language. What exactly does "exactly as shown" mean then?

**Notifications**
- Duplicate alerts against the native apps' own notifications.
- Whether the push carries an ids-only chat id.
- Whether the notification has a Reply action. That means a send from the notification extension.
- How the per-person, per-chat and per-platform settings combine with the existing `instructions` scope (`channel:`, `person:`) and with `quiet`/`interrupt`.

**Other**
- Multi-account per platform (two WhatsApps, several Gmails). How `chat` keys and `channel` disambiguate them.
- Sync and freshness: a held poll every 50 s against a new push kind; what shows offline; whether the phone caches a local copy (new data at rest on the phone).
- iPad, Mac and Watch: whether the tab exists there, given the Duo vertical rail at `RootView.swift:101-104`.
- Empty, error and degraded states: bridge down or unlinked (`block()`), WhatsApp read from the Mac app (stale if the Mac sleeps), no pictures, a platform not connected.
- Naming: "inbox" is taken (`glossary.md:358`). The list, the thread view and the composer-send each need glossary lines.
- Agent access: does an agent see what the tab sees? New reads must be `hisOnly`.
- Design catalog, light and dark, `not-designed-yet.json`, design-system caps, and the `thread-covers.test.ts` boundary.

## 3. Hard blockers: decisions only the owner can make

1. **Supersede "Chat-first, one thread. No tab bar" (23 Nov)** with a new dated pick. Also needed: "Judgment instead of navigation" (`philosophy.md:22`), "Not doing: many conversations, a sidebar" (`:487`), and "never an endless scroll" (28 Nov, `:256`). Every UI step depends on this.
2. **The send model.** Either free-composer sends ride the owner-card pattern (two calls, no change to the invariant's wording, but owner preemption in the contest, a composer-origin mark, and possibly a gate bypass), or he rewrites the Sends invariant. Both touch strict paths and need plan review plus the debt verdict.
3. **New outward acts, each needing his explicit yes and a `SECURITY.md` line:**
   - edit a sent message
   - delete or unsend beyond Undo, and delete-for-me
   - remove a reaction
   - read receipts and mark-read
   - typing indicators
   - creating a group
   - batch or multi-message sends (reopening the 28 Nov parked decision)
4. **Archive changes for reactions, reply targets and read state.** These need new tables or columns ("a new table only with his OK"), plus fixing how iMessage tapbacks are read.
5. **Model spend.** He must approve a draft step per thread or per message, and translation of incoming and outgoing text, including which provider (on-device or cloud) and the cost ceiling ("Ask first": heavy quota use, plus a new prompt on a strict path).
6. **Phone files into drafts.** Extending `/files` beyond Ask Life changes `SECURITY.md:145`.
7. **Face ID scope for chat sends**, and whether a notification Reply may send.
8. **Notification policy.** A push per message contradicts "Silence when it worked" (`philosophy.md:367`). He decides whether Life pushes messages at all or only drafts, and how it avoids doubling the native apps' alerts.
9. **Platform emoji picker.** He must grant a scoped exception to "reactions only 👎 👍 🤩 👀, monotone" (`philosophy.md:415`) and to "native context menus, never a send" (`:557`).
10. **Where "go to full conversation" lands**: the native app (current pick, `:258`, `:643`) or the new in-Life thread.
11. **What a thread is**: per platform chat, or merged per person. This also settles the name and the glossary line.
# Area maps
## bridges


# Bridges and messaging sources: per-platform capability map (read-only scoping)

The answer to the main question: there is no fixed per-platform capability table in Life. Capability is worked out per chat at runtime, through one shape. Life only sends, reacts, replies and unsends through a card's draft. It has no direct send, no edit, no delete-for-me, no typing indicators and no read receipts.

## 1. Where capabilities live

- **The one shape.** `ChatTakes { file, mentions, reaction: boolean | string[], reply }` is at `apps/server/src/sources/shared/contract.ts:79-85`. `SendPath` is at `contract.ts:88-117`. It has `takes(chat)`, `refusal`, `send`, the optional `unsend`/`unsendLine` (Undo only), `opens` (start a new 1:1), `people` (member count), `holds` and `keysOf`.
- **One rule turns a `ChatTakes` into refusals and agent words:** `takesProblemOf` and `takesWordsOf` in `apps/server/src/sources/shared/chat-takes.ts:8-27`.
- **Bridges (per room, live).** Capabilities are read from the bridge's `com.beeper.room_features` state event in the homeserver DB.
  - `roomFeaturesOf` is at `apps/server/src/sources/matrix.ts:171-187`.
  - Life types only part of mautrix's `RoomFeatures`: `allowed_reactions`, `delete`, `delete_max_age`, `file{caption,max_size,mime_types}`, `formatting`, `reaction`, `reply` (`apps/server/src/sources/matrix/matrix-content.ts:10-28`).
  - That is mapped to `ChatTakes` by `chatTakesOf` (`matrix-content.ts:41-52`). Per-file limits are checked at `:55-71`.
  - A room that never sent the event is treated as "text only" (`:83-88`).
  - **Not typed or used:** `edit`, `edit_max_age`, `delete_for_me`, `reaction_count`, `custom_emoji_reactions`, `read_receipts`, `typing_notifications`, `thread`, `poll`, `location_message`, `max_text_length`, `archive`, `mark_as_unread`, `delete_chat`.
- **Non-bridge apps.** Their limits are hard-coded constants:
  - iMessage: `TAKES` at `apps/server/src/sources/messages-app.ts:33-39`.
  - Gmail: `TAKES` at `apps/server/src/sources/gmail.ts:38-44`.
- **Registry wiring** in `apps/server/src/memory/sources.ts`:
  - iMessage → `messagesAppSend()` (`:156`)
  - WhatsApp → `matrixSend("whatsapp", …)` with `keysOf` and `opensHint` (`:177-189`)
  - LINE, Instagram, Messenger, LinkedIn and Telegram → `bridgedSource` (`:222`, which sends through `bridged.ts:670-675`)
  - Mail and Gmail → `gmailSend()` (`:280`, `:305`)
  - Phone & FaceTime: no `send` (`:197-221`)
- **The network list** is `NETWORKS` in `apps/server/src/sources/shared/networks.ts:52-178`. It holds:
  - the pinned bridge repo and ref for each network
  - login flows
  - `callOf` (call-notice parsers, for LINE, Instagram and Messenger only)
  - `chatLinkOf` (deep link, Telegram only, `:121-124`)
  - `readByItsApp` (WhatsApp is read from the Mac app; the bridge is only used to send, `:174-175`)
- **What agents are told about each chat** comes from `takesWordsOf(s.send.takes(chat))` (`apps/server/src/memory/draft-send.ts:515`).
- **Undo** goes through `unsendDraft` and `unsendLineOf` (`draft-send.ts:696-735`), called from `apps/server/src/host/answer-undo.ts:64`. For Matrix it is a redaction (`apps/server/src/sources/matrix/matrix-redact.ts:8-61`), allowed only when `delete >= 1` and the message is younger than `delete_max_age`.

## 2. Capability table

| Platform | How it is read / sent | Reply | Reaction | Mentions | Files (multi) | Edit | Unsend (for everyone) | Delete for me | Groups | Calls (read-only) | Avatars | Read receipts / typing | Deep link |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| WhatsApp | Read from the Mac app's archive (`whatsapp.ts`); sent through the mautrix-whatsapp bridge | room features | room features, `allowed_reactions` | room features (`user_link`) | room features; first file carries the caption, each further file is its own message (`partsOf`, `matrix-content.ts:77-80`) | edits are read (archive keeps every version); sending one: no | Undo only, via redaction, if the room allows it | no | yes, `isWhatsappGroup`; a group the bridge never saw can't be opened | yes: `phone_calls` protobuf, `readEnded`, two call records | yes, `readWhatsappPictures` | no | `wa.me` (`whatsappLinkOf`) |
| LINE, Instagram, Messenger, LinkedIn, Telegram | Read from the bridged archive (`bridged.ts`); sent through their bridge | room features | room features | room features | room features | edits are read (`m.replace` → new version, `bridged.ts:378-382`); sending one: no | Undo only (`matrix.ts:791-798`) | no | room member count (`roomPeopleOf`); no `group()` in the descriptor | through bridge notices: LINE (`lineCallOf`), Instagram and Messenger (`metaCallOf`, Messenger's wording assumed per the code's comment); none for Telegram or LinkedIn | yes, ghost avatars (`ghostPicturesOf`) | no | Telegram `t.me` only |
| iMessage / SMS | Read from `chat.db` (`imessage.ts`); sent by osascript through Messages.app | **no** | **no** | **no** | yes; each file is its own message, then the text (`messages-app.ts:229-246`) | read only as the latest row (an edit changes the row in place, `imessage.ts:175`) | **no** (contract comment, `contract.ts:113`) | no | yes, a `chat…` id means a group | through the Phone source | shared photos (`readSharedPictures`) | no | `sms:` |
| Gmail / Mail | Read from the Gmail archive or Apple Mail; sent through `gog gmail send` | yes, into the thread (`--reply-to-message-id`) | no | no | yes, 25 MB in total (`gmail.ts:35-36`) | n/a | no | no | n/a | n/a | none | no | `mailto:` |
| Phone & FaceTime | Read only (`sources/memory/sources.ts:197-221`) | – | – | – | – | – | – | – | `isPhoneGroup` | yes | – | – | – |

## 3. What the bridges support but Life doesn't use

**Reading side**

- `SourceEvent` (`apps/server/src/records/source.ts:50-100`) has no reply-to or quoted id, no reactions, no edited flag and no read state.
- The bridged copy keeps only `m.room.message` and `m.room.redaction` (`bridged.ts:293`). `m.reaction` events are never archived or read.
- The WhatsApp reader never reads a quoted message or reactions (`whatsapp.ts:296-330`).
- iMessage filters only `item_type = 0` (`imessage.ts:120`). Nothing filters `associated_message_type`, so tapbacks are probably read as plain text rows; I didn't verify this.
- The Instagram export drops reactions on import (`docs/sources.md:25`).

A Chats tab that shows reactions, reply quotes or "edited" labels therefore needs new archive reads. That touches strict paths and `sources.md`: a new archive table needs the owner's OK.

**Sending side**

- Supported: text, files (up to 10), one reaction (a single emoji), a reply, mentions, and an Undo redaction.
- Missing: edit (`m.replace`), delete-for-me, remove a reaction, read receipts, typing, and opening a new group.

**Quoted message on a draft**

`memory/draft.ts:95-112` stamps `quoted` (sender, first 300 characters, first file, mail subject). iOS decodes `reaction` and `quoted` (`apps/ios/Kit/Sources/LifeConnector/Models/Decision.swift:176-178`). Hand edit is limited to text-only drafts (`Decision.swift:476`).

## 4. Rules and decisions the feature collides with

1. **"Life sends only a card's draft, exactly as shown, on his answer, into the one chat, once."**
   - Sources: `AGENTS.md` invariants; `.claude/rules/acts-and-sends.md:57-85`.
   - A free composer that sends directly, or "edit as is" sending outside a card, breaks this. It has to become a card draft answered through `answer_decision` (his token), checked by `editDraftByHand` → `answerAgentQuestion`.
   - Also from that rule:
     - Nothing is sent if anyone wrote in the chat since the card was asked.
     - Only one open draft per chat (`memory/draft-contest.ts`).
     - Hand edit covers text-only drafts.
     - Up to 10 files.
     - A reaction is a single emoji and nothing else (`draft.ts:145`).
2. **"Never add a tool that sends or edits anything beyond this list"** (`acts-and-sends.md:86-88`; `AGENTS.md`, "The connector writes only what…").
   - Message edit, delete-for-me, and unsend beyond the Undo window are not on the list. Each needs the owner's ruling.
3. **Capabilities must come from the bridge's room features, "never a table of Life's or a branch on a network's name"** (`acts-and-sends.md:70-71`; `contract.ts:7`).
   - The per-platform grid in the app has to come from `SendPath.takes(chat)` (and `unsendLine`) for each chat, not a hard-coded table in Swift.
   - Sub-point: the only exceptions are the iMessage and Gmail constants, which are keyed by their own send path, not by name.
4. **Design decision, 28 Nov 2026** (`docs/design/philosophy.md:254-257`): the chat component is global, shows only the messages that matter plus "N unrelated messages", **"never an endless scroll"**, looks like its app, and draws every capability of the app's grid (reply, mention, reaction, file).
   - A full Beeper-style conversation view contradicts "never an endless scroll" for that component. It needs a new dated ruling from the owner.
   - The grid named there matches `ChatTakes` exactly.
5. **The archive is the only live copy** (`AGENTS.md`; `.claude/rules/sources.md:22-24`). Reading reactions or reply-to into the archive means new columns or tables, which need the owner's OK.
6. **Content never runs Life's code / Life's own output never re-enters memory.** Translations of messages and drafts must not be written back as source text.

## sends
# Sends: scope for a Chats tab composer

## 1. The send path today

Every send follows one path, and a test pins it:

`request_decision` (the card is asked) → `requestDecision` → `resolveDraft` stamps the chat, the files and the text → he picks the `outgoing` option → `answer_decision` (his token only) → `answerAgentQuestion` → `sendDraft` → the source's `SendPath.send`.

| Step | Where |
|---|---|
| `request_decision` tool | `apps/server/src/host/http/mcp.ts:546-571` |
| `requestDecision` | `apps/server/src/memory/decisions/agent-questions.ts:273` |
| `answerAgentQuestion` | `apps/server/src/memory/decisions/agent-questions.ts:585` |
| `sendDraft` | `apps/server/src/memory/draft-send.ts:654` |
| `readySend` checks (bridge block, file digest, the chat's `refusal`, "someone wrote since") | `apps/server/src/memory/draft-send.ts:586-647` |
| The test that pins it (only `agent-questions.ts` imports `sendDraft`; one Matrix send; one Messages.app send) | `scripts/imports.test.ts:187-200` |

Cards already exist with `asker = "owner"` (`OWNER_ASKER`, `apps/server/src/core/names.ts:69`). SECURITY.md:324-330 covers this: a session in his app asks the card as `owner`, then answers it.

## 2. What Life can send today

The draft shape is `MessageDraft` in `apps/server/src/memory/draft.ts:24-58`, and the send contract is `Outgoing` and `SendPath` in `apps/server/src/sources/shared/contract.ts:46-117`.

| Capability | Today |
|---|---|
| Text | Yes, up to 4000 characters. |
| Reply-to | Yes, through `onMessage`. |
| Mentions | Yes, up to 10. |
| Files and images | Up to 10 (`MAX_FILES`, draft.ts:11). Each must be an absolute path on the Mac, sent as its own message with the text on the first. The bytes are hash-checked before sending (draft-send.ts:161). |
| Reactions | One emoji on `onMessage` and nothing else (draft.ts:13, 145). |
| Removing a reaction | No. |
| Translation | `draft.translation` exists (draft.ts:56). It is a translation into his language shown under the draft and never sent. |
| What each chat accepts | `ChatTakes` gives `file`, `mentions`, `reaction`, `reply` (contract.ts:80-85). It comes from the bridge's room features, and `takesProblemOf` (`apps/server/src/sources/shared/chat-takes.ts`) refuses anything else. |
| iMessage | Text and files only: no reply, reaction or mention (acts-and-sends.md:61). |
| Mail | Through gog: no reply-all, quote or signature. |
| Delete for everyone | Only a message his card answer sent, through his Undo (`undoAnswer` → `unsendDraft`, draft-send.ts:716), and only where the room allows it. Never iMessage or mail. |
| Deleting any other message, his old ones included | No path. |
| Editing a sent message | None. `SendPath` has no `edit` member (contract.ts:88-117). |
| Creating a group, read receipts, typing indicator, calls | None. |
| Hand-editing a card's draft | `editDraftByHand` (`apps/server/src/memory/hand-edit.ts:49-56`) only takes a card with one text draft. It refuses any draft with files or a reaction. |

## 3. What a direct composer would break

1. **The Sends invariant** in `AGENTS.md:112`, plus its "Never: add a send beside a card's draft, a connector tool or an action" at `AGENTS.md:167`. This is restated in `.claude/rules/acts-and-sends.md:57-84`, `SECURITY.md:247-252`, `docs/tasks.md:322-335`, and is pinned by `scripts/imports.test.ts:188`. A composer that calls a bridge, or any new endpoint that is not a card, breaks all of them.
2. **The connector's closed list** (acts-and-sends.md:86-114): "Never add a tool that sends or edits anything beyond this list". New `edit_message`, `delete_message`, `react` or `send_message` tools all break it.
3. **What leaves the Mac** (SECURITY.md "What leaves the Mac", 247-263, and `scripts/what-leaves.test.ts`). These would all be new outward data:
   - edits of sent messages,
   - deletes of messages his answer did not send,
   - read receipts and typing indicators,
   - the outgoing translation's text sent to the model provider.
4. **Draft contest** (`apps/server/src/memory/draft-contest.ts:15-21`). An owner card into a chat already held by an agent's open card waits up to 10 minutes (`CONTEST_WAIT`). The owner gets no priority (`isSameAsker` at :56 has no owner case), so a composer send would stall behind any open agent draft.
5. **One draft per card, batch not built** (acts-and-sends.md:78; glossary.md:326, parked 28 Nov and its code removed 6 Dec). Multi-attachment sends fit inside one draft (up to 10 files). Several quick messages in a row would each be their own card, and with no owner exception in the contest the second would queue behind the first.
6. **Files must be absolute paths on the Mac.** Phone uploads go through `/files` (acts-and-sends.md:120), which is for Ask Life only and keeps files only while an entry of his thread shows them (SECURITY.md:145). Reusing it for drafts needs an updated rule and SECURITY line.
7. **Hand edit refuses files and reactions** (hand-edit.ts:51-55). "Edit as is" with attachments cannot work today.
8. **Face ID before Send** (SECURITY.md:328-330; `apps/ios/Life/Settings/FaceIDRow.swift`). If it is on, the app enforces it on every send it answers, so on every composer message too. He has to decide whether chat sends are covered.
9. **Dated design decisions:**
   - philosophy.md:557 (4 Dec): native context menus on asks and messages, "never a send". A React or Reply long-press menu in Chats contradicts this unless he scopes the rule to the Life thread.
   - philosophy.md:258 (28 Nov), and `chat-window` at :643: the arrow on the draft head "opens that chat", meaning the network's own app. A Chats tab changes where that goes.
   - philosophy.md:256-257 (28 Nov): "never an endless scroll" for the one global chat component. A full conversation view conflicts with this if it reuses that component.
   - glossary.md:326: batch send is parked "until his app shows every draft". A Chats tab may meet that condition, so this is his call to reopen.
10. **No branch on a network's name.** Every per-platform capability must come from `ChatTakes` and room features (acts-and-sends.md:70), never from a list in the UI.

## 4. Proposal: fit the composer into the invariant

**The composer's text becomes his own card, and tapping Send is his answer to it.** This is the pattern SECURITY.md:324 already allows.

1. As he types, nothing is stored. On Send, the phone calls `request_decision` as `owner` with `{to: chat, channel, text, files, onMessage, mentions}`. That call returns `shown`, the stamped draft.
2. Before the response arrives, the phone shows exactly that stamped bubble, its `Sending…` state.
3. The phone then calls `answer_decision` with the outgoing option. That is the existing `sendDraft`, with its checks and `DraftDelivery` steps, and its existing `Not sent` and `May have gone` outcomes.
4. "Exactly as shown" holds because the bubble is the stamped line, and "his answer alone" holds because the Send tap is that answer.

Cheapest version: two calls from the phone. This changes no invariant wording and no connector tool. It still needs these server changes:

- **Owner preemption in the contest.** An owner card withdraws or replaces an agent's open card in that chat instead of waiting; that matches life#731, where his own message already withdraws a card. This touches `draft-contest.ts` and `agent-questions.ts`, both strict paths.
- **A composer-origin mark** so these cards stay out of the inbox, pushes and the thread. This is a new field on the `asked` line, so it needs a glossary entry and possibly a store step.
- **Serialized sends per chat**, which comes from the preemption above.
- **Phone files: upload to the Mac, then a path.** Extend `/files` to drafts, or add a drafts folder. Either way, SECURITY.md needs an updated line.
- **Reactions** fit as-is: a one-emoji draft with `onMessage`, asked and answered in one gesture. The same goes for replies.
- **Translation:** the composer shows the translated text as the bubble and his own words as `translation`. That is the reverse of today's field, so the field's semantics change: draft.ts:56 and the glossary. What is sent is the shown translated text, so the invariant holds. Re-editing triggers a re-translation, then a fresh bubble. Model calls on his outgoing text go through his chosen provider (SECURITY.md models section).
- **"Edit as is":** extend `editDraftByHand` to keep files, `onMessage` and mentions, which removes the refusal at hand-edit.ts:51-55. The edited copy is then sent by his normal pick.
- **"Go to full conversation" from a draft ask:** this is a read and a deep link only, with no send concern.

Anything beyond "a card's draft" needs a rule change and his yes:

| Capability | What changes |
|---|---|
| Edit a sent message | A new `SendPath.edit` (Matrix `m.replace`), a new connector writer, a SECURITY line, and imports.test pins. |
| Delete any message, or unsend his own non-Life messages | Generalize `unsendDraft` beyond "what his answer sent"; acts-and-sends.md:54-55, SECURITY.md:263. |
| Remove a reaction | A redaction of his own reaction event; new outward data, so a SECURITY line. |
| Read receipts and typing | New outward data; SECURITY plus a switch to turn it off. |
| Batch or quick multi-message | Reopen glossary.md:326. |

**Rules that must change:**

- AGENTS.md:112 and :167, only if a one-call "compose and send" endpoint replaces the two calls.
- `.claude/rules/acts-and-sends.md:57-84` (contest, hand edit, files) and :86-114 (connector list).
- `SECURITY.md:145, 247-263, 324-330`.
- `docs/tasks.md:322-335`.
- `scripts/imports.test.ts:188-200`, which needs new pinned paths for edit and delete.
- `docs/glossary.md`: composer send, chat list, and a reversed `translation`.
- `docs/design/philosophy.md:256-258, 557, 643`, each as a new dated pick that supersedes in scope.

**Who must say yes:**

- **The owner, explicitly**, for:
  - any new outward act (edit, delete beyond Undo, unreact, receipts, typing),
  - any new connector tool,
  - reopening batch send,
  - Face ID scope for chat sends,
  - phone files leaving through drafts,
  - superseding the 28 Nov and 4 Dec design picks.

  Every existing SECURITY line carries "his yes of <date>".
- **A store step**, if the composer-origin mark changes the desk store's shape.
- **The plan review and debt verdict.** Everything here sits on strict paths (`memory/draft-send.ts`, `memory/decisions/agent-questions.ts`, each source's `send`, `desk/`), so it needs plan review and the debt verdict, never the fast lane.

The two-call owner-card design needs no change to the invariant's wording. It needs the owner preemption, a composer mark, a way to get phone files onto the Mac, and the wider hand edit.

## threads-data
The phone has nothing it could use to list chats. `read_chats` is a reader for agents and models, not data for a chat UI: it needs a `who` or a `chat`, so there is no "all threads" mode, and it returns text lines rather than JSON. Messages are stored without unread state, reactions or reply links, and the archive has no index for "latest per chat". Realtime exists: a held `events/poll` for `message.received` (up to 50 s) plus background pushes. Pictures exist per person, not per chat.

## What exists

**Storage, read-only archive** (`~/Library/Application Support/Life/archive/*.sqlite`)
- Bridged networks (LINE, Instagram, Messenger, LinkedIn, Telegram):
  - `apps/server/src/sources/archive/archived.ts:290-304` (`matrixArchive`): one row per message version. Columns: `id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt`, plus a `files` table and a `deleted` view.
  - The only index is `(chat, eventId)`. There is no `at` index and no reply-target or reaction column.
- The bridge copy only reads `m.room.message` and `m.room.redaction` (`apps/server/src/sources/bridges/bridged.ts:293`). Edits are kept as new versions (`:378-379`). **`m.reaction` is never copied, and the `m.in_reply_to` target is not stored.**
- WhatsApp (`apps/server/src/sources/whatsapp/whatsapp.ts:559-570`): `messages(id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)` and `phone_calls(details)`. Calls are type 59 (`:341-346`, `:499-520`). No reaction or quoted-message column.
- iMessage is read live from chat.db (`apps/server/src/sources/imessage/imessage.ts:111-121`): attachments, `item_type = 0`. There is no tapback (`associated_message_*`), reply thread (`thread_originator`) or read state (`is_read`, `date_read`).
- Phone/FaceTime calls: `archive/phone.sqlite` (`docs/SCHEMA.md:56`).
- In-memory message shape, `SourceEvent` (`apps/server/src/records/source.ts:50-99`): `at, chat, chatName, deleted, files, fromMe, id, phoneCall{seconds, video, until, answeredElsewhere}, sender, text`. **It has no unread, reactions, replyTo, edited flag or participants list.**

**Units index** (`apps/server/src/memory/index-writer.ts:66-68`)
- `units(id, date, source, title, items, chat, …)` plus `unit_people`. A list of chats by latest day could be derived from it (one row per chat per day, `title` = chat name).
- Limits: day granularity, rebuilt when stale rather than live, and there is no `fromMe` or unread information.
- Person-to-units queries: `apps/server/src/memory/person-units.ts:33-40` (`readPersonUnits`) and `:211` (`readChatsTitled`).

**Connector reads (MCP)**
- `read_chats` (`apps/server/src/host/http/mcp.ts:406-420` → `chatsOf`, `apps/server/src/memory/words.ts:704-765`):
  - Needs a `who` or a `chat` (otherwise it returns `null`, `:715`).
  - Pages hold 200 messages (`PAGE`, `apps/server/src/memory/chat-events.ts:27`), paged back with `before`; a `chat` with no `from` covers 7 days.
  - Output is `asData` **text lines**, with a communication-style line and the chat's capabilities (`chatTakesLinesOf`).
  - It is not `hisOnly`: agents can call it too.
  - The underlying `readChats` (`chat-events.ts:38-60`) calls every source's `read(start, end)` and filters in memory. It scans a time range across all chats and has no per-chat index.
- `fetch("msg:<source>|<id>")` reads one message (`mcp.ts:273`).
- `read_person_pictures` (`apps/server/src/host/http/mcp-people.ts:34-44`, `hisOnly`): up to 64 picture ids → 216 px base64 JPEGs.
  - Ids come from `party.picture.id`, carried in `read_matters`, `read_matter`, `read_inbox` and `read_people_and_organizations`.
  - Storage: `apps/server/src/memory/party.ts:10-15` (`PERSON_PICTURES`, index json). Each source supplies them per handle through `Descriptor.pictures` (`apps/server/src/sources/shared/contract.ts:127-130`, `:189`).
  - **Pictures are per person, not per chat. There is no group or room avatar.**
- Phone side: `apps/ios/Kit/Sources/LifeConnector/LifeAPI.swift:64-106` wraps `read_thread`, `read_inbox`, `fetch`, `read_person_pictures`, `read_people…`, `answer_decision`, `ask_main_session`, `uploadFile` and `readFile`. **It has no `read_chats` wrapper and no chat model.** Images are cached in `PictureCache.swift`.

**Per-chat capabilities and sends**
- `SendPath` (`apps/server/src/sources/shared/contract.ts:88-117`): `takes(chat)` → `ChatTakes{file, mentions, reaction, reply}` (`:80-85`), plus `people(chat)`, `unsend`, `unsendLine` and `opens`.
- Capabilities come from the bridge's room features (`apps/server/src/sources/shared/chat-takes.ts`). **There is no edit operation.**

**Realtime**
- `events/poll` with `message.received` can be held up to `MAX_POLL_WAIT_MS = 50_000` (`apps/server/src/host/events.ts:509-518`; test `apps/server/src/host/http/mcp-held-poll.test.ts:9`). Each event is facts only: `{at, chat, chatName, id, person, source}` (`events.ts:229-240`).
- Push (`apps/server/src/core/push.ts:26-45`): ids only. The kinds are decision, calendar, thread, voice and `decisions.removed`. There is no `message.*` push.
- No SSE or websocket. The phone refreshes `read_thread` and the design catalog with versioned `ifNot` reads (`apps/ios/Life/Life/LifeStore.swift:445-470`).

**Files**
- `/files` (`apps/server/src/host/http/ask-files-routes.ts`) downloads only Ask files that his thread still shows. **There is no route that serves a chat message's attachment bytes to the phone.** `fetch("file:…")` returns Life's text reading of a file, not the file.

## Gaps

1. **No list of threads.** Nothing returns all chats sorted by latest with source, name, last message preview, participants and an avatar. It needs a new `hisOnly` read: per source, latest message per chat, which means a per-chat query or a new `at` index on archive tables. Adding that index or table needs the owner's OK (`.claude/rules/sources.md`: "a new table only with the owner's OK"; reads must bound `m.at`).
2. **No structured thread read.** `read_chats` returns text lines. The phone needs JSON per message: id, sender party, fromMe, at, text, files, deleted, edited, call.
3. **Unread or read state is not stored for any source.**
4. **Reactions are not stored for any source**: Matrix drops `m.reaction`, WhatsApp has no column, iMessage tapbacks are unhandled. Reply targets (quote/reply) are not stored either. Sending reactions and replies already works (`apps/server/src/sources/matrix/matrix-content.ts:145-171`). iMessage cannot send them (`acts-and-sends.md`: "no reply, reaction or mention").
5. **Group chat avatars do not exist**, and pictures are delivered only through party ids.
6. **Attachment bytes and thumbnails cannot reach the phone.**
7. **No message push and no streamed list updates.** Only the held poll exists, and it carries ids and facts with no text.
8. **No edit-message send.** Unsend exists only as Undo of a sent card (`undoAnswer`).

## Collisions with rules and decisions

- **`docs/design/philosophy.md:25-26`, "Chat-first, one thread. No tab bar, no drawer, no screens"** (owner, 23 Nov 2026). Also `:73` and `:768`, "no tab bar". `:486-487`, "Not doing": many conversations, a sidebar, editing a message. A Chats tab contradicts these directly and needs a new dated decision from him.
- **`.claude/rules/acts-and-sends.md`, "Life sends only a card's draft"**: exactly as shown, on his answer to the outgoing option, once, through `answer_decision`. The connector must never get a tool that sends or edits anything else. Free composer sends, edit, delete or unsend, and reactions outside a card all break this. "Edit as is" fits only if it goes through `editDraftByHand` and then his pick (`apps/server/src/host/http/mcp-answer-decision.ts:17`). "Nothing is sent when anyone wrote in the chat since the card was asked" also limits it. AGENTS.md lists this as an invariant ("never add a send beside a card's draft").
- **Archive**: "a new table only with his OK" (AGENTS.md; `.claude/rules/sources.md`). Storing reactions, read state or reply targets means new tables or columns on the archive files.
- **What leaves the Mac** (`SECURITY.md:46-50`, `:240-245`): all message text a reader sees goes through `redact`. Pictures may go to paired apps only. Serving whole threads and attachments to the phone, or translating them through a model, needs `SECURITY.md` lines updated in the same PR (`scripts/what-leaves.test.ts`).
- **Push carries ids only** (`apps/server/src/core/push.ts:3-6`): message notifications cannot include words or names; the phone would have to fetch them.
- **Agent access**: `read_chats` is open to paired agents. A new chat-list read that exposes pictures must be `hisOnly`, like `read_person_pictures`.

## ios-ui
## iPhone app UI scoping for a Chats tab (ios-ui area, read-only)

Paths below are relative to `apps/ios/Life/` unless they start from the repo root.

### 1. App structure and navigation

- **No tab infrastructure exists.** The only match for `TabView`, `.tabItem` or `Tab(` under `apps/ios` is an `NSTextTab` in `DesignSystem/LifeWords.swift:257`.
- **The root is one `NavigationStack` with `ThreadView` at its base.** See `RootView.swift:85-110`:
  - The stack's path is `door.overlayPath`.
  - Top controls sit in `.safeAreaBar(edge: .top)` (`:93`); the one `AskField` sits in `.safeAreaBar(edge: .bottom)` (`:94`).
  - Each pushed page takes the field itself (`:95-99`).
  - The Duo vertical rail is the system toolbar (`:101-104`).
- **Everything shown over the thread goes through one file.** That is `Root/OutsideThread.swift:18-60` (enum `OutsideThread`) plus the `OutsideThreadDoor` class (`:64-135`).
  - Pages: `.ask`, `.matter`, `.profile`.
  - Modals: `.settings`, `.pendant`, `.confirm`, `.filesPicker`, `.photos`, `.camera`, `.quickLook`, `.pairOtherOptions`.
  - A chat-thread page would be a new pushed case here (`isOverlay`, `:56-61`).
- **A test enforces that boundary.** `scripts/thread-covers.test.ts:6-60` fails if any file other than `OutsideThread.swift` presents anything. It also fails on extra layers (`.overlay`, `.safeAreaInset`, `.safeAreaBar`) in `RootView.swift` or `Thread/ThreadView.swift`, and on any `ThreadView` scroll content that isn't the turn list or the opening screen. Every enum case also needs a live `.open(.case` caller.
- **Composer ownership is a closed enum.** `ComposerOwner` (`Field/AskField.swift:18-58`) has the cases `thread / ask / settled / matter / profile / naming`. A chat thread would need a new case, and the field's routing assumes the target is always Life (`LifeThread.tell`, per `apps/ios/AGENTS.md`).
- **Deep links are `life://open?ref=` and `life://open?screen=`.** `ScreenLink` has `thread / pendant / voices / settings` (`Kit/Sources/Incidents/LinkAction.swift:12-40`). There is no chat or conversation link, and the scheme `life` is registered in `Info.plist:30-33`.
- **The phone calls only 11 connector tools:** `ask_main_session`, `change_setting`, `fetch`, `read_appointments`, `read_design_catalog`, `read_inbox`, `read_integrations`, `read_matter`, `read_people_and_organizations`, `read_person_pictures`, `read_thread` (from the `call("…")` sites in `Kit/Sources/LifeConnector`). There is no `read_chats` client, and no list of chats or messages anywhere in Kit.

### 2. Components that can be reused for a chat thread view

| Need | What exists | Notes |
|---|---|---|
| Per-platform bubbles and look | `ChatLook` in `DesignSystem/DraftBlock.swift:338-432` | Covers whatsapp, imessage, line, telegram, messenger, instagram, plus a default: sent colour, quote bar, mention colour, radius, tail, caption apart, group sender colours. It is the only place colour literals are allowed (`apps/ios/AGENTS.md`). |
| Message strip | `DraftBlock` (`DraftBlock.swift:12-275`) | Bubble shape `bubble`/`side` (`:206-262`), chat lines (`:122-150`), file bubbles (`:153`), reply quote `quote(_:)` (`:171`), mention runs (`:185`), dashed drafted bubble (`:195`), file row (`:264`), reaction on a quoted message (`:98-105`). Its data is `Decision.Draft` and `ChatLine` (Kit `Models/ChatStrip.swift:24-135`): the card's stamped `recent` messages only, which carry no message ids. |
| Chat header | `ChatHead` (`DraftBlock.swift:278-333`) | Platform mark, chat name, group count, arrow that opens the native app. It is `private`, so it must be lifted out to reuse. |
| Translation under messages | `LineTranslation` (`DraftBlock.swift:434-472`) | On-device Apple Translation into English, under other people's lines (`:143`) and in quotes (`CardBlocks.swift:69-78`). |
| Translation under the draft | `Decision.Draft.translation` (Kit `Models/Decision.swift:174-175`) | Server-made. There is no translation *into* the other person's language when he edits. |
| Send states | `DraftDelivery` (Kit `Models/ChatStrip.swift:218-270`), `AskActionsSection` (`Items/AskActionsSection.swift:7`), `SentLine` (`DesignSystem/SentLine.swift:4`), `SendFlight` (`Field/SendFlight.swift:8`) | `DraftDelivery` gives ticks plus `Sending…`, `Confirming…`, `✓ Sent`, `May have gone`; `SentLine` gives sent, Undo, confirming, undone; `SendFlight` is the bubble flying from the composer. |
| Draft edit and quick edits | `DraftChangeSection` (`Items/DraftChangeSection.swift:6`, embeds `DraftBlock` at `:35`), `EditChips` (`DesignSystem/AskComponents.swift:127`), `ThreadAsks.draftEdit` (Kit `Thread/ThreadAsks.swift:131-152`) | Edit by hand is `answer_decision edit`; "Change something…" is `revise`. |
| Composer | `AskComposer` (`DesignSystem/AskComposer.swift:11`), `Composer` rules (Kit `Thread/Composer.swift`), `DictationField`, `AttachmentTray` / `SentFiles` (`Field/AskAttachment.swift:100,180`) | Uploads go to Life's `POST /files`. There is no reply-quote bar in the composer. |
| Reactions | `Reaction` and `ReactionMark` (`DesignSystem/ThreadComponents.swift:10-40`), reaction on his bubble's corner with `Motion.react` (`:68-147`) | Only 👀 👎 👍 🤩, and they are Life's rating, not platform reactions. |
| Context menus | `ThreadTurnQuestion` (`ThreadComponents.swift:118-119`), `ItemRow` (`Items/ItemRow.swift:72`), `SelectionMenu` (`DesignSystem/SelectableText.swift:6`) | |
| List rows, faces, marks | `ChatLinkRow`, `ItemRow`, `ThreadItemRow`, `Face` (`Items/Face.swift:5`, a picture or an initial), `NetworkMark` (`DesignSystem/NetworkMark.swift:7`) | `NetworkMark` assets: whatsapp, imessage, messenger, instagram, linkedin, telegram, line, gmail (`Marks.xcassets`). Usable as filter icons. |
| Pages and chrome | `PageShell`, `PageLoadingSkeleton`, `pageZoomSource`, scroll-to-bottom with keyboard (`DesignSystem/PageShell.swift:12,54,190,215`), `Glass.swift`, `Motion.swift`, `Pieces.swift` (`PillStyle`, `QuietChip`, `SegmentedChoice`) | `SegmentedChoice` could serve as a platform filter. |
| Conversation-like list | `MatterConversationList` (`DesignSystem/MatterComponents.swift:266`) | Matter conversation entries only. |

### 3. What is missing in the UI

- A chat-list read and its model, and a full message-history model with message ids. `recent` has no ids (`ChatStrip.swift:66-69`).
- Any send that isn't a card's draft: free composer send, edit, unsend, delete-for-me.
- Platform reactions beyond the four rating marks.
- Swipe-to-reply (the only `DragGesture` is dictation's, `DictationField.swift:354`).
- A reply bar in the composer.
- Multi-attachment send from a chat.
- Read-only call rows.
- Notification settings per platform, per conversation or per person. Settings only has the system permission row (`Settings/LiveSettingsBlock.swift:177-203`).
- A `life://` link to a chat or a message.

### 4. Rules and dated decisions the feature collides with

1. **"Chat-first, one thread. No tab bar, no drawer, no screens"** (owner, 23 Nov 2026): `docs/design/philosophy.md:25`, also `:73` and `:768`. Only the edge glow and fixed positions were superseded (28 Nov). "No tab bar" itself has never been superseded, so a Chats tab needs his explicit new pick logged there.
2. **"Judgment instead of navigation"** (`philosophy.md:23`) and the skill's "Judgment over navigation; silence means handled" (`.claude/skills/life-design/SKILL.md`, Principles). An all-chats inbox is navigation.
3. **The chat component is bounded** (28 Nov 2026, `philosophy.md:254-257`): "only the messages that matter to the ask… never an endless scroll". A full scrolling conversation contradicts it. The same entry asks for the app's full capability grid (reply, mention, reaction, file), which supports the reply, reaction and file parts.
4. **Reactions in Life's interface are only 👎 👍 🤩 plus 👀, and emoji are monotone** (`philosophy.md:415`). A full platform emoji picker needs a scoped exception.
5. **"Dynamic things get native context menus, never a send"** (`SKILL.md`, Core UX; `philosophy.md:557`).
6. **Sends** (`.claude/rules/acts-and-sends.md:57-93`, root `AGENTS.md` invariants):
   - Life sends only a card's draft exactly as shown, on his pick of its outgoing option, through `answer_decision`.
   - One draft per card (`:78`), and one open draft per chat (`:79`).
   - Undo is limited to where the chat allows it (`:54`; `philosophy.md:597`: no universal Undo).
   - "Never add a send beside a card's draft, a connector tool or an action."

   So "edit as is" that really sends would have to become an `answer_decision edit` plus a send on the same card. Free send, edit, unsend and delete each need his explicit ruling and `SECURITY.md` / `docs/tasks.md` updates. This touches the strict paths named in `AGENTS.md`.
7. **The overlay boundary is test-enforced** (`scripts/thread-covers.test.ts`): a chat page must be an `OutsideThread` case presented from `OutsideThread.swift`. A tab container above the `NavigationStack` in `RootView.swift` would change "the views that hold the thread" and needs that test updated deliberately.
8. **The persistent field is one context-aware `AskField` that returns to the main chat** (`philosophy.md:558`, `SKILL.md`). A composer that sends to a third party is a second mode of that one field (`ComposerOwner`) or a new field. The AGENTS rule is "the app's one text input… no screen draws a `TextField` of its own" (`apps/ios/AGENTS.md`).
9. **The opening screen** (Welcome, three parts, ≤3 rows; `SKILL.md`; `philosophy.md:545`) stays the thread's home. A second root changes what "launch / back after 5 min" opens.
10. **Every new component must be registered and is measured:**
    - Listed in `docs/design/not-designed-yet.json`, which `apps/design/src/component-overview.test.tsx` checks.
    - `scripts/design-system.test.ts` counts what screens still draw by hand, and its caps only go down.
    - `scripts/brand.test.ts` allows no colour literals except `ChatLook`.
    - New Kit state resets in `startOver()` (`apps/ios/AGENTS.md`).
11. **Design process:** "Review UI/design changes with the owner before building", "Build only the approved design" (`philosophy.md:47`), the brief must name life-design, and done means live in both light and dark themes (`SKILL.md`).

## drafts-agent


## Drafts and translation today: scoping report (read-only)

**Short version:** today a suggested draft exists only as a card that a registered agent asks while working on a matter. No step writes a draft for every chat, and no model writes quick reply suggestions. Translation exists in one direction only (into the owner's language), in two places: agent-written draft translations, and Apple's on-device Translation on the phone.

### 1. How a draft is made today
- **Who writes it.** Only registered agents at the desk (a matter's worker, or the Personal agent) or the owner's own app session (`OWNER_ASKER`, `apps/server/src/core/names.ts:69`). They do it through `request_decision` with a `draft` (`apps/server/src/memory/decisions/agent-questions.ts`, `requestDecision`). The rules agents see for a draft are at `apps/server/src/memory/decisions/decision-request.ts:150-154`: the text is "always written as he writes to that person", using the communication style.
- **Draft shape.** `MessageDraft` and `StoredDraft` in `apps/server/src/memory/draft.ts:22-59` and `:94-118`. A draft can carry text, up to 10 files, a reaction, a reply target (`onMessage`), mentions, and for mail `from`/`subject`/`cc`. `StoredDraft` adds what Life stamped when the card was asked (the resolved `chat`, the files as read, the quoted message, the last 3 messages, `sendBlocked`).
- **When it runs.** The watcher runs the arrival steps on new messages: first the matter filter (`prompts/memory-matter-filter.v1.md`), then the matter observer (`memory/matters/matter-arrival.ts`). Only then is an agent woken (`apps/server/src/desk/wakes/arrival-route.ts`, `matter.woke` and `arrival.confirmed`). Arrivals no project agent takes go to the Personal agent (`prompts/personal-brief.v1.md`, `.claude/rules/desk.md:66-76`). Matters are also handed out every 10 minutes, at most 3 working at once (`docs/tasks.md:126`).
- **Does every chat get one? No.**
  - The filter returns `review:false` for routine chat: "clearly routine, already handled… NO current request to {{owner}}".
  - No agent wakes once he wrote in the chat after the other person (`hasAnsweredOf`, arrival-route.ts; `.claude/rules/desk.md:41-49`).
  - No agent wakes while he holds the matter or his mode on it is `out`.
  - An agent may decide not to ask a card.
- **On demand.** Ask Life can produce a draft card when he says something like "Tell Ben…" (`docs/design/philosophy.md:300-304`).
- **Quick edits.** These are agent-written `edits` chips: up to 3 labels of at most 30 characters each, such as "More concise" or "Warmer" (`decision-request.ts:93`). They are drawn by `EditChips` (`apps/ios/Life/DesignSystem/AskComponents.swift:127`) and only exist on a draft card.
- **Quick reply suggestions** (several ready replies to pick from): nothing like this exists anywhere (searched for quickReply, smart reply, suggested reply).
- **Related paths that do exist:**
  - His hand edit of a draft: `editDraftByHand`, `apps/server/src/memory/hand-edit.ts`.
  - His "Change something…" on a draft (`askRevision`), or a `redraft` told to the agent: both go back to the agent.
  - Undo of a sent draft: `undoAnswer`.
  - All listed in `.claude/rules/acts-and-sends.md:91-95`.

### 2. Can the Chats tab read "the current suggested draft for chat X"?
**Partly, by deriving it.**
- The server allows at most one open draft per chat. A chat is keyed `${channel} ${chat}` (`apps/server/src/memory/draft-contest.ts:60-71`), and `heldChatOf` (`:114`) enforces the one-per-chat rule.
- The phone already receives each open decision with:
  - `draft.channel` (`apps/ios/Kit/Sources/LifeConnector/Models/Decision.swift:172`)
  - `networkIdentity.chat` (`Decision.swift:196-214`, `:346`)
- So the phone could filter its inbox decisions by channel and chat today.

**What is missing:**
- No read keyed by chat: no "open draft for chat X" in `read_chats` or a dedicated endpoint. The phone's `Decision.Draft` has no `chat` key of its own; it relies on `networkIdentity`.
- Chats with no matter never have a draft to show.

### 3. What "every chat suggests a draft automatically" would need
1. **A new producer.** Two possible shapes:
   - **(a)** A desk wake for each incoming chat message, delivered to an agent. This runs into the rule that words choose a wake in two ways only (`.claude/rules/desk.md:41-49`), and to the rule that only the desk starts or wakes agents.
   - **(b)** A model step with no tools (a new prompt) that writes a draft suggestion per chat, using the communication style.

   Shape (b) is the realistic one. It is a new prompt, so prompt rules apply (`prompts/` is a strict path, with regression cases), and it would spend model quota on every incoming message. AGENTS.md "Ask first" requires his yes for anything that spends his quota heavily.
2. **A new record or concept.** A suggested draft that is not a card does not exist today. It needs a glossary line, a store, and a decision on whether it is a model-owned derived layer or a card. Sending must still go through a card: Life sends only a card's draft, exactly as shown, on his pick (`.claude/rules/acts-and-sends.md:57-80`, AGENTS.md Invariants).
3. **"Edit as is" with a real send.** An owner-asked card already exists (`request_decision` from his app's token as `owner`, `docs/tasks.md:262`), as does `editDraftByHand`. So "composer content → owner card → his Send" fits the existing send path. Free typing in the composer with no card would be a new send path, which the "Never" list forbids.
4. **Quick reply suggestions.** Nothing exists. They would need a new field (for example several short replies), or several drafts, which collides with one draft per chat (`acts-and-sends.md:79`) and one draft per card (`:78`).
5. **The design rules collide** (see section 5).

### 4. Translation today
- **Incoming messages.** On the phone only, through Apple's on-device Translation: `LineTranslation` (`apps/ios/Life/DesignSystem/DraftBlock.swift:434-470`).
  - It is hard-coded to English as the target.
  - It only shows when the phone is at least 80% sure of the language, the language is not one of the phone's languages, and the language pack is already installed.
  - It is used only inside a draft's chat strip (`DraftBlock.swift:143`) and a guessed person's message (`CardBlocks.swift:78`).
- **Draft into the owner's language.** The agent writes it: an optional `translation` field (`draft.ts:56`, rule at `decision-request.ts:154`), shown under the draft (`DraftBlock.swift:64-78`).
  - His hand edit clears it (`hand-edit.ts:84`), so after he edits there is no translation.
- **Not built anywhere:**
  - Translating from his language into the other person's language. "Edit in owner language, send in interlocutor language" has no code, prompt or model step.
  - Translating a whole chat on the server.
- **Where a language is known:**
  - His memory language: `settings.memoryLanguage`, default "English" (`apps/server/src/core/settings.ts:277`), substituted into prompts as `{{language}}` (`apps/server/src/models/prompt-parts.ts:75`).
  - A person's language: `truth/` `Person.language`, one of `en`, `fr` or `th`, optional, set by him (`apps/server/src/records/truth.ts:35`). It is read by `memory/pages.ts:108`, `naming-context.ts:585` and `voice-naming.ts:132`.
  - The communication style describes "language (which, and when they switch or mix)" in prose only, per person (`prompts/memory-communication-style.v3.md:27`, `apps/server/src/records/communication-style.ts`). There is no structured language field.
  - Nothing records a language per chat.
  - The phone's `LineTranslation` ignores `memoryLanguage` and always uses English.

### 5. Rules and dated decisions the feature collides with
- **One thread, no tabs** (`docs/design/philosophy.md:25`, `:73`, `:768`). The owner's 23 Nov and 28 Nov 2026 rulings say "No tab bar, no drawer, no screens". The current brief keeps "Main chat keeps one round Liquid Glass Pendant button" (`.claude/skills/life-design/SKILL.md:33`). A Chats tab needs his explicit new ruling to replace this.
- **The chat component is bounded** (`philosophy.md:254-257`, 28 Nov): "only the messages that matter to the ask… never an endless scroll". A full chat view contradicts it.
- **Sends** (`acts-and-sends.md:57-80`): only a card's draft, exactly as shown, on his pick, once, with one draft per chat and one draft per card. Agents hold no send tool.
- **Words and wakes** (`.claude/rules/desk.md:36-49`): recorded text never makes Life's code act, and words choose a wake in two ways only.
- **Quota and prompts** (AGENTS.md "Ask first"): a draft for every incoming message needs his yes on the spend; a new prompt goes through strict-path review with regression cases.
- **What leaves the Mac** (`SECURITY.md`): on-device translation is safe. Any cloud translation would be a new third party, which must be added to `SECURITY.md` "What leaves the Mac".

## notifications-deeplinks
Notifications and deep links for the Chats tab (read-only scoping)

**1. How Life notifies the phone today**

- **One schema, ids only.** `apps/server/src/core/push.ts:28-45` defines the push union. The kinds are `decision.new`, `calendar.added`, `thread.heard`, `thread.answered`, `thread.failed`, `voice.waiting`, `decisions.removed` (background) and `voice.ready` (background). Each push carries only a 16-hex `pushId` (`core/push.ts:9`) and a level (`passive`, `active`, `time-sensitive`, at `:12`). It never carries a word, name, ref or count.
- **Path.** `notifyPhone` (`apps/server/src/sources/voice-server/voice-server-push.ts:7`) does `POST /notifications` to the voice server. From there it goes to APNs (`apps/voice-server/src/apns.ts`, `apns-request.ts`), or through the relay `life-push.fly.dev` (`push-relay.ts`) when the install has no APNs key.
- **Alert words are fixed per kind** in `apns-request.ts:175-202`, for example "Life needs your answer". The phone then rewrites the text from the connector in `apps/ios/NotificationService/NotificationService.swift` (categories at lines 52 and 146). The rich expanded UI is in `NotificationContent/NotificationViewController.swift` and `NotificationCardView.swift`.
- **There are only 5 callers**, and none of them is about an incoming chat message:
  - `host/decision-push.ts:149` and `:184`: cards. This is the only push for cards.
  - `host/appointments-calendar.ts:255`
  - `desk/main-session/spoken-and-told-ask-intake.ts:131`
  - `desk/t3/life-work-live.ts:130`
- **Incoming messages never notify the phone.** They become events that wake agents (`host/events.ts:191-195`, `desk/wakes/arrival-route.ts`) and nothing else.
- **What sets a push's level** is `pushLevelOf` (`host/decision-push.ts:~85`): the card's deadline against `urgentWithinHours`, then `interrupt`/`quiet` instructions (`effectOf`). Cards on a sensitive subject are delivered silently (`gateStatesOf`, which uses `deliveryOf` from `memory/decisions/decision-delivery.ts`).

**2. Settings that exist**

- **Preferences** (`core/preferences.ts:7-22`) are all global pacing values: `urgentWithinHours`, `minInterruptImpact`, `askWithinDays`, `wakeSettleSeconds`, and similar. None is per network, per chat or per person.
- **`change_setting`** (`core/settings.ts:463-471`) accepts only `aura`, `backfillFrom`, `monthlyUsd`, `payWith` and `preferences`.
- **Phone settings** (`records/main-session-wire.ts:49`, `PHONE_SETTINGS`) can be changed only by the main session: layout, appearance, Face ID, halo, dictation, pendant (see `.claude/rules/acts-and-sends.md:99-103`).
- **Closest existing per-scope mechanism: instructions.** `memory/instructions.ts:51-52` defines the scope as `all|person:|project:|matter:|channel:<source or chat key>`. The effects include `quiet`, `interrupt`, `batch`, `later` and `suppress` (`:22-45`). This already gives per-person and per-chat (`channel:`) rules, but today they only affect how cards and matters interrupt, not message notifications. It is append-only and written only by `recordInstruction`.

**3. Deep links the iOS app handles**

- **Only the `life://` scheme is registered** (`Life/Info.plist:25-35`).
  - `LSApplicationQueriesSchemes` lists only `maps` and `comgooglemaps` (`:38-42`). Calling `canOpenURL` for `whatsapp://`, `tg://`, `instagram://` and similar would need entries here.
- **Link parsing** is in `Kit/Sources/Incidents/LinkAction.swift`:
  - `life://pair?…`
  - `life://open?ref=<life ref>&life=&client=&kind=`
  - `life://open?screen=thread|pendant|voices|settings[/<key>]` (`ScreenLink`, `:12-30`)
- **Routing** is in `Life/RootView.swift:217-243` (`onOpenURL`) and `:407-421` (`openScreen`). `life-open:` inside Life's words goes through the `openURL` environment at `:246`.
- **Other `life://` links:**
  - Debug only: `life://component/…` (`Kit/Sources/LifeConnector/ComponentLink.swift`).
  - Watch: `Shared/WatchMessage.swift:40`.
  - Notification tap: built in `Kit/Sources/LifeConnector/Models/DecisionNotification.swift:369`.
- **Missing:** there is no `screen=chats`, and no `life://open?ref=chat:<network>/<key>` route to a thread.

**4. Opening a chat in its native app**

- **One hook per source:** `chatLinkOf` (`sources/shared/contract.ts:145-146`), for 1:1 chats only. It is used by:
  - WhatsApp: `https://wa.me/<digits>`, phone handles only, none for `@lid` (`sources/whatsapp/whatsapp.ts:192-196`)
  - iMessage: `sms:<handle>` (`sources/imessage/imessage.ts:93-97`)
  - Telegram: `https://t.me/<username>` (`sources/shared/networks.ts:121-124`); a numeric id opens nothing
  - Mail: `mailto:` (`memory/sources.ts:251`, `:286`)
  - Calls: `tel:` (`memory/reach.ts:37-40`)
- **Where it surfaces:**
  - `reach[].accounts[].open {lands: chat|call, url}` (`memory/reach.ts:14`, `:132-146`), shown by `Life/Profile/ProfileView.swift:112-120`.
  - `networkIdentity.openUrl` on a card's draft (`memory/network-identity.ts:38`), shown by `Life/DesignSystem/DraftBlock.swift:283-313`.
- **Gaps:**
  - Instagram, Messenger, LINE and LinkedIn (`sources/shared/networks.ts:67, 87, 107, 155`) have no `chatLinkOf`.
  - Groups have no link on any network.
  - Gmail has no `message://` or `googlegmail://` link to a thread.
  - Every link is per handle, never per chat id, so "open this exact thread natively" is missing.

**5. Gaps for the requested per-platform / per-conversation / per-person notification settings**

- **Nothing exists.** There is no push kind for a chat message. One would need:
  - a new `Push` member in `core/push.ts`, plus alert words in `apns-request.ts`
  - handling in NotificationService
  - a `SECURITY.md` "What leaves the Mac" update (`SECURITY.md:276-291` lists the push kinds), which needs the owner's OK per the invariant
  - `scripts/what-leaves.test.ts` is unaffected (same host)
- **No settings field** for network, chat or person notification rules. The options are new `Preferences` keys or a new `SettingChange` shape, or reusing instructions with `channel:`/`person:` scope plus `quiet`/`interrupt`. Instructions fit the existing scoping, but they are model-facing text plus effects, not a toggle UI.
- **No dedupe with the native apps.** WhatsApp, Telegram and the others already notify, so Life pushing every message would double the alerts. Nothing exists to handle this.
- **Writes are restricted.** The connector writes only what `acts-and-sends.md` lists, and phone settings change only through the main session (`acts-and-sends.md:99-103`). A per-chat toggle tapped in the app needs a new allowed write path, and adding one is a rule change (Strict path: `host/http/`).

**6. Collisions with rules and dated decisions**

- **No tabs.** `docs/design/philosophy.md:25` ("Chat-first, one thread. No tab bar, no drawer, no screens", owner, 23 Nov 2026), `:73` and `:768` ("no tab bar, no drawer"). These have not been superseded, so a Chats tab needs a new owner pick that supersedes them.
- **Silence when it worked.** `philosophy.md:367`: "Silence when it worked; only a failure notifies". A question never notifies (`:327`). Pushing every incoming message conflicts with both; pushing only an agent's draft per thread fits, because `decision.new` already covers it.
- **Judgment instead of navigation** (`philosophy.md:22-23`) works against a Beeper-style list of everything.
- **Notifications in the app.** `philosophy.md:361` (pick of 6 Dec) shows native banners while Life is open; `:362-365` is the rich notification with up to 4 actions.
- **Deep-link design is open.** `philosophy.md:519`: "Context with deep links: not designed yet" (26 Nov).
- **Ids-only invariant.** No words or names in a push (`AGENTS.md` "Nothing leaves the Mac but what SECURITY.md lists", and the audit test). A chat push could carry only an HMAC id of the chat key (`core/push-id.ts`).
- **Sends.** Every send must be a card's draft, sent exactly as shown, on the owner's answer (`AGENTS.md` "Sends"). This affects swipe-to-reply, edit and unsend from the tab, and also any notification "Reply" action on a chat push; that part belongs to the sends area.

## docs-plans
No earlier plan, design or open issue proposes a Chats tab, an all-chats inbox, a tab bar or a general translation layer. Four of the owner's dated or invariant decisions forbid the core of the feature. Translation, reactions, files, replies and the chat card already exist, but only inside a card's draft.

**Decisions the owner would have to override**

1. **"Chat-first, one thread" (23 Nov 2026).** This is the main conflict and it was never superseded.
   - `docs/design/philosophy.md:25-26`: "**Chat-first, one thread.** No tab bar, no drawer, no screens: one endless conversation, a field, the edge, and two round buttons. Anything not shown is one question away (owner, 23 Nov 2026)." Only the edge glow part was superseded (line 27).
   - The same rule is restated at `philosophy.md:73-74` ("no tab bar, drawer or other screen") and `:768` ("no tab bar, no drawer").
   - Strategy line `:23-24`: "**Judgment instead of navigation.** Apps show menus because they can't tell what matters now; Life ... can bring up only what needs him." A Beeper-style list of every thread is the navigation this rejects.
   - `.claude/skills/life-design/SKILL.md:33` says the main chat keeps one round Pendant button, and there is no tab structure anywhere.
2. **The chat component is bounded, not a full history (28 Nov 2026).** `philosophy.md:254-257`: "The chat is one global component, used wherever a chat shows: only the messages that matter to the ask, the rest one quiet count ('3 unrelated messages'); never an endless scroll ...". A full conversation view breaks "never an endless scroll" and "only the messages that matter". The chat-window pick (`:595`, `:643`) has the arrow open the *real* chat, which is the network's own app. So "go to full conversation" today means leaving Life.
3. **The send invariant.** This one is not a design pick: it is in `AGENTS.md` (Invariants, "Sends") and `.claude/rules/acts-and-sends.md:58-82`. "Life sends only a card's draft exactly as shown, on his answer to its outgoing option, into the one chat named, once, never retried." The specific rules that collide:
   - A send goes only through `answer_decision` and `answerAgentQuestion`, with his app's token (`acts-and-sends.md:72-74`). A free composer send, or "edit as is" then send, has no card behind it. Either it becomes an owner-asked card answered at once (the pattern at `:83-85`: "A session in his own app ... asks the card as `owner` and answers it"), or the invariant needs his explicit change.
   - "Nothing is sent when anyone wrote in the chat since the card was asked" (`:77-78`) and "One open draft per chat" (`:80-81`, `memory/draft-contest.ts`). A live composer races both.
   - iMessage goes through Messages.app with "no reply, reaction or mention" (`:61`). Mail never replies-all or quotes (`:62`). Full per-platform features cannot be had on those paths.
   - Unsend and delete: Undo after send exists only as `undoAnswer` → `deleteLineOf`, and only where the chat allows delete-for-everyone (`:54-55`). The 30 Nov pick `send-cancellation` (`philosophy.md:597`) says: "after send, delete-for-everyone only where the chat allows it, with confirmation. No universal Undo". **Editing a sent message has no path at all.**
   - Strict paths: `AGENTS.md` lists `memory/draft-send.ts`, `memory/decisions/agent-questions.ts`, each source's `send` and `host/http/` as "never fast, always plan review".
4. **The connector allowlist.** `AGENTS.md` (Invariants): "The connector writes only what `acts-and-sends.md` lists; never add a tool that sends or edits anything else." `acts-and-sends.md:86-88` repeats it. Direct send, edit, unsend, react and delete each need his explicit yes.
5. **"Not doing" (23 Nov 2026).** `philosophy.md:487-488`: "From AI chat apps: many conversations, a sidebar, regenerate, edit a message ...". The rule is about AI chat apps, but "many conversations, a sidebar" reads directly against a chats list. Line 481, "A full screen for an ask, a zoom", was later superseded by full-screen pages (`:543`, `:566`).
6. **No Mac seat.** The memory note "Mac is only a host" (4 Dec) says matters are handled on the phone only. That is consistent with an iPhone-only Chats tab, so no conflict. Separately, the 6 Dec pick `home-done-or-still-on` (`philosophy.md:545`) says "The app is his inbox and cleaning it is his". "Inbox" is already a glossary term for his open asks (`docs/glossary.md:358`), so the new list needs a different name. `AGENTS.md` "Names" requires a glossary line in the same PR.

**Prior work that can be reused**

- **Draft model** (`apps/server/src/memory/draft.ts`):
  - It already carries text, up to 10 files, a reaction, a reply target and mentions (`acts-and-sends.md:64`, life#2215).
  - It has a `translation` field (lines 56-57: "Plain translation of `text` into the owner's memory language ... shown beneath the draft, never sent"), validated at 142-143 and rendered at 166.
  - Only draft-to-owner translation exists. There is no translation of incoming messages, and no "write in his language, send in theirs".
- **Chat strip** (`DraftBlock`):
  - The iOS view is `apps/ios/Life/DesignSystem/DraftBlock.swift`. It draws the translation at lines 64-71.
  - Its spec is the glossary "chat strip" entry (`docs/glossary.md:340`) and the 28 Nov rules at `philosophy.md:244-263`: app look, every capability of the app's grid (reply, mention, reaction, file), branded head, dashed draft, quick edits (shorter, warmer, other words) with no Undo.
  - The library-vs-app audit (`docs/design/2026-11-30-library-vs-app.md:45`, `:78`) lists what the Swift and HTML versions each cover: quoted message, reactions, mentions, typed files.
- **Capability source:** "What a chat takes comes from its bridge's room features (`com.beeper.room_features`), never a table of Life's" (`acts-and-sends.md:70-71`). This is the platform capability grid the feature needs.
- **Send progress UI** (4 Dec, `persistent-input-and-zoom-blur`, `philosophy.md:558`, `:613`):
  - Live states `Sending…` / `Confirming…` → `✓ Sent`.
  - Exact `Not sent:` reasons and `May have gone` blocking a re-send.
  - Draft hand-editing in place in the one persistent `AskField` ("Editing draft").
  - This is the "edit as is" and loading-state base.
- **Navigation** (`philosophy.md:543`, `:539`): Ask → Matter link (`MatterBreadcrumbLink`, `:559`); native push pages `native-push-pages`; `zoom-from-row` (6 Dec). These are the pattern for "go to full conversation" from a draft ask.
- **Long-press and context menus** (`step-titled-asks-and-selection`, `philosophy.md:557`, `:614`): Life's words select in place with React; native context menus are "never a send"; Life's reaction sits on his bubble's corner. The reactions vocabulary is limited to 👎 👍 🤩 and 👀 (`philosophy.md:415`). Both cover Life's own thread, not network messages.
- **Draft to copy** (life#2088, `acts-and-sends.md:66-69`): this is how a chat that cannot be sent into is shown.
- **Backlog** (`docs/backlog.md:19`): "Act on person readings — Predicted reactions and goal-serving reply drafts (#397)". This is the closest prior idea to suggested drafts per thread.

**Open GitHub issues that touch the area** (none proposes a chats view)

- #2607: a handed-off ask doesn't carry the chat it came from.
- #2532: a your move card's quote shows no sender and no link.
- #2604: inbox order.
- #808: `holds()` claims every room on the homeserver.
- #520: Messenger shared/forwarded attachments are lost.
- #1867: thread notification edge cases.
- #2447: each short line in a direct chat costs a filter call.
- #2525: a direct matter's watch cites one message a look across chats.

**Missing: no prior doc or decision covers**

- A chats list, sorted by latest, with per-platform filter icons.
- Swipe to reply on network messages.
- Edit or unsend of network messages.
- Calls shown read-only.
- Life notification settings per platform, per conversation or per person. `docs/product.md` and `philosophy.md` "Arrivals and notifications" (`:355-374`) define pushes per card only.
- The iOS deep-link scheme for a chat or thread.

Per `AGENTS.md` "Anything a person sees", the design brief must start from the `life-design` skill and be added to `philosophy.md` as a new dated pick that names what it supersedes (at least 23 Nov "one thread / no tab bar" and 28 Nov "never an endless scroll").