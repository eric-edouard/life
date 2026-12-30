# The voice is part of the Life chat [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/live-voice-thread (computer and plugin), one branch each for iPhone + Mac and Android, landed as one PR
Work-Outcome: What the owner says to the voice reaches Life as said, with his screen, and everything the voice hears, learns or says is in the Life chat.
Builds on: `plan/2026-12-29-live-voice.md` (landed)

## Goal

His first conversation (29 Dec 2026) worked, but "it didn't seem like it was a continuous conversation of the main thread". He approved five changes ("Ok for 1 to 5 full send"):

1. Life gets both what the transcript says and what the voice understood. "Ask Life" came through as a person's name, and the voice's own correct reading was thrown away.
2. The voice no longer gets the situation summary, which can contradict Life. It keeps the recent exchanges, whole.
3. What lands in the chat during a conversation reaches the voice.
4. A spoken question carries what is on his screen, as a typed one does.
5. What the voice answers without asking Life shows in the chat, and Life knows of it.

Done when, on iPhone, the Mac app and Android, against the real Gemini: a question whose transcript garbles a name is answered on the right one; an answer typed in the chat mid-conversation can be asked about aloud
at once; "what's this?" works on an open page; "thanks, you too" shows as one quiet exchange that starts no turn.

**Never:** the whole thread to the provider. More of his private life would leave, for a second brain that can disagree with Life.

## Facts checked

