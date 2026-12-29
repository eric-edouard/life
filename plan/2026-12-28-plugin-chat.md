# One side chat on a plugin's own model [DONE]

Created: 2026-12-28
Updated: 2026-12-29
Branch: t3/temporary-plugin-chat
PRs: #6388

## Goal

The owner (28 Dec 2026) wants to talk to a model of his own choice inside Life, through a plugin. His rulings that day, newest last:

- "this should be a user choice": continue this conversation or start fresh; know his situation; have access to Life. The model is his choice, found through the provider's API.
- He does not want several chats in Life. There is one, never a list.
- "I don't want to bypass T3. T3 is our agent's interface layer." "I would want it saved."
- Leaving asks "do you want to delete this chat?". Yes: back to the empty chat. No: "it will just stay there and I can come back to it". "Let's make it minimalist and simple for now."
- He saw the four-screen proposal, with lookup only as the default for access and "build it, full power" as the other choice, and answered "Plan + review + full send". Access is lookup only.

Done when, on iPhone, the Mac app and Android, with his plugin installed: the pill opens the chat, the switches do what they say, a reply streams, Keep brings the same chat back, and Delete removes
its words from the computer. Without a chat plugin nothing changes for anyone.

An earlier version of this plan ran outside T3 and saved nothing. He rejected it; it is in Git history.

## Facts checked

- `life-reads-` threads (`READS_THREAD`) already run on T3 with only Life's two tool servers; the send guard refuses every other tool (`readsRefusalOf`), on every driver. `host_update` and `reminders` are hidden
  reserved roles using it. The agent tool server's `reader` role still writes its own assignment (waits, notes, finish), so this chat gets none of it.
- Pi (1.6 docs) takes an OpenAI-compatible provider in `models.json`, with free-form `samplingParams` added to each request, and a stored key in `auth.json`. Life owns an isolated Pi home (`memoryPiHome`).
- An OpenAI-compatible provider, live with made-up prompts: the model streams, calls tools and continues after a tool result with `provider: {"zdr": true}`; a host without that policy is refused (404). its models endpoint is public and lists them.
- T3 at the pin: `thread.delete` queues `thread-content.purge`, which deletes the thread's content rows and events and leaves a title-less tombstone. Nothing found deletes Pi's own session file.
- T3 runs several instances of one driver, each with its own `environment` and `launchArgs` (Pi: `--session-dir`, `--no-tools`, `--no-builtin-tools`). `PI_CODING_AGENT_DIR` moves an instance's models, key and settings.
- `main-session-fresh.ts` already tells a new session his last exchanges, as data.

## Decisions

1. **Plugin type.** `plugin.json` may hold `chat: { url, secret, model, request? }`: an https OpenAI-compatible base URL, a secret named in `permissions.secrets`, the model picked first, and fixed fields for each
   request. A manifest needs `command` or `chat`; a chat-only plugin starts no process. New capability `chat`. Install approval names the host. The chat is bound to the plugin's `installId`: a
   reinstalled, disabled or removed plugin cannot continue it, but he can still read and delete it.
2. **The provider: one T3 instance of its own**, `plugin-chat`, driver Pi, in one private folder of Life's state (`plugin-chat/`: `models.json`, `auth.json`, sessions). The ordinary `pi` instance and `memoryPiHome` are untouched, so
   neither the model, its key nor "Pi default" is there for any other agent. Life writes that instance through T3's settings when a chat starts and when Life starts, checks the Pi program is there and refreshes T3's
   catalog before it takes a message; if it can't run, the phone says why and sends nothing. This is a dated exception to "Life writes no provider instance", for this id alone.
   - `models.json`: a provider id of its own, the model list read live, `request` as `samplingParams`; the manifest may not set `messages`, `model`, `tools`, `tool_choice` or `stream`.
   - Every other role is refused this instance in `requireT3Selection`, it is left out of Life's pickers, and the send guard refuses a delegated task that names it, scoped or not. T3 picks an
     instance itself when a task names only `driverKind`, so the guard also refuses `driverKind: "pi"` without a `providerInstanceId`, telling the agent to name one. No T3 patch.
   - Launch arguments belong to the instance, not the thread, so Life writes them from the chat's saved Access switch (fixed at the first message) before the first turn and at every start of Life, waits until T3 has
     them, and never while a delete runs. `--session-dir` is always the absolute `sessions` folder.
