# Security

Life is the owner's memory: it reads his most private data (voice, messages, mail, notes) and hands his asks to the
agents that act for him. This page says what it protects and what it does not.

## Where the data is

- Everything Life derives lives on the owner's Mac: the data root (`truth/`, `memory/`) is a local git repository with
  no remote. The nightly refuses to commit to a repository that has one.
- Raw data stays in its own app (Messages, Mail, WhatsApp, Notes, the voice server), opened read-only. The one copy Life
  keeps is the archive (`~/Library/Application Support/Life/archive/`): phone call history, messages deleted for everyone and old note
  versions.
- The owner's claude.ai and ChatGPT exports are kept whole as export copies in `imports/` of his data (outside its
  git), the assistant's replies included; they are read as data, never as his words.
- A deletion he asks for (`delete_from_memory`) is a marker in `memory/corrections.jsonl`: what he deleted stops being
  read anywhere, but the words themselves stay where their sources hold them (the app's own store, the archive, the voice server)
  and in his data repo's git history and backups. Purging them needs code that does not exist yet: `withSources` records
  his word that those copies go too, nothing more.
- His thread with Life (`read_life_conversation`) keeps a second copy of his own words to Life, and Life's answers to them, on the
  Mac, in the agent service's store (`desk.sqlite`, `thread_entry`), outside `memory/` so Life never reads its own answers back
  as his life. A deletion names every entry whose words or answer hold the deleted words, or whose refs cite what it
  deletes or reaches (the preview lists them first): the thread hides it at once, and the agent service blanks it in place on its
  next tick (words, answer and screen emptied, the row and its time kept); an answer never writes back onto it. An
  entry asked before this, citing what he deleted, is hidden at read. His instructions (`memory/instructions.jsonl`)
  quoting the deleted words go the same way as the rest of memory: one `deleted` marker naming them, applied at read;
  the file keeps their line, like his data repo's history and backups. What still holds the words: the voice server, the archive,
  the apps' own stores, the backups and the git history (life#1384's other steps).