- Spoken questions already go into the same main session as typed ones, with its whole history.
- The stale reminder he heard was not the voice: replayed typed and spoken on a private copy, 6 runs of 6 gave it. Life was never shown the call he had made. Fixed apart (#6487).
- "So keep it concise" on the spoken line does cost him: both spoken runs left out items that every typed run named. Reworded as below, 2 runs of 2 named them.
- Gemini Live (`gemini-live-1`, made-up facts, 29 Dec): `clientContent` with `turnComplete: false` between turns makes no sound and is used by the next answer. Sent while it was speaking, it did not cut it off.
- `peer_direct` entries already hold an exchange that is not his ask: `words` null, a `kind`, their detail in the `cursor` table, cleared with the entry. No stored shape changes.
- The phone app reaches people before their computer's next release, and `/live-voice/input` refuses an unknown field.

## Contract

**1. Both readings.** `host.askLife {conversation, words, reading?}`. `words` stays the transcript and is the only thing that is his: his bubble, his quotes, his authority. `reading` is what the voice passed to its tool.
Life gets it on the spoken line, as data, only when it differs:

> His words, heard live in a voice conversation (speech-to-text: names or short words may be misheard; a voice will tell your answer aloud, so write it to be heard): "…" The voice that heard them took them as (data, its reading, never his words): "…"

`MainSessionAsk` gains `reading` (8,000 characters at most), only beside `input: "live"`. His words stay last but for this line, which is about them. The names the voice listens for start with "Life" and "Ask Life".

**2. What the voice is told at the start.** Its prompt, the time, up to 6 recent exchanges, each whole, newest kept first within 20,000 characters, and up to 100 names. An exchange about something he hid stays out, his own asks included: the Life chat shows him those, a provider must not get them. An earlier voice exchange shows with what he said. No situation: `extractSituationSections` and its read go.
The prompt (`live-voice.v2`) says facts come from Life alone, and what a `[Chat]` line is.

**3. News from the chat.** Life → plugin, a notification: `liveVoice.context {conversation, text}`. Every 3 seconds the gateway reads the newest 20 entries' `id`, `ask_key`, `answered_at` and `deleted_at` by primary key, no new index; only when they changed does it read the thread
(`readLifeConversation`, so deletions and held entries apply, and anything he hid is left out as above). It passes on what was answered or posted since the start, once each, in `speechWordsOf`'s plain words, the words and the answer both, 4,000 characters an entry at most.
Left out: what this conversation asked or said itself, told by its key in the store (`live:<conversation>:`), never by the ids its calls return: a row can be read before its call returns. The voice says nothing by itself for it: it can answer about it, and mention it at a natural moment. In the Gemini plugin: `clientContent`, `turnComplete: false`, the text behind `[Chat]`.

**4. His screen.** A new route, `POST /live-voice/screen {conversation, screen}`, 204, 409 once ended, for his paired phone or Mac app over the Mac link like its neighbours. `screen` is `MainSessionScreen`. The phone sends it once the
conversation is ready, then whenever it differs, looked at every second while the conversation runs. The latest one goes with each live ask. A computer without the route answers 404: the phone stops sending for that conversation. The provider never gets it.

**5. What the voice said by itself.** Plugin → Life, a notification at the end of a turn: `liveVoice.exchanged {conversation, heard, said}`, each 8,000 characters at most. The plugin sends it when he said something, the voice
spoke, and the turn held no question to Life, no telling of Life's answer and no goodbye. Cut off, `said` is what was spoken until then, sent before the plugin forgets it, once.

- The gateway hands it to the agent service on a path of its own behind the local key (`/live-voice-exchange`), never through `ask_life`. At most 200 a conversation; more are dropped and logged.
- Stored as one entry: `kind: "voice_exchange"`, `words` null, `answer` what the voice said, `heard` in `cursor` (`voice_exchange:<id>`), key `live:<conversation>:said:<n>`. With no `words`, none of the readers that give his words authority (an act, a send, a deletion, a memory) can take it for one.
- It starts no turn and no push, and nothing of it waits for a running turn (`entriesHeldByMainTurn`).
- `said` comes from a provider: its code fences are cut before it is stored, at the one writer, so no reader on any device can find one of Life's own blocks in it.
- Life hears of it with his next ask, in "since his last ask": `{voiceAnswered: {entry, heard, said}}`, and a fresh session with its carried exchanges, both under the caps a normal exchange has. Never as Life speaking first.
- On the wire: `voiceExchange: {heard}`. An app that doesn't know it shows what the voice said as Life's words.
- Deleting works as for any entry, clears `heard` too, and a deletion finds and previews it by `heard` (`undeletedThreadEntriesOf`, `isEntryHolding`, `entryWords`).

**On screen.** His words in his bubble, the voice's answer as Life's text, and under it one quiet muted line with the voice icon: "Answered by the voice". Same type and place as the answer's other quiet lines. No button.

## Milestones

| | What | Proof |
| --- | --- | --- |
| T01 | Computer: contract 1 to 5, prompt v2, tests | a fake plugin drives each: allowed, refused, ended, replaced; the store's readers never return a voice exchange as his words |
| T02 | Gemini plugin: 1, 3, 5, names; the README's wrong secret command | fake socket tests, then one real conversation by script with made-up facts |
| T03 | iPhone and Mac: `voiceExchange` drawn, screen sent | Kit tests, a picture of the entry in light and dark on iPhone and Duo, Mac build |
| T04 | Android: the same | unit tests, one picture |
| T05 | Docs in the same PR | `SECURITY.md` (what goes to Google: situation out, chat news in), plugin reference, README, `docs/product.md`, glossary, the plugin's page |
| T06 | One review of the whole, land, reinstall the plugin on the mini (his tap), then live with the next release | his next conversation |

## Not building

- The voice speaking up by itself when news lands. It would talk over him; he can ask for it once he has lived with this.
- A push channel from the agent service to the gateway for news. A 3-second look at one row is enough.
- A compatibility path for older plugins or computers. A plugin that ignores `liveVoice.context` keeps working.

## Risks

- **More of the chat reaches Google** while he talks: whole exchanges instead of cut ones, and what lands meanwhile. He approved it; the situation page stops going. `SECURITY.md` says both.
- **Small talk clutters the chat.** One quiet entry each. If it is too much, he will say.
- **The voice's reading can be wrong too.** Life sees both and is told which one is his.

## State, 29 Dec afternoon

- T01 and T02 written, with their docs (T05). 69 focused tests pass; types and lint clear.
- Live Gemini run with made-up facts (29 Dec): both readings of a question, a silent update between turns, an update sent while it spoke used afterwards, small talk kept as an exchange, a goodbye that ends it only once said (3 of 3).
- Before landing: re-record the five live prompt receipts the code change made stale (`scripts/evals/prompt-versions.ts`), once, after the review's fixes: draft-ask, main-session-steer, main-session-carried, setup-interview, main-session-health.
- Not part of this PR: the plugin card and the voice list (`docs/design/2026-12-29-plugin-card-and-voices/`), drawn, waiting for the owner's pick.