3. **The turn.** One hidden reserved role, `plugin_chat`, on the existing turn path (`runAgentTurn`), woken only by his typed message in this chat, always `power: "reads"`. Never the `agent_service` door: no assignment tool.
   - Access on: a `life-reads-` thread, launched `--no-builtin-tools --tools 'mcp__life_connector__*'` (or T3's own tools would be in the request), with the `life_connector` door alone, served without plugin tools and plugin action proposals. Calendar and payment reads work as for any `reads` turn.
   - Access off: a `life-no-tools-` thread, launched `--no-tools`, no door armed, and the send guard refuses every tool on that prefix. The request carries no tool.
   - A thread resumes only at its own kind. Its rules are short: who the owner is, that this chat is separate, what the switches gave it. None of the standing instructions, skills or tool texts of other turns.
   - The assignment, turn and log rows hold fixed text, never his words, the answer or a provider's raw error.
4. **The switches**, fixed at the first message and kept with the chat:
   - Continue our conversation: the first message carries his recent exchanges with Life, as `main-session-fresh.ts` builds them. The main session is never told of this chat.
   - Knows my situation: his situation as data, whole at first, then changes, as `situationDigestOf` does.
   - Access to Life: turning it on turns the situation on, since it could read it anyway. With access off and continue off, neither his thread nor his situation is in any request.
5. **What is kept.** T3 holds the words. Life keeps one small record: thread, plugin install, model, switches. The phone reads the chat from T3 through Life. None of it enters memory, search, the action log's words, Ask
   Life's thread or notifications.
6. **Delete.** Mark the record `deleting`, then: stop a running turn, `thread.delete`, check the embedded T3 database (`userdata/statev2.sqlite`) read-only for a deleted thread titled `Deleted thread` (written last) and zero messages. Provider session errors must also be gone. Patch 0019 clears them before the title and prevents late writes from restoring them. T3 hides deleted projections. A missing row counts only after acknowledged deletion and zero messages. Any database error keeps deletion pending. Then remove the `sessions` folder, drop the
   record. Every step is safe to repeat, and Life's start finishes one a crash cut. One chat means one folder: no list of files to keep. "Deleted" shows only at the end; until then the phone says "Deleting…", or that
   it couldn't finish and will try again, and never opens the chat again. The promise is that no program can read it: T3's database may hold freed bytes until it reuses them, and backups made before keep their copy until they roll
   over. `SECURITY.md` says both.
7. **The wire.** Owner apps only (`isOwnersApp`), never an agent or another paired app. One chat plugin can be on at a time: a second is refused with a plain error, so no route names a plugin.
   - `GET /plugin-chat`: the state below, or 204 with no chat plugin and no kept chat. The pill reads it with the thread and shows its row from it.
   - `GET /plugin-chat/stream`: NDJSON, open while the page is. `{"chat": <state>}` first and on every change; `{"reply": "<the running answer's whole text so far>"}` at most every 100 ms; an empty line every 15 s.
     Reconnecting, a second device and a running delete need nothing else.
   - `POST /plugin-chat/send` `{ id: <uuid>, text, model, switches }`: 202. The same `id` twice sends once. `switches` counts only on the first message. 409 while replying or deleting.
   - `POST /plugin-chat/model` `{ model }`, `/plugin-chat/stop`, `/plugin-chat/delete`: 202. A refusal is a status and one plain sentence as text, shown as it is.
   - State: `{ name, model: {id,name}, models: [{id,name}], switches: { continueConversation, knowsSituation, accessToLife }, messages: [{ id, by: "owner"|"model", text, at, ended: "done"|"stopped"|"failed", why? }],
     isReplying, deletion: null|"deleting"|"retrying", unavailable: null|"<sentence>" }`. With no messages, `switches` and `model` are the last ones used. The running answer is not in `messages`.
8. **Screens**, as he saw them: the plugin's name under "Change model" in the pill; an empty chat with three switches and the field; the chat with the model in its header pill, a tap changes it; Back with
   messages asks "Delete this chat?" with Delete and Keep. Dismissing the question stays in the chat. Locking the phone or switching apps never asks. Last switches are remembered. Same on all three apps.
9. **His own plugin stays out of the repo**: one `plugin.json` on his host with his existing key. The docs get a made-up example.

## Not built

Acting in Life, photos, web search, a second chat, history, spending totals in Life.

## Checks

- Manifest: `chat` alone, `command` alone, both, neither, http URL, undeclared secret. Approval pending, disabled, removed, reinstalled: no request goes out.
- All switch combinations: the exact request body and tool list. Access off with an adversarial tool call (Life read, shell, web, T3): refused. Access on: a write, shell, web, T3 or delegate call: refused.
- Another role, his Ask Life picker, `Pi default` and a delegated task, scoped or not, cannot run the plugin's model, on a machine where the plugin's key is the only Pi key too. `request` is in every request, tool rounds and compaction included.
- Routes: agent, other paired app, revoked token refused.
- Delete: after a chat with a unique made-up word, read T3's database after a restart and search every file of a made-up Life's state, logs and temporary folders for it (freed database bytes reported apart); again with a turn running, T3 down, the plugin disabled, and a crash after each step.
- Two devices at once: two sends, a send during Delete. Restart of Life with the plugin installed: both Pi instances keep their keys.
- Restart of Life mid-reply: the chat opens with what was said and can continue.
- Provider 402, 429, no matching host, cut stream: plain words, Try again.
- Phones: empty, streaming, stopped, failed, kept, deleted; light and dark; Duo; large text; Mac window and keyboard.
- Live on his host with his plugin, including Delete.

## Milestones

- [x] Plan reviewed (two rounds; the second's three fixes are in decisions 2 and 3) · D01
- [x] Server, plugin type and delete · D02
- [x] iPhone and Mac app · D03
- [x] Android · D04
- [x] Independently reviewed, findings fixed · D05

After landing, the owner's own plugin is installed and proven live in the private thread (D06), never here.