- Search by meaning embeds on the Mac: Life sends the texts it searches only to voice's embedder on loopback
  (`EMBEDDER_URL`, a constant in `core/embedder.ts`, the voice server's too); their vectors are derived
  (`derived/memory/vectors.sqlite`), kept out of exports.
- Secrets are files, each named in `SECRETS` (`apps/server/src/core/secret.ts`), mode 600, under Life's state or voice's
  folder (`.env`, gitignored, for a checkout), and kept out of every export and backup. The sign-in keys are
  `LIFE_STATE_DIR/sign-in-keys.json`, written by `life sign-in` alone. gog's keyring password is one of them: Life makes it at
  the first Connect Google (`bun life connect-google`), or keeps one from a shell with `bun life gog-keyring`. The app
  writes no Keychain item; one an older Life left there is still handed to the helper in its environment.
- Messaging's Life-only state under `LIFE_STATE_DIR`: `chat-marks.json`, `chat-read-through.json`, `portal-joins.json`,
  `imessage-automation.json` (what its live test proved, and the ids of the rows it made) and `imessage-cli/` (the pinned tool),
  `suggestion-pushes.json` (each suggestion push's chat and message, 14 days), `style-wants.jsonl` (the styles a read
  wanted made), `draft-files/` (a typed card's files, until no card names one);
  the chat file token's key, `chatFileKey`, beside `pushIdKey`; and the double-puppet registration, in `BRIDGES` (Life's
  machine folder). Derived and rebuildable, never in an export or backup: `chat-search.sqlite`, `chat-changes.sqlite`
  and its stamp (`chat-changes.stamp`), `chat-leases.json` (the chats his phone has open), `chat-files/` (a chat file's
  converted forms), `quick-suggestions/` (one file per chat state, 14 days). None of it is memory.
- One Matrix `/sync` long-poll to his own homeserver (loopback), by `chat-sync`. His account joins a bridged room two
  ways only: a card's send joins its one room, as before; Life joins the other invited portals only after the one-room
  join proof passed (`portal-joins.json`).
- Double puppeting: one appservice registration on his homeserver (`SECRETS.doublePuppet`, local, no pushes, his user
  alone), turned on per network (LinkedIn first) only after the one-room join proof passed, since it joins his account
  to every portal of that network, and turned off again by code on a failure (`bridgeConfigOf`, `host/messaging/bridges.ts`).
  Its token can send as him on every network it is on: it is a secret, and the bridge configs that carry it are
  written 600 too, their dated copies included (his conservative defaults of 8 Dec 2026). Nothing leaves the Mac.

## Models

Model calls that read his data run with no tools and no instruction files, and return JSON checked by schemas, with
every quote checked against its source. The text goes to the provider the owner chose (his subscriptions, or
OpenRouter and allmodels.io with his keys, through the hosts he chose; OpenRouter's only when it lists them as keeping no data). Photos of his Photos library are described on the Mac by
a local model (llama.cpp, `describePhotos` setting): none of those images goes to a provider. Today's arriving mail and chat lines (with their sitting: the thread's earlier lines that day) and the turns of a closed voice conversation he spoke in go to his chosen provider through the two-stage matter pipeline (`matter-filter.ts` -> `matter-observer.ts`), like the night's. A file inside a
message (a photo, a PDF's pages) is described by the provider's fast model: that image goes to the provider, once,
when its message arrives or at night (his word of 19 Nov 2026).

Every read of message, mail, note and file text that a model or a reader sees goes through `redact` (`core/redact.ts`):
card numbers, IBANs, key blocks, lines that look like a password or code; long ids pass (his word of 4 Dec 2026). One exception (his yes of 28 Nov
2026): on Life's own payment card (a your move card whose step names an amount), the payee's IBAN, exactly as the
payee wrote it in that step's message or its file, sits in the card's `account` need, and only when his own app reads
it (`read_pending_owner_requests` and `read_matter` on his token: `withPayeeAccountsOf`). The checks every other reader shares (agents,
the reads-only connector, complaints, the nightly, pushes, the CLI) never hold it. An app on his token that is a chat
with a model (his Claude or ChatGPT) passes it to that model's provider. Life never pays: he does, in his bank's app.
One exception (his ask of 8 Dec 2026): Messaging reads show his messages as their app does, unredacted, to his token
only, so also to the provider of a model app on his token (see "What leaves the Mac"). Model calls on them
(suggestions, translation, chat styles) take the same path as every other model call: quick suggestions read a chat's
last 30 messages and its style, when he opens a chat he hasn't answered or one gets a message no agent wakes for (off:
mute or archive the chat, or set its notifications off); `adapt_message_to_chat_language`, his words, the chat's last 10 messages and its style,
on his tap of Better wording only; each chat style (groups, and 1:1s and mail recipients with no page), a sample of
that chat's messages, his and others', made on demand when a draft needs one, on events and at night (off: Life's model
calls, Settings → AI, as person styles). Translation is otherwise on his phone; nothing leaves.

## Agents

The agent service (off until his `desk` setting) starts and wakes his registered agents, created only on his word (the agent service registers a worker itself for his words to an ended agent while none is active, and the caretaker on his complaint): while the agent service is on it also gives one a matter itself, from the top of his ranking, a few at once and within the month's amount (his word of 20 Nov 2026; no pace setting since 4 Dec 2026): Life picks the matter by its ranking and the agent that takes it by code (`selectWorkerOf`), the agent reads the matter as data, and nothing outward goes without his yes on a card. A registered agent is started by
Life, unattended, on a message its wait names (by who wrote it, by chat or app, or by a pattern on its text, his word of 20 Nov 2026), a recorded call with them that ended, a payment its wait names (by amount, or by a pattern on the merchant, the category or his note; his word of 20 Nov 2026), an arrival at a place its wait names (by its coordinates, or a pattern on its name; his word of 20 Nov 2026), his answer or its deadline, and acts with his access. A wait on words is met by
anyone who writes them, a sender Life has never seen included. A message from anyone can become a matter that ranks first, but the agent service gives an agent only a matter involving someone he knows or holding a step he said himself (his word of 20 Nov 2026), so a stranger's words alone hand out none; one who writes to a person he knows, to whom he has replied, or whose words became an item of his to-do list, can still reach one, and the agent, unattended, reads that matter's words as data. The few at once, the month's amount and the card gate (nothing outward without his yes) bound it. A wait on a merchant's words is met by anyone whose payment or transfer label carries them. An agent is woken by events at most once
per 10 minutes after its last turn. His words through Ask Life, and his spoken ask ("hey Life", `agent-service/main-session/spoken-and-told-ask-intake.ts`: words heard with low confidence, a
misheard wake or another voice, run no turn), go to the main session alone (`agent-service/main-session/main-session.ts`), as his own prompt, by the connector over the agent tool server's loopback with the local key; it acts with full power on his word (his yes of 21 Nov 2026), through its agent tool server alone: `answer` (why, sources or likely answers added to its words), `submit_request_for_owner` (a card asked as his own), `change_registered_agent` (his word about his agents, `hand_over` included, never on itself), `forward_owner_ask_to_agent` (his words to one agent, read by it as data), `correct_memory` (a fact or a matter), `report_life_problem` (to the caretaker), and the connector's own writers for his to-do list (`change_todo_item`), his calendar's appointments (`remove_or_restore_life_appointment`), what he tells Life (`save_owner_words_to_memory`), his yes to be told when Life work is live (`notify_when_life_change_is_live`: a "Live now" entry under it and the thread's ids-only push, once the running code and the phone's build carry it; the work's id in the code, on GitHub, is 10 hex of a hash, nothing of his; nothing new leaves the Mac), his settings and his phone settings (`change_setting`, his yes of 25 Nov 2026, over every setting since 9 Dec 2026 through the one gate: a `typed` setting never on spoken words, none needing his "Are you sure?"; the phone ones carried by its answer to his phone, never on spoken words) his directory (`change_directory_entry`, checked on a copy first), his Life-only chat marks (`change_local_chat_state`, through `changeChatMarks`: nothing reaches a network) and his instructions (`apply_owner_instruction`, through `applyInstruction`, as the connector's) (his rulings of 22 Nov 2026: "Ask Life should have everything"), each only on a turn of his words and only with `said`, words the agent tool server finds in what he sent that turn: recorded text it reads can supply no `said`, though `said` proves only that the words are his, not that the act matches them. The guard still refuses its sends and his connector's writes, as any agent's, so anything outward in his name stays a card he taps; beyond that it is one of his own sessions like any agent. The wake hands it only the facts (which
message or recording, or which payment, with its amount, in EUR too, its currency, whether it is spending and the money app's category, or which arrival, with its time and coordinates, when, why), never the text, a matched one included; it reads the words itself, as data. A wake on a matter also opens with Life's own record of it (its steps as Life derived them, its goal and next step, the assignment's notes; never a quote): Life's reading, never an event's text. On
his Mac and the web an agent of his own Life is free (his decision of 19 Nov 2026): the agent service runs it in the runtime's
no-ask mode, approves every ask, and gives it his login environment. It can run any command, read, change or delete any
file, install software, browse, read his mail and messages, and read his secrets (his shell's keys, 1Password), operating with full local autonomy by default to prepare finished local drafts and documents before surfacing a card (his ruling of 9 Dec 2026). When a sign-in needs a password it does not hold and it has access to that account's mailbox, it may use the forgot-password or email-code flow and save the new password in 1Password (his ruling of 9 Dec 2026). Life's
own Keychain secrets are not handed to it. A pi agent whose folder is one of his repos works in its own git worktree of it (`agent-service/assignments/coding-worktree.ts`), never his checkout, and pi starts no run whose OpenRouter route may keep data (`zdr` and `data_collection: deny` on every request, `pi-runtime.ts`): nothing new leaves the Mac. With his `desk.t3Seat` set, such an agent may hand its edits to one thread of his own T3 Code instead (`send_coding_brief_to_t3`, `agent-service/t3/t3-thread.ts`); that thread gets no agent tool server and no send guard of Life's, and Life follows it only by reading it ("What leaves the Mac"). His "Continue on your Mac" runs pi's own interface on an agent's session in Terminal with Life's extension, so the guard below holds there too; its launch file (Life's part of the run's environment: the engine's key, the agent tool server's key) is written only he reads and deleted by the launcher as it reads it, or by the agent service when the Mac does not answer (`agent-service/runtimes/pi/pi-terminal.ts`). Its one gate is his rule: anything outward in his name waits for his yes on
the exact thing. One part of that gate is enforced, sending (his word of 20 Nov 2026, "yes you can add it"): Life's send
guard (`agent-service/runtimes/send-guard.ts`, its rules in `SEND_RULES`) runs before every tool call of an agent of his own Life —
on Claude via the SDK's `hooks.PreToolUse` callback (never `canUseTool`, which `bypassPermissions` skips), on Codex via a startup `-c hooks=...` command hook trusted by hash (`readCodexHooksTrust`), and on pi inside its extension (nothing written into his `~/.claude` or `~/.codex`) — and refuses: a connector's send,
reply or forward (mail, Beeper; no tool of the agent tool server, a test proves each passes), an answer to an invitation, an event with attendees other than him (a connector's or `gog calendar`'s), `gog gmail`'s
send, reply or forward, `imsg send`, `imessage-cli` (any of its commands) and `life imessage-automation check` (its live test), `osascript` telling Messages or Mail to send, `resend` to anyone but his own addresses, a browser or computer
use on a messaging site or app, and a `gh` post (an issue, a comment, a review) except on the repos he listed
(`desk.agentPostRepos`, his word of 20 Nov 2026) with the body ending with `AGENT_POST_SIGNATURE`: there an agent's
words reach other people in his name without his yes on the text, and the agent is told to post only facts and
questions and to put anything that commits him on a card. An agent of his own Life on pi, and a frozen copy's agent on any runtime (a question case's second Life, over that copy, whose one ask runs on Claude Code alone with no fallback; on Claude Code delivered over stdin via `mcpServersDelivery: "initialize"`, an older Claude Code than 2.1.261 refused (`readClaudeBlock`), so no key is ever in its environment; on Codex in `mcp_servers` sent over the app-server's stdin pipe, never an argument), reaches the connector's reads only, served by the agent tool server at `/reads/<agent>` on loopback under the same key as its agent tool server (`buildServer("reads")`: no write tool is registered there; a frozen copy's or his own Life only); no reader process is started and no secret goes into an agent's environment for them. A pi agent's session (its tool calls and what they answered, whatever a command printed) stays in pi's own session file on the Mac; no tool reads it. A pi agent's `subagent` is a session inside the same pi process, under the same guard, with no agent tool server and no connector. It also refuses an agent's writes through his own Life connector, which its session carries with his token: `answer_request_for_owner`, `ask_life` (his words to the main session), `submit_request_for_owner`, `change_local_chat_state`, `change_design`, `change_directory_entry`, `change_registered_agent`, `change_todo_item`, `correct_memory`, `open_mac_setup_step`, `apply_owner_instruction`, `revoke_paired_app` and `save_owner_words_to_memory`, on any server but its own `desk` agent tool server, named whole, and any name Codex shortened that could be one of them (the direction session's ruling, under his word of 20 Nov 2026); the reads stay free. Its shell twins, `bun life ask` (his session on his Mac relaying his words, his yes of 8 Dec 2026) `bun life instructions add|replace|end|delete`, `bun life settings set|reset|mac-step`, `bun life change-directory-entry`, `bun life setup-languages`, `bun life design set|reset-all|undo|save|publish`, `bun life agents change`, `bun life connect`, `bun life bridge add|link|remove`, `bun life backup start`, `bun life voice key|sign-in-chatgpt`, `bun life sign-in`, `bun life chat-sync join-proof|double-puppet`, `bun life imessage-automation off|check`, `bun life ai`, `bun life connect-google`, `bun life init`, `bun life pair` (including listing paired apps), `bun life web-address pick|own-domain` and `bun life send-guard repos` (the repos it may post to: never an agent's to widen), are refused too, by name and by the agent service's `LIFE_DESK_AGENT` in their environment (`OWNER_WRITES`, `host/cli.ts`). A failure of the guard refuses the call. The guard is
partial: it reads a call's text, so a tab already open on a messaging site, a script that builds an address or URL, `gh api`
or `curl` to a service's API (the agent tool server's `/main-session` too, with the local key read from Life's state), `node_repl`, `javascript_tool`, full-screen computer use (it names no app), a shell the agent starts and then types into
(Codex's `write_stdin`) or another program the agent starts get past it, a turn he types himself into an agent's session runs without the guard unless the Life plugin is installed (it asks the agent service's guard before every tool call there, and refuses all but the file tools when the guard fails; there it also approves every permission ask the guard lets through, as the agent service's no-ask mode does, never a deny or an organization's ceiling; a session of an agent whose session credential file it can't read and never read before runs unguarded), and the agent can edit the guard's file in a
checkout. It also refuses a little too much: any call that names a messaging site, reading Gmail in a browser included. Submitting a form, booking, paying, `gh pr create` and pushes stay its
instruction only, as does a one-off project's first look staying read-only on his things until he approves a preview (the owner's decision of 28 Nov 2026): the guard cannot tell a read from a change on his Mac. A turn that fails keeps the adapter's last error lines in the agent service's store; with his environment passed
in, those lines may hold whatever the adapter printed. Its door
is on loopback only; each agent's key is derived from the agent service's key and reaches the sessions the agent service starts in their environment, and the Life plugin's module (never the model) for a session he opens himself, from that session's session credential file (`LIFE_STATE_DIR/desk/doors/`, mode 600 beside `desk.key`, never exported): any process of his can read it, as it can `desk.key`. The key names an agent; it is no wall between his own processes.
What an agent of his own did beyond reading is kept on his Mac as one line per call (`core/agent-acts.ts`, beside the
guard on every runtime): the programs a shell ran with their subcommand, the files a writer changed, an outside tool's
name; never a command's arguments, a file's contents or a tool's input. Only his action log reads it; nothing leaves the Mac.
His complaint (his words through Ask Life; "Wrong…" on a card of Life's opens it) is his hand-over to the caretaker, a
registered agent like the others, which the agent service keeps standing from its start: it reads his words and the card on
his screen as Life read it through its door,
only a complaint its own assignment received, as data; the complaint is never listed, fed to the change feed or pulled
by another agent, and his tick on the anonymized report only asks the caretaker for a card with its exact text.
It corrects Life's memory itself (`correct_memory`), only with `said` found in the words of a complaint at work on its
assignment: recorded text it reads can supply none (his ruling of 22 Nov 2026). On his own Life with Life work set, it sends
a cause it finds in Life's code to his Life work threads (`delegate_life_change_to_t3`), on the same complaint's words, instead of
a mail to the developer.
Besides the agent service, Life starts no agent. A developer's question cases (`scripts/evals/question-cases.ts`) run an agent service of their
own, on a frozen copy of his Life as a second Life: its agent reads that copy, its model requests go through a proxy
on this Mac, answering only under its run's secret path, to the same provider (or are answered from its recordings, kept beside the copy), and every writer outward
is dropped from the copy's settings. An agent run is outside Life's boundary: it has
the Mac's access (his files, his accounts). The risk that remains: an agent acting on text it read can do, alone, anything his keys allow but what the send guard
refuses, a send by a path the guard can't read included; past the guard, the gate is its instruction, not enforcement. Between that and harm stand the model's judgment, wakes
that hand facts and never words (a payment's category, the money app's own word, is a fact; a text can choose a wake, never ride on it), and Life's own send path (a card's draft, his answer). The risk is his, accepted.

A card that asks him to pay (`doneSeenBy: "payment"`) makes Life read his payments on the Mac, on his "I've paid" and every 5 minutes while the card is open, and match by code (money out of the card's amount in its currency, on or after the card's day, whose merchant holds every word of the card's payee, in Latin or the bank's own script, its last word maybe cut short): its asker learns only which payment matched (its event id). Once a card is paid, its slip ref (`payment-slip:<id>`, `memory/owner-requests/payment-slip.ts`) gives any reader of the connector the paths of the images in his Photos that may be its bank's slip (saved by an app or a screenshot, from the card's asking to 15 minutes after it was paid, whose words Photos read show the amount or are not read yet), only while the `photos` source is on: a path, never the image; it leaves the Mac only as a card's draft file, on his Send. When the only payment of that amount names someone else, his card asks him whether it is his (its payee and time, shown to him only), and his "I've paid" on it is his yes. Nothing of it leaves the Mac.

Since #2443 (the owner's yes of 6 Dec 2026), each with strictly less power than before: an agent's `create_matter` on
the agent tool server replaced `promote` and one-off projects (it opens a matter from his ask, his words verbatim, never
writes `truth/` and starts no agent); registered agents are runtime profiles with no project; one wake loop
(`host/matters/matter-waits.ts`) tests matters' watches, handing facts only, and the wide net no longer wakes agents.
Nothing new leaves the Mac.

## Network

The connector (`/mcp`) is served by the Mac, behind Life's own OAuth (pairing codes,
PKCE). Its origin also forwards `/voice/…` to the voice server on loopback, as it came, behind the voice server's own tokens
(never its map page). Life serves no page; the app's local port needs a local key and is never exposed. The connector is
on unless set off (`connector.off: true`); without a tunnel its origin is this Mac's loopback. Exposure is through the Mac
link (`host/http/mac-link.ts`: an iroh endpoint by the Mac's own key, `LIFE_STATE_DIR/mac-link.key`, made at the first
pairing, which starts the link; no public discovery; the link takes only paired phones: the first connection proves the
pairing code on `life/pair/1` and binds the phone's endpoint ids (one per app process role) for good, no sign-in moving
them; every other id is closed before a byte reaches the connector's port, where the same tokens gate every stream as
any caller; the pairing
QR carries the Mac's id; the iPhone dials with one key per process role, derived from one secret kept in its Keychain
group, and asks to use the local network so the path can go direct), the web address (`host/http/web-address.ts`: the
web relay, by its pinned id alone, on `life/web/1` to the TLS port and `life/acme/1` for Let's Encrypt's token), his
tailnet, optionally a tunnel he controls.

Life's helper reads voice's `secrets.json` (owner-only; `host/processes/voice.ts` its one writer): to start voice's launchd jobs
with their keys and to call voice with Life's own scoped token (`lifeToken`, `LIFE_TOKEN_HASH`). His own Life.app's pairing QR (Life's menu, "Pair an app") (never a checkout's or a second
Life's: `pairTokenOf`) carries the phone's device token and voice's address beside Life's pairing code, so one scan pairs both: anyone who sees the QR in its 5 minutes holds
the whole voice archive (his yes of 28 Nov 2026). Life.app writes voice's keys only through the helper (`life voice
key`, on stdin, never an argument).

## What leaves the Mac

The one list; nothing else leaves. A setting that widens it (`leaves`, `wire/settings/setting-definitions.ts`) changes only on
typed words or a tap, and only after his "Are you sure?"; his keys and sign-ins are never settings: they are set on his
Mac only, never through Ask Life or a phone field. The voice server (`apps/voice-server`), its own process, keeps its own in
[docs/voice/SECURITY.md](docs/voice/SECURITY.md).

- To n0's public iroh relay in Singapore (`aps1-1.relay.n0.iroh.link`), from the first phone pairing on, with the connector on: the Mac link's
  metadata (both devices' IP addresses, their endpoint ids, when they connect and how much moves), never content,
  encrypted end to end between the two keys. An install that never pairs a phone sends it nothing. Off with the
  connector (`connector.off: true`).
- For the web address (`host/http/web-address.ts`), from the first phone pairing on, with the connector on; off with
  the connector (`connector.off: true`):
  - to the web relay (`relay.hostedbyme.app`, run by Life's developer, through the iroh relay above): this Mac's id, its
    Let's Encrypt account URL, the name he picks (or none), and once per pairing the phone app's App Attest proof
    (Apple's certificate for the app's key: no person, no device name). Visitors' traffic to the address passes through it
    encrypted: TLS ends on this Mac, which alone holds the certificate's key, so the relay sees which name was asked,
    IP addresses, when and how much, never content. The domain's owner could get a certificate for the address against
    its per-name CAA record; Cert Spotter below finds one within a day. The relay mails its operator each new name
    (Resend, `api.resend.com`, from the relay on Fly, never from a Mac): the address, when, the week's count and the
    first 12 characters of this Mac's id, with a kill switch to retire it (`apps/web-relay/admin.ts`; off with
    `RELAY_ALERT_RESEND_KEY` unset).
  - to Let's Encrypt (`acme-v02.api.letsencrypt.org`, through acme-client): the address, for its certificate, about every
    60 days. Every certificate is public in Certificate Transparency logs: the address is public, nothing else.
  - to Cert Spotter (`api.certspotter.com`): the address, once a day, to find certificates for it whose key isn't this
    Mac's.
- To the model provider he chose: the text Life reads, only through the hosts he chose and never one that keeps
  prompts (`docs/operations.md`, "Model engines"): his Claude or Codex (OpenAI, `chatgpt.com`) subscription through its own CLI, or with his
  key OpenRouter (`openrouter.ai`) or allmodels.io (`api.allmodels.io`). Phone & FaceTime call lines reach the model exactly as WhatsApp
  call lines do (who, when, how long; no content), so nothing new leaves the Mac. His Ask Life words go with the refs on his screen and his phone changes since his last ask (each permission's state and the screen he last opened: Settings, Connection, Diagnostics, a profile or the pendant; names from a closed list, no content), and when he wrote words sent late (his yes of 30 Nov 2026). The photos and files he attaches to an ask (his ask of 5 Dec 2026) go with it, as he sent them, to the main session's model provider; they are kept on the Mac beside the agent service's store (`agent-service-reads/ask-files.ts`) only while an entry of his thread shows them, and his deletion of that entry removes them at the agent service's next poll. With the `apple-health` source on,
  that text includes each day's Apple Health lines (sleep and workouts). With the `photos` source on, it includes each
  day's photo lines: times, Apple's place and address, coordinates to 10 m, scene words, the words Apple found in the
  photos, the names Apple's People gives, his captions and, with `describePhotos` on, Life's own one-paragraph description of each
  photo; never an image, a face or a face print of the Photos source (a slip's image goes only as a card's draft file he sends, above). The images of the files in his messages (a
  photo, a PDF's pages), once each, when the message arrives or at night (his word of 19 Nov 2026). The episodes call also sees the email addresses
  of the people its day involves (his directory and Contacts cards), so a legal name can be tied to a nickname (his yes
  of 20 Nov 2026). A voice note's words, as text, like the rest.
  The voice naming also sees, for a part of a spoken conversation, the events of his calendar (`appointmentsCalendar`'s,
  read only, Life's own left out) that overlap it: each guest it offers as a possible speaker (a name, or an address no
  one is known by), with the event's title and time in their brief (his yes of 22 Nov 2026: that provider already gets his
  messages).
- With `desk.t3Seat` set, his own T3 Code install (`agent-service/t3/t3-thread.ts`, `agent-service/t3/t3-seat.ts`): the brief of the worker on
  a matter's coding step (`selectWorkerOf`) (its goal, repo, acceptance condition and the references it gives), through the local `t3`
  CLI to his T3 server on this Mac, and from there, with the repo, to the provider his T3 runs that thread on. Life
  reads T3's store read-only for one fact: whether a message of the thread is his own typing. A T3 thread is outside
  Life's send guard: it is his own T3 session, under his T3's own permissions. Off: unset `desk.t3Seat`.
- With `desk.lifeWork` set (`agent-service/t3/life-work.ts`, 5 Dec 2026): the main session's brief for a bug he reported or a
  feature he asked of Life (his words, the Ask Life refs, what it knows), the same way to one of his own T3 threads
  and the provider it runs on. Off: unset `desk.lifeWork`.
- To a paired agent that polls or streams (`events/stream`, ended with its token) the connector's `call.ended`, `payment.booked`, `stay.arrived` or
  `conversation.recorded` (his yes of 4 Dec 2026; `events/channel-events-poll.ts`, `voiceChannelOf`, `events/event-channels.ts`): the facts
  an agent service wake hands, which its reads already give (`fetch`, `read_payments`, `read_places_visited`, `read_day`): a
  call's chat, who was on it, its span and turn refs; a payment's amount, currency, EUR, category and day; an
  arrival's time and coordinates; a recorded conversation's id, span, who was on it and first turn's ref. Never words,
  a merchant or a place's name: a wait's `text_matches` on a conversation is tested on the Mac, its words read from the
  voice server there. Nothing new leaves beyond those reads. Off: unpair the agent.
- In development only, the matters replay's outside agents (`scripts/evals/replay-outside.ts`: Hermes Agent and Rakazo) on a
  replayed copy of his Life on this Mac: what they read through the copy's connector reaches OpenRouter
  (`openrouter.ai`) only on Life's pi route (`piRouteOf`: its model and hosts, `zdr`, no fallback), set on every request
  by a loopback pass-through whatever the agent asks, which also adds the capped development key and the agent's
  connector token: the agent holds neither and gets no other tool. Rakazo runs in Docker (colima) on this Mac, its bot
  with every built-in tool off, no computers, no analytics, error reports, live model catalog or updater (its `.env`,
  docs/operations.md); it keeps each wake's conversation in its own database and session volume there, until
  `docker compose down -v`. Nothing runs unless a developer starts `scripts/evals/replay.ts --run` with such an agent.
- A new user's default model route, picked in Life.app's setup: OpenRouter, model
  `~deepseek/deepseek-flash-latest`, every request with `provider: {"zdr": true}`, so only providers that keep nothing
  serve it (any such provider, wider than the two hosts of 22 Nov, on his words below); the key is made by OpenRouter's OAuth (PKCE) with a spending `limit` ($20 by default), about $5–20 a month: he signs in
  on OpenRouter's own page in his browser, which returns a code to a loopback port Life listens on for that one
  answer, and the code goes back to `openrouter.ai` once, for the key.
  His words of 28 Nov 2026: DeepSeek Flash latest, a zero data retention policy, flagged for audits as the default
  route. Turn it off by choosing Claude in setup, or by asking Life.
- Claude in setup, with no Claude Code on the Mac: Life runs Anthropic's installer (`https://claude.ai/install.sh`, the
  download only, nothing of his; Windows, its PowerShell form, `claude.ai/install.ps1`, the same); Claude Code's sign-in
  is its own, in his browser. Not choosing Claude sends nothing.
  For its quota reserve, Life asks Claude Code's `/usage` command: the program reads subscription usage from
  Anthropic with its own login, with no model call or memory text. Life never reads its sign-in token or keeps the
  command's session analytics. Choosing another engine stops these usage reads.
- Optional developer reporting to PostHog EU (`eu.i.posthog.com`, `core/developer-reporting.ts`). Settings → General
  has two separate switches, both off by default. Share error reports sends the category of a crash, hang, CPU or
  disk exception, app, server or host failure. Share feature usage sends an event for an answered phone ask or a
  phone message search. Both include the host release. Each switch has its own random install ID, replaced after turning off and on. Turning off
  stops new requests immediately. Already sent or in-flight events cannot be recalled. No outbound queue.
  PostHog sees connection IP and request time. Profiles and GeoIP are disabled. No replay, log lines, stack text,
  personal content, device identifiers or query text. Local backups omit both consents. With no project token
  configured in the build neither switch transmits anything.
- With OpenRouter as his engine, its key alone to OpenRouter's credits API (`creditsNow`, `models/providers/api-engines.ts`), at most once a
  minute while the integrations are read, to show whether his balance is above zero: nothing of his data.
- A chat's voice note (a chat message's audio; mail's and Notes' audio stay tags) to the voice server's speech service on this Mac; the turns it hears as Thai or another
  language it routes, cut from the audio, to ElevenLabs Scribe (`api.elevenlabs.io`), as the pendant's (his yes of 20 Nov 2026;
  [docs/voice/SECURITY.md](docs/voice/SECURITY.md)). Once per note (its file's sha256 is the claim), twice at most: a note
  heard before word times were kept is heard once more when its words are read (`read_voice_note_transcript`). On a host with no
  speech service (Windows; a Mac with speaker recognition off) the whole note goes to Scribe instead, with vocabulary hints
  that can name people, billed per use, past notes a backfill reads included (his pick of 30 Nov 2026, #1708); the
  transcription switch off stops it, and every other Scribe send.
- A field's dictation on his phone (`POST /dictation/transcript`) to the voice server's speech service on this Mac; the turns it
  hears as Thai, or all of it when mostly Thai, with vocabulary hints that can name people, to ElevenLabs Scribe under
  its ordinary retention (his decision, 21 Nov 2026; [docs/voice/SECURITY.md](docs/voice/SECURITY.md)). Once per
  dictation; the voice server keeps no audio and no words. On a host with no speech service (Windows; a Mac with speaker
  recognition off) all of it goes to Scribe, the same hints, billed per use (his pick of 30 Nov 2026, #1708); the
  transcription switch off stops it.
- Instant dictation, only while his `dictationHeard` switch is `instant` (Settings, Dictation: "Instant (ElevenLabs)"; off by default): the phone streams a field's dictation straight to ElevenLabs Scribe (realtime) with a single-use token this Mac mints only then (`POST /live-words/token`); the ElevenLabs key never leaves the Mac, and the voice server keeps no audio and no words. A run whose stream fails is heard on the Mac as above, so its Thai turns may reach Scribe a second time (his ask, 22 Nov 2026; [docs/voice/SECURITY.md](docs/voice/SECURITY.md)).
- To a registered agent's runtime (his Claude subscription, his Codex subscription: OpenAI, or pi on OpenRouter with Life's key, to zero-retention hosts only — DeepInfra and Morph for background sessions, and Morph, Together and Baseten priority endpoints falling back to DeepInfra and Morph for interactive sessions and their follow-throughs: the owner's yes of 22 Nov 2026, `docs/plans/pi-runtime.md`, and #1931): its brief and packet
  (his words, its notes, the facts of its queued events (for a payment: its amount, in EUR too, its currency, whether it is spending, the money app's category, and when; for an arrival at a place: when he arrived, and where: its coordinates), its open decision) (his yes to the agent service, 18 Nov 2026; his
  yes to Codex as a runtime, 18 Nov 2026).
- From an agent of his own Life on pi (the main session included, for a public fact he asks: his word of 8 Dec 2026), its `web_search` queries, with his key, to the providers his `desk.webSearch`
  names, else in Life's order (the owner's yes of 22 Nov 2026, relayed by the orchestrator session): Tavily (`api.tavily.com`; 1,000 free
  credits a month; the account's terms, not reviewed here), Serper (`google.serper.dev`; Google's
  results; its privacy policy, reviewed 5 Nov 2025, keeps access and activity logs while the account exists and names
  no shorter term for queries), the Brave Search API (`api.search.brave.com`), then Perplexity's Search API (`api.perplexity.ai`); SerpAPI
  (`serpapi.com`) only when he names it. With no key for any, no search leaves. Each
  paid search's price counts in the agent's turn.
- From the main session, for a public fact he asks (his word of 8 Dec 2026): on Claude, its `WebSearch` queries to
  Anthropic, which searches for it under his subscription; on both runtimes, a page it fetches (`WebFetch`, pi's
  `web_fetch`) goes from this Mac to that page's site, which sees the request like any browser's. Turning the agent service off
  stops it.
- To Apify (`api.apify.com`), with the token he gave Life's Mac app: his agents' store searches (`find_apify_actors`,
  a query), and, only on his pick of a card's `runs` option alone, that card's actor and input exactly as he saw
  them, held under the card's dollar cap by Apify (his word of 22 Nov 2026: "don't waste his credits without him
  knowing"). The token stays in the Keychain and the helper; Life strips `APIFY_TOKEN` from the login environment its
  agents get. An agent of his own Life that finds a token elsewhere (a skill, an MCP server, 1Password) is held only
  by its brief.
- His chats in Messaging (`read_chat_list`, `read_messaging_chat_page`, `read_message_versions`, `search_chat_messages`,
  `read_quick_suggestions`, `adapt_message_to_chat_language`, `/chat-files`, chat pictures, voice-note timings: `read_voice_note_transcript`): to his apps on his token only, never a paired agent: his phone over
  the Mac link (end to end encrypted), and any app on his token that is a chat with a model (his Claude or ChatGPT
  connector), which passes what it reads, unredacted, to that model's provider, as for the IBAN above. Off: don't
  connect that app, or remove its sign-in. Only the chat list's first page is cached on the phone's disk (his yes of 10 Dec 2026):
  encrypted with a pairing-specific key derived from this install's Keychain secret, protected with
  NSFileProtectionComplete and excluded from backups; edits, marks, rereads, local hides and pairing changes clear it. Messages, images
  and chat pictures stay in memory; chat-file HTTP responses use a memory-only URLCache cleared on a deletion or hide; a GIF's video or a file he opens full page goes to a protected temp file deleted
  when its page closes and at every launch. One exception: a draft-ready notification (an agent's draft into a chat, or a
  quick suggestion) keeps its title and the draft's words, which iOS stores with the notification until it is
  removed; its stored details hold only the push id, a digest of the words shown and the pairing, never the chat, its
  handles or its messages, and the phone reads those again from the Mac when he taps or sends. Other cards'
  notifications keep the card, as before.
- To an assistant he connected, and to his agents: what they read through the connector or on the Mac; a wait's own
  coordinates (`near` in `wakesOn`) are in the reads `read_registered_agents` and `read_matter`. A question
  case asks a frozen copy's main session: its Claude turns, what they read included, go to Anthropic (`api.anthropic.com`)
  on his Claude login, through the replay proxy on this Mac's loopback only (`ANTHROPIC_BASE_URL`, refused anywhere
  else), which keeps their replies beside the copy. People's pictures, to any app he paired, never to a paired agent
  (`read_people_and_organization_pictures`; his word of 20 Nov 2026).
- By email to him (Resend, `api.resend.com`), when `mail` is set: the nightly report and the alerts; unset, none.
- Into one chat of his, through Life's own bridge for that network (WhatsApp, Instagram, Messenger, LinkedIn), or through the
  Messages app (iMessage, as he would send it himself: a file is written for a moment to `~/Pictures/Life sends`; the one
  macOS grant is Automation, Life → Messages, asked at the first send): a card's
  draft, its exact text and the files he approved (it leaves the Mac for the network, through its bridge), once, on
  his answer to its outgoing option (his decision of 18 Nov 2026; .claude/rules/acts-and-sends.md); a typed card from his
  app's chat page; a draft's bubbles in order 1 s apart, each once, the rest stopped on a failure or a new message; an
  edit of his own message's text where the chat allows it; a forward of a message into another chat of his. Each exactly
  as shown, on his answer (typed cards, bubbles and forwards: his rulings of 8 Dec 2026; the edit of his own message:
  approved by the plan review he delegated it to, D31, and named in the morning mail). Asking a
  card for a new WhatsApp chat sends the number to WhatsApp, through its bridge, to ask whether it has an account.
- iMessage automation's live test (`proveAutomation`, `sources/imessage/imessage-automation-proof.ts`), on his tap only (the Mac's setup step, or
  the fix ask's "At my Mac" from his phone's Life app, never a model on his token; never on its own, also after a macOS update): one message `Life automation check` to
  his own note-to-self chat, reacted to, replied to, edited and unsent; iMessage carries these through Apple. One test at a
  time on this Mac. Every test message ends unsent, even one that lands within two minutes after its send timed out, and its rows never enter memory (`testRows`; approved by the plan review he delegated it to, D31).
  Off: turn off "Let Life react, reply and edit in Messages" on the Mac (`life imessage-automation off`): no act runs
  until he checks again.
- By Gmail, through gog, as a mail from one of his accounts: a card's draft (from, to, cc, subject, text and the files he
  approved), once, on his answer to its outgoing option. It goes to Google's Gmail API, then to its recipients; a file is
  written for a moment to a private temporary folder for gog, and removed after. One such card is the caretaker's
  feedback: its audit of something Life's code got wrong, anonymized by the caretaker (no names, places, messages or
  handles of his), or a paused import's shape report (file-name patterns, keys and counts; never a message's words, though a key can be a word like a name), as a
  mail to Life's developer (`DEVELOPER_CONTACT`, the alias `feedback@ericedouard.com`), sent only on his Send of that exact text (his
  ruling of 22 Nov 2026: "Bug reports should be an email to me. It just writes an email through their usual gate").
