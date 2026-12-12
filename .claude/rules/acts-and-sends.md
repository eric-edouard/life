---
paths:
  - "apps/server/src/memory/owner-requests/**"
  - "apps/server/src/sources/**"
  - "apps/server/src/host/**"
  - "apps/server/src/todo-list/**"
  - "apps/server/src/apify/**"
---

# What Life writes and sends, and the connector

`docs/tasks.md` ("The only sends", "The connector") and `SECURITY.md` ("What leaves the Mac") are the reference;
`scripts/gates/imports.test.ts` checks the one send path and the one to-do writer.

## Only the owner writes `truth/`

Himself, or by his own words through one writer, `changeDirectoryEntry`, which runs `bun life validate`'s checks
first, one change at a time across processes (`oneAtATimeAcross`). Its doors:

- the connector's `change_directory_entry`, his app's taps included (a project's status, a picture: `said` is the
  tap's words or the line he tapped)
- his token's `answer_request_for_owner`: a new person or organization he names answering a decision, when no one holds that name
  (`addDirectoryEntryByHisWord`, life#721), and his Yes on an at organization card
  (`addOrganizationPersonByHisWord`, life#874)
- the main session's `change_directory_entry`, `said` found in his words of that ask (`hisWordsIn`)
- `bun life change-directory-entry '<json>'`, run by his own sessions on his words, never by another registered agent (a
  CLI and send-guard refusal via `OWNER_WRITES`).

Models return JSON that zod validates; every quote is checked against its source (`memory/units/quote-check.ts`).

## Life acts in one place

- One to-do list backend per install (the `todoList` setting), changed through `changeTodoItem` alone, on his clear
  request or the auto-add permission. A missing feature is a capability (`can`), never a branch on the backend's name.
- Asks are his words handed to the agent, never acted on by Life. The agent service is the one agent built in (`AGENT_SERVICE_ID`):
  it applies his asks that name a change (`after.agentChange`) in code (`docs/tasks.md`).
- His calendar: Life's own events only, the Past calendar and the appointments it reads
  (`docs/tasks.md`, "Appointments"). They are its reading, never an action on anyone's words: nothing is sent,
  accepted or booked; never guests or mail. One he deletes, or removes with `remove_or_restore_life_appointment` (his token, or the
  main session on his words), is never written again until his Undo. Its push carries an opaque id only.
- An agent's calendar event: a card's one `event` need, written once when he picks its `adds` option
  alone (`answer_request_for_owner`, his token only: `addEventByHisWord`, `host/owner-requests/owner-request-event-calendar.ts`), never retried, marked
  `lifeOutput=decision` so no sync rewrites it. His Undo of that answer (his token only) removes it from the calendar its
  `added` line names, and nothing else (`removeEventByHisWord`). Only Life's own reading may add unasked (its sureness);
  an agent's event always asks.
- An agent's Apify run: a card's one `apify` need, started once when he picks its `runs` option alone
  (his token only: `runApifyByHisWord`, `host/owner-requests/owner-request-apify-run.ts`), never retried, pay-per-event actors only, under the
  card's dollar cap. Agents get reads only (`find_apify_actors`, `read_apify_run`); `APIFY_TOKEN` never reaches them
  (`GATED_KEYS`).
- An access card's "I'm at my Mac": his pick of its `looks` option (his token only: `lookAtMac`,
  `host/owner-requests/done-seen.ts`) shows the next step not done on his own Mac, its permission prompt or its System Settings pane,
  through the permissions helper; nothing leaves the Mac.
- His Undo of a sent draft (`undoAnswer`, his token only) deletes it only where the chat itself allows a
  delete for everyone (`deleteLineOf`, never a table of Life's).
- His chat marks (`change_local_chat_state`, his token only): Life-only state of a chat, person or network, written by
  `changeChatMarks` alone, never the network's own marks and never memory. Its three doors: his tap in his app (the
  connector), his words at Ask Life (the main session's agent tool server, `said`) and `bun life chat-marks '<change>' --said '…'`
  (`host/commands/chat-marks-command.ts`, one of `OWNER_WRITES`: never a registered agent); each mark one action-log line naming the
  app or his words.
- His read receipts and typing, only on networks he switched on (`messaging.readReceipts`, `messaging.typing`, off by
  default, each default in the settings schema alone), through his chat acts below.

## His chat acts

`act_in_chat` (`actInChatByHisWord`, `host/messaging/chat-acts.ts`), content-free, on his tap only, from his phone's app alone
(the `phone` claim, `isHisPhone`, from QR-only phone proof or existing Mac-link proof through `isPhoneClient`): never an agent, the main session, nor another client on his token.

- `unreact`: removes his own reaction of that key, only one not already removed.
- `unsend`: deletes one of his own messages for everyone, with `confirmed` (the phone's sheet named the window), within
  the chat's own window (`takes(chat).unsend`; iMessage's 2 minutes, `unsendLine`). His Undo of a sent card stays
  `undoAnswer`'s, refused on a reaction or edit card.
- `read`: moves Life's read point (`readInLifeThrough`) in the same call, and sends his receipt only while his switch for
  that network is on and the chat takes one (`takes(chat).readReceipts`).
- `typing`: his typing on or off, only while his switch is on and the chat takes it; a renewal is not an action-log
  line.
- Each act is one call of its send path (`unreact`, `unsend`, `markRead`, `typing`, `scripts/gates/imports.test.ts` pins the
  callers); `not done:` is refused, `may have happened:` unsure, never retried.
- His account's joins to bridged rooms take two paths through one function (`joinRoom`, `sources/matrix/matrix-homeserver.ts`):
  a card's send joins its one room, and `chat-sync` (`host/messaging/chat-sync.ts`) joins his other invited portals only while
  `portal-joins.json` says the one-room join proof passed (`passedAt`, no `failedWhy`; `host/messaging/portal-joins.ts`). Its one
  writer, `recordPortalJoinProof`, runs only by hand (`bun life chat-sync join-proof` or `bun life chat-sync double-puppet`); no file, or a
  failure, means no join by `chat-sync`, ever. `scripts/gates/imports.test.ts` pins both callers.
- Double puppeting is a join too, per network (`bridgeConfigOf`, `host/messaging/bridges.ts`): a bridge's config carries the
  one double-puppet registration's token (`SECRETS.doublePuppet`) only while that gate is open **and** lists the network
  in `doublePuppet` (LinkedIn first, then one network at a time by `bun life chat-sync double-puppet <network>`); else
  the next heal removes it, and with no network listed the registration leaves the homeserver. A `--fail` heals at once.

## Life sends only a card's draft

His decision: exactly as shown, on his answer to its outgoing option, into the one chat named, once.

- Through Life's own bridges (a new 1:1 WhatsApp chat by its number), Messages.app for iMessage (reply, reaction, edit and
  unsend only through iMessage automation after its live test; never mention), or `gog gmail send` for mail (`sources/mail/gmail-send.ts`; never reply-all, a quote, a signature or tracking).
  GitHub left: no card's draft goes there.
- A draft is text, files (up to 10, sent in order; life#2215) or a reaction, with its reply target and mentions (`memory/asks/draft.ts`). The chat is resolved
  when the card is asked (refused unless exactly one) and what he sees is stamped; the send reads only that stored
  line, and each file must hash to its digest or nothing goes.
- A draft to copy (life#2088): when its send path is blocked when asked (its bridge isn't on this Mac), a text draft
  is still stored, its chat read from the archive alone, with `sendBlocked`; Life never sends it (`isSendable`) and its
  card has no outgoing option (`outgoingProblemOf`). He copies it and sends it himself.
- What a chat takes comes from its bridge's room features (`com.beeper.room_features`), never a table of Life's or a
  branch on a network's name; checked when asked and again before the send.
- It sends only on his pick of that option alone through `answer_request_for_owner` with his app's token (never a paired agent, a
  session's command or the agent service), by `answerSubmittedRequest` alone. Never on silence, never with his words added, never
  retried: `not sent:` opens the card again for his new answer; `may have gone:` stays answered.
- Draft bubbles go one by one, 1 s apart, the chat checked again (its archive freshened first) before each after the
  first (`sendBubbles`, `memory/owner-requests/draft-send-parts.ts`); each bubble its own send id. Stopped after some went, the card
  stays answered (`may have gone:`) and, when the rest surely did not go, `sendOnAnswer` asks a remainder card
  holding only the unsent bubbles; none when the next may have gone.
- His notification's Send (phone or Watch) is the same `answer_request_for_owner`; a card that asks who its recipient is has none.
- Nothing is sent when anyone wrote in the chat since the card was asked or his last failed attempt; his own message
  there withdraws the card (life#731). Only his typed reaction or edit skips it (`isChatCheckedOf`); a reaction or edit, typed or an agent's, withdraws no
  other card and holds no chat (`isNewMessageDraft`).
- His typed card (glossary): what he types in a chat page is his own card, asked and answered only from his phone (the
  `phone` claim) by the connector's `typed` part, delivered silent in the same append as its ask (never pushed, never
  in his inbox); a new-message typed card preempts an agent's pending card in that chat through the existing Send
  withdrawal, a reaction or edit never contests; it checks the chat from its `seenUpTo`, his own sends exempt by id
  (`ownIdsOf`); one send per chat at a time (`oneAtATimePer`, the `send-started` line). `bun life memory answer-decision`
  refuses a chat Send and any typed card.
- An edit of his own sent message (`replacesMessage`, typed cards only, within `takes(chat).edit`) and a forward of a
  message into another chat of his (`forwards`, its text and files copied and stamped at ask) are typed cards' drafts.
- One draft per card: a batch card is not built (`docs/glossary.md`, "batch send"); a draft may be several bubbles into
  its one chat.
- One open draft per chat (`memory/owner-requests/draft-contest.ts`, `docs/tasks.md`). No agent withdraws another's
  card (his own word does: his app, or the main session on his ask, `withdrawRequestForOwner`); a send his answer started holds its chat until it ends.
- Agents hold no send tool, and the send guard refuses their own sends (`agent-service/runtimes/send-guard.ts`). A session in his own app
  sends only this way too: it asks the card as `owner` and answers it once he approved the exact text in that chat,
  never by typing in another app.
- iMessage automation's live test (`proveAutomation`) sends only on his tap (the Mac's setup step, or the fix ask's
  "At my Mac" from his phone's app, `isHisPhone`), only into his note-to-self chat, a fixed text, every message unsent after (SECURITY.md S14), one test
  at a time on this Mac (a lock file); its rows leave memory by id (`testRows`, merged into the file as it is now, never
  dropped), and a test where nothing passed leaves the proof as it was.
- A file he approved leaves the Mac for its network (`SECURITY.md`). Life's only other mail and notifications go to him.

## The connector

Never add a tool that sends or edits anything beyond this list (`docs/tasks.md`, "The connector"):

- reads; his corrections and fact-check answers; `save_owner_words_to_memory`; `submit_request_for_owner` (a paired agent's card previewed first,
  asked only when repeated with `previewed`, as at the door; his own at once)
- `answer_request_for_owner`, his token only, through each kind's own writer: a draft's send, Start on a new matter (asks the
  agent service), `adds` (`addEventByHisWord`), `runs` (`runApifyByHisWord`), an access card's `looks` (`lookAtMac`), `ends` and his Mark step done or Drop on a your move
  card (`endByHisWord`) and his Undo of it (`undoMoveEnd`: exactly what its `move-ended` line closed, while nothing moved since), a new directory entry, his hand edit of a draft (`editDraftByHand`: the card's copy with his
  words, every bubble he changed in one call, sent only on his later pick), his "Change something…" on a draft card (`askRevision`: his words to its asker,
  which may then ask a card that `revises` it, in its place)
- `change_registered_agent`: his word, as an ask of the agent service
- `change_todo_item`; `correct_memory` with `matter`, his token only: `correctMatter` ticks its to-do items, removes
  them on Drop, unticks them on `matter-reopened`
- `remove_or_restore_life_appointment` (his token: Remove, Undo); `change_setting` (any setting on `SETTING_DEFINITIONS`, through
  the gate's one writer, `changeSetting` (`host/settings/settings-gate.ts`), which refuses a key off the list, a `typed` one on
  spoken words and a `confirm` one without his "Are you sure?"; his token or the main session; his phone's own
  settings (`phone.*`) the same way, carried out by his phone from its next read). No phone setting gates a send
- `ask_life` (his token, over the door's loopback, keeping nothing but the files he attached, uploaded first by `POST /files`; with `matter`, his words told by code to
  that matter's worker); his complaint reaches the caretaker only this way
- `change_directory_entry`; `delete_from_memory` (his token, or the main session through the agent tool server on his words; preview,
  then the write on its digest; an instruction by its `ins_…`)
- `apply_owner_instruction` (his token, his screen's tap included, `via: "tap"`; or the main session through the agent tool server on his
  words), through `applyInstruction` alone, the one way in for every door (`bun life instructions` too)
- Messaging's reads, `read_chat_list`, `read_messaging_chat_page`, `read_message_versions`, `search_chat_messages`,
  `read_quick_suggestions`, `adapt_message_to_chat_language` and `read_voice_note_transcript` (his token:
  any of his apps, a model's connector included, never an agent; `SECURITY.md`, "What leaves the Mac"), and
  `change_local_chat_state`, a write of Life-only state (`changeChatMarks`, `host/messaging/chat-marks.ts`), his token or the main
  session through the agent tool server on his words (`bun life chat-marks` too), never a network; each mark one line in the action log
  naming the app that set it or his words
- `act_in_chat` (his chat acts, above) and `change_setting`'s `messaging.readReceipts` and `messaging.typing` (his receipts and typing
  switches, the gate's `phone` rule), his phone's app only (the `phone` claim)
- `open_mac_setup_step` (his token, or the main session through the agent tool server on his words): opens one Mac step's pane on his Mac
  (`openMacStep`, `host/setup/mac-steps.ts`) and changes nothing itself; `revoke_paired_app` (his token after his "Are you
  sure?" tap, or the main session on his typed words): one paired app's tokens end at once (`revokePairedApp`,
  `host/http/oauth.ts`); `change_design` (his token, or the main session on his words): a thread design basic
  (`designCatalogAt().change`). All three his yes of 9 Dec 2026, each also `bun life` (`settings mac-step`, `pair revoke`)
- An instruction claiming `via: "tap"` requires the verified phone claim; his required `said` still names the words of the tap.
- Connector settings, design and Mac-step writes require his words unless a verified phone token proves a tap; only that token may confirm. Connector paired-app revocation requires the verified phone confirmation.
- **Keys and sign-ins are Mac steps only**: never taken from Ask Life's words, a connector argument or a phone field;
  they are entered on the Mac, where setup's helper verbs keep them.

Its message poll first hears voice notes with no line (`hearVoiceNotes`): reading, not an act.

The repos his agents may post to (`desk.agentPostRepos`) are part of the send guard, never a setting: changed only by
`changeAgentPostRepos` (`host/agents/agent-post-repos.ts`) from the terminal (`bun life send-guard repos`), never by Ask
Life, the connector or an agent (`OWNER_WRITES` and the send guard refuse it).

## Life serves no page

Only `/mcp`, its OAuth, Ask Life's files (`/files`, his app's token only, never an agent's: an upload up to 25 MiB (also a typed card's files, stamped into `draft-files/` by `host/owner-requests/draft-files.ts`), a download of a file his thread still shows, and of a card's draft file as stamped when asked, while his deletion hides neither; `http/ask-files-routes.ts`), a chat message's files (`/chat-files/<token>`, his app's token only, a sealed chat file token the only key; `http/chat-files-routes.ts`), the phone's web address proof (`POST /web-address/proof`, his app's token only: the relay's challenge out, the App Attest proof in; `http/web-address.ts`), the voice server's routes under `/voice` (forwarded as they came, their own tokens the only auth, never its map page;
`voice-forward.ts`), the status reads, local messaging sign-in (`POST /network/sign-in`) and setup's web address asks (`/web-address`) behind the local key (loopback `Host`, no `Origin`), and the agent tool server on loopback (one key per agent;
`/guard`, `/spending` by its agent's key; `/main-session` behind the local key). Never take the
local key on the public port (`docs/architecture.md`, "Pages").

One exception, on Windows: setup's page (`host/windows/setup-server.ts`, its files under `setup/`) on 127.0.0.1, on a port
of the system's choosing, behind the local key, with its own `Host` and the page's own origin checked. It serves setup's
own files and reads, and runs setup's commands and nothing else (`isSetupCommand`). Never a page for anything but him.

## Life signs its own tokens

`oauth.ts` is the one source of the issuer's address and the owner's subject; an app is approved by a pairing code from
the Mac. The voice server signs nothing for Life.

## The ledger is the truth

The actions backend is an interface: what is read back can take authority away or reorder, never add it. What is open
is derived (`matterOf`), never stored (`docs/tasks.md`).

`read_design_catalog` is a conditional read of the live design catalog (its basics and live components) and its draft components; the local `life design` CLI also reads them (`list`, `show`). `change_design` changes a basic: his token (his tap), or the main session on his words of the current ask; `life design save <file>` writes the one draft and `publish` makes it live (`host/design/design-catalog.ts`, the schema both sides read).