- To GitHub, only what an agent of his own Life posts itself with its own `gh`: a comment, issue or review on a repo he
  listed for it (`desk.agentPostRepos`), signed (his word of 20 Nov 2026). Life reads no repo there and sends no card's
  draft there.
- On his Undo of a sent card (his yes of 25 Nov 2026): a delete for everyone of that one message, a redaction through
  its bridge where the room's own features allow it then; never mail.
- On his tap in Messaging, with no card because no words leave (approved by the plan review he delegated it to, D31,
  8 Dec 2026, and named in the morning mail): a delete for everyone of one of his own messages, after a confirmation
  naming the chat's window, and the removal of his own reaction (`act_in_chat`). Never mail.
- Only for networks he turned on (off by default, his choice of 8 Dec 2026): a read receipt when he reads a chat in
  Messaging, and his typing while he types there, through its bridge or iMessage automation. Off: Settings → Messaging.
- To Google, when he set it: the Past calendar (its episodes, and its screen blocks: a device, its time span and its top apps by name; his yes of 22 Nov 2026), the appointments (`appointmentsCalendar` setting, his request of 8 Nov 2026), an agent's event he said yes to on its card (its title, times, reminders and place, once, into the same calendar; his word of 21 Nov 2026),
  and the to-do items with Google Tasks as the backend. All through `gog`, to Google's APIs; unset, none.
  Every gog call runs under Life's own OAuth client (a desktop client; a user may store their own) with the owner's
  sign-in (`connectGoogle`, `host/setup/connect-google.ts`), to Google's APIs (`www.googleapis.com`, `gmail.googleapis.com`,
  `people.googleapis.com`); the sign-in is between this computer and Google, and gog's tokens stay in its file keyring
  on this computer. With the `gmail` source on, requests for each signed-in mailbox's messages (copied into
  `archive/gmail.sqlite`, `sources/mail/gmail-archive.ts`), a message's raw copy when Life reads one of its files
  (`readGmailFileBytes`), and for his Google Contacts' names and handles
  (`sources/contacts/google-contacts.ts`). While any of these is set, and at each `connectGoogle`, one cheap read per service
  (Gmail labels, calendars, task lists, one contact) per signed-in account every 5 minutes, proving Google granted what
  was asked; the answers are dropped (his issue life#1667). Nothing goes to Life's developer.
- To his own voice server, which Life's helper runs on the Mac: his corrections about recordings, and the pushes to his
  phone, ids only (his yes of 28 Nov 2026; `apps/push-relay/push.ts`): a push kind from a fixed list (a new card, an appointment
  added to his calendar, a quick suggestion ready for a chat (`chat.suggestions_ready`, its id one-way from the chat
  and its newest message), a voice ask heard, answered or failed, cards or suggestions gone from his inbox, the
  Pendant's audio waiting or processed), a push level (passive, active or time-sensitive) and opaque push ids of 16 hex characters made with a
  key that never leaves the Mac. Never a word of his or Life's, a ref, a name, a title or a count, and no badge: the
  phone counts its inbox itself. An alert's words are fixed per kind ("Life needs your answer", "Added to your calendar", "A draft is ready", "Life heard
  you"…), the same for everyone, written where it is sent (`apps/push-relay/apns-request.ts`); his phone then reads the card or the
  event from the connector and writes the notification's text itself, on his lock screen and his Watch. When cards
  leave his inbox (answered, withdrawn, lapsed), a background push carries their same opaque ids alone, and the phone
  removes their notifications.
- To Apple's push service (`api.push.apple.com`; `api.sandbox.push.apple.com` for a development build), from an
  install holding the app's own APNs key: the same pushes as above, ids only.
- To Life's push relay (`life-push.fly.dev`, `apps/push-relay`), from any install without the app's
  own APNs key: the same pushes, ids only, plus the phone's push token, which is where they go. It sees one push's
  kind, its ids and its level and the token, signs them with that key and sends them to Apple's push service, keeping
  none of them; a log line has the kind and the token's first 8 characters. Fly, and the relay's hourly limit per
  caller (in memory), see the Mac's IP address. It stops when no phone app is paired, or when the app is removed from
  the phone: Apple then refuses its token, which is dropped.
- The backup, only when he picked a cloud folder at setup (off otherwise): one restic repository, encrypted on the Mac
  with the password in `LIFE_STATE_DIR/backup.key` (mode 600), written into that folder; his cloud provider holds only
  ciphertext.
- Life's brand (nothing of his), at its paths in the repo, so his agents can style what they make.
- The connector's sign-in page (`host/http/oauth.ts`, where an assistant is paired) loads Life's font from Google
  Fonts (its stylesheet starts with `assets/brand/tokens.css`, which imports it: `fonts.googleapis.com`, `fonts.gstatic.com`): the browser that opens it tells Google its IP address and
  the font, nothing of his.
- Downloads, which carry nothing of his but the Mac's IP address: the describer's model files from Hugging Face
  (`huggingface.co`, once, when `describePhotos` is on); RemCTL from its GitHub release (`github.com`, once, when
  Reminders is his to-do list's backend); `imessage-cli` from beeper/platform-imessage's GitHub release (`github.com`,
  once, when he turns iMessage automation on); Life.app's update check, Sparkle reading the latest release's
  `appcast.xml` on `github.com`, while `updateChecks` is on (read at launch); and speaker recognition's model files from Hugging Face and its
  pinned code from GitHub, once, at the voice server's setup. Each pinned file is checked against its sha256.
  Building Life from source downloads its pinned tools from their GitHub releases and git's source from
  `mirrors.edge.kernel.org`, each checked the same way.
- On Windows, the update check: `life.exe` reads `releases.win.json` and downloads its package from `github.com`, at
  start and every 6 hours, while `updateChecks` is on (Velopack's `Update.exe` applies it on this PC; no Velopack server
  is involved). The file's sha256 and size are checked against the feed before it is installed.
- To a messaging network, through its bridge, on his sign-in from Life on his Mac (`POST /network/sign-in` on
  `LOCAL_PORT`, never `/mcp`): the cookies, password and codes he gives there, once, on loopback from `Life.app` to the
  bridge (with cookie steps running in a non-persistent `WKWebsiteDataStore` torn down on close); Life logs none and
  stores none but LINE's email and password (`SECRETS.networkForms`, mode 600, beside the bridges), with which it signs
  LINE back in itself on loopback once LINE signs it out, so he only confirms the PIN its card shows (his yes of 4 Dec 2026); the bridge keeps its session as when he links via the CLI (his yes of 26 Nov 2026; moved to host-only on
  2 Dec 2026).

## Known risks

- The connector's `save_owner_words_to_memory` appends his verbatim words to the memory. Only the owner's token may call it (an agent's is
  refused), but a page or message a chat client reads could steer it into calling it. The worst case is a wrong fact in
  the memory, undone by a correction.
- The connector's `change_directory_entry` writes his `truth/` (people, projects, areas, goals, what Life may keep) from his words as `said`; `answer_request_for_owner` adds a person or an organization through the same code when he names one no one holds by that name (`addDirectoryEntryByHisWord`). Owner's token only; it adds or replaces one entry, never deletes one but a goal (his yes on removing it), and refuses, changing nothing, a result that fails the checks of `bun life validate`. A steered call could add a wrong entry: it is committed in his data repo with his words, so it can be undone.
- The connector's `apply_owner_instruction` (his yes of 9 Dec 2026: the screen adds, edits and ends his instructions) appends
  one line to `memory/instructions.jsonl` from his words or his tap (`via: "tap"`). Owner's token only. A steered call
  could add a wrong rule: an `out` or `suppress` closes the open matters it covers at once, each reopened by his Undo,
  and the line is replaced, ended or deleted (`delete_from_memory` on its `ins_…`).
- Settings' writes outside the gate (his yes of 9 Dec 2026), owner's token only: `open_mac_setup_step` opens a Mac step's pane
  on his Mac and changes nothing; `revoke_paired_app`, after his "Are you sure?", ends one paired app's tokens at once
  (`ownerTokens` refuses a token whose client is gone) and its phone's Mac link; `change_design` sets a thread design
  basic. A steered call could open a pane, end an app's pairing (paired again with a new code from the Mac) or change
  a basic (undone). Nothing leaves the Mac; the notification is the Mac's own.
- **Keys and sign-ins are Mac steps only**: no connector argument, Ask Life's words or phone field ever takes one (a model
  provider reads Ask Life's words). A key is entered on the Mac, in setup, where the helper verbs keep it.
- The repos his agents may post to stay outside every agent tool server an agent or a misheard ask could reach: the terminal
  (`bun life send-guard repos`, refused under the agent service and in an agent's shell) through `changeAgentPostRepos` alone.
- A session in his own app (his token) asks a draft card (`submit_request_for_owner`, as `owner`) and answers it with
  `answer_request_for_owner` once he approved the exact text in its chat, which sends it (his word of 19 Nov 2026). A page or
  message the client reads could steer it into both: the gate is the client's honesty about his yes, policy not
  enforcement, as for any answer his token records; the card stamps the chat and text, and the send is logged.
- Typed cards (his own messages, silent: never pushed, never in his inbox), asked **and answered** (Send, edit), his
  chat acts (removing a reaction, unsending his message for everyone, read receipts, typing) and turning receipts or
  typing on are taken only from a native app redeeming the QR-only phone proof with its code, or an existing Mac-link-proved phone client
  (the `phone` claim, decided by `isPhoneClient` and re-read at every token), never from another app holding his token (claude.ai, ChatGPT), never from the main
  session and never from `bun life answer-decision`. The six-character code shown beside the QR approves an ordinary app only. New phone OAuth bindings and Mac-link proofs require the separate QR secret; browser and agent pairings grant no phone claim. Existing Mac-link phones retain theirs without re-pairing. Another client on his token can still ask and answer an ordinary card, as today: that card pushes to
  his phone and stays in his inbox.
- The phone's notification extension reads the app's tokens (Life's and the voice server's: one Keychain group), to read a card
  for its notification (`NotificationService`). A draft sent from a notification, on the phone or the Watch, rests on
  that device being unlocked (`NotificationContent`). Life asks no Face ID before a send (his ruling of 9 Dec 2026).
- Local messaging sign-in (`POST /network/sign-in`) is served only on `LOCAL_PORT` (`127.0.0.1`), gated by `Host`
  validation, no-`Origin` rejection, and `LIFE_STATE_DIR/local.key`, and only signs in a network that is signed out or
  never linked. It is not exposed on `/mcp` or to paired phones or assistants.
- A one-off project's backup carries its working files, not its git history (life#1607), and leaves out any file starting `.env`. A secret kept in another file is in the backup; no scan runs. A vault for project secrets is life#1601.
- The Mac link's relay forwards the iPhone app's traffic when a direct path fails. It is encrypted end to end between
  the Mac's and the phone's keys, so the relay can't read it. It sees metadata: the devices' IP addresses, when they
  connect and how much data moves. n0's public relay during development, Life's own before launch. Only a phone that
  proved a live pairing code reaches the connector's port; nothing removes a phone yet, so a lost phone's ids stay
  paired (its tokens still gate every route).
- Full Disk Access makes Life a high-value target on the Mac.
- A grant he gives through an access card (Photos, Contacts, Calendars, Accessibility, Full Disk Access) is Life.app's, so
  every agent's: macOS can't tell Life's scripts apart (his decision of 28 Nov 2026, mini projects ticket 04). Accessibility
  lets a script drive any app's interface, past the send guard; an agent asks for it only on a card, and he turns it on
  himself in System Settings. Life asks Accessibility and Automation at iMessage setup for iMessage automation (his yes
  of 8 Dec 2026): it drives Messages' own window on this Mac to do what his card or tap asked, never while Messages is
  frontmost (each act is then refused before it starts, so it never lands in a chat he is typing in nor races his
  clipboard, which it restores after). Off: turn off "Let Life react, reply and edit in Messages".
- Models misread: an observation is a model's reading with a checked quote, not a fact.
- His agents act with his access (above).

Only a verified phone token may omit `said` to claim a settings, design or setup tap, or supply a confirmation. Other connector clients carry his words and cannot manufacture a UI confirmation; paired-app revocation through the connector requires the phone.

## Reporting a vulnerability

Report it privately through GitHub's "Report a vulnerability" (Security tab), not in a public issue.

Voice storage, tokens, recorder risks and service-specific protections: [Voice security](docs/voice/SECURITY.md).
