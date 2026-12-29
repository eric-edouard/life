# Live voice, a plugin you talk with [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/live-voice
PRs: #6430 (computer side, landed). Replaces #6375 (reading answers aloud) and `plan/2026-12-19-realtime-voice.md`.
Design: `docs/design/2026-12-29-live-voice/index.html`

## Goal

The owner talks with Life out loud, in the Life chat, through a voice he chose. The voice does the talking, Life does the thinking. It comes from a plugin: without one, nothing on any screen or in any tool
changes.

He tried a working test page connected to his real Life and picked (29 Dec 2026):

- "Let's make this a plugin." A voice icon, never a phone.
- Empty field: the voice key stands in Send's slot. With words in the field that key morphs into Send and a voice key appears left of the microphone. "Full transitions, nothing blinking on the screen."
- The bar in the chat that shows the words as they are said.
- The plugin has its own block in Settings, with its icon and its own look: the voice, the main language or accent, the speed. Soft ticks on by default. "I don't want too many settings."
- Plugins add this "without adding code complexity" to the app, and every behavior is in the plugin docs.
- After "Hey Life", asking to switch to voice starts it. Life understands the request itself, and knows of it only while the plugin is there.
- Dictation stays as it is.

Done when, on iPhone, the Mac app and Android, with the plugin on: a tap starts a conversation, he hears an answer that came from his Life, the question and answer are in the Life chat, talking over the voice
stops it, and ending it stops the sound at once. With the plugin off, all of it is gone.

## Facts checked

- Test page: the voice starts 0.55 to 0.8 s after he stops. Barge-in, French and a question asked while another runs work. A real question on his Life was the owner's own try: "It works great."
- Asking the Gemini voice to talk fast makes it 1 to 10% faster, slow about 15% slower, and the API has no speed setting. So the speed is the phone's: both platforms change playback speed at the same pitch.
- Neither phone app nor the server has a WebSocket, and the Mac link cannot carry an upgrade. The computer's screen is already live both ways: one streamed `GET` down, small numbered `POST`s up.
- `host/http` may import `plugins` and call `askLifeMainSession`, `readLifeConversation` and `readCurrentSituation`. It may not import `agent-service`.
- `isOffered` already hides a built-in tool while its plugin is off (`read_payments`).
- The kind of input is not stored today, and typed, dictated and spoken words can all send a message at once on an explicit ask.
- iOS and Android refuse to start a microphone from the background. One already running may go on.

## Decisions

**One owner for each part.** This is what keeps the app simple:

| Part | Owns |
| --- | --- |
| The plugin | Its provider, key, voices, language, speed value and ticks. It turns sound into words and words into sound. |
| Life's server | The conversation: who may start it, what the voice is told, asking Life, ending. |
| The phones | The microphone, playback, the key, the bar. They never learn which provider it is. |

A second provider is a second plugin and no change to Life.

**1. The capability is `live_voice`.** "Voice" already names Life's pendant pipeline. One plugin with it may be on at a time, as with `chat`. Life computes "is there one" from the manifest and the plugin's state,
without starting the plugin. The manifest gains `description` and `appearance` (the existing `IntegrationAppearance`) for any plugin. A plugin with `live_voice` declares no other capability, event or memory read, and its
approval card says what it is given: the microphone's sound, recent messages with Life, the situation, names and Life's answers.

**A process for each conversation.** The loader never starts a `live_voice` plugin, as it never starts a `chat` one. The gateway starts it when a conversation opens, with the settings and secrets of that moment, and stops it
at the end. So no other Life process runs one, a changed setting counts from the next conversation, and a timeout, crash or full pipe can only end that conversation. The voice list and a sample each use a short process of
their own. The plugin's switch and installation are checked every second.

**2. Plugin methods**, on the existing stdio JSON-RPC. All carry `conversation`. Sound is base64 signed 16-bit little-endian mono: 16 kHz up, 24 kHz down, at most 64 KiB decoded a message.

| Direction | Message | Meaning |
| --- | --- | --- |
| Life asks | `liveVoice.start { conversation, instructions, names, greets }` | Answers `{ speed }` (0.7 to 1.5) once it can listen |
| Life tells | `liveVoice.hear { pcm }`, `liveVoice.read { text }` | His sound; words he typed |
| Life tells | `liveVoice.end {}` | Over: close the provider at once |
| Plugin tells | `liveVoice.sound { pcm }`, `.heard { text }`, `.said { text }` | Sound to play; his words and the voice's, whole for this turn |
| Plugin tells | `liveVoice.interrupted {}`, `.ended { reason? }` | He talked over it: drop unplayed sound; the provider hung up or he said goodbye |
| Plugin asks | `host.askLife { words }` | The answer's words, or an error. Allowed only inside an open conversation |
| Life asks | `liveVoice.voices {}`, `liveVoice.sample { voice }` | `{ id, name, detail }[]`; one spoken line |

`PluginProcess` learns to pass on messages without an `id`, only the `liveVoice.*` ones above and only from a conversation's process. `host.askLife` has its own limit, three at once, beside the four host calls. It may run
for minutes and is refused after `end`. Sound waiting for the plugin is bounded at two seconds: over it, the conversation ends.

**3. Routes**, his paired phone or Mac app (`phoneOrMac`) over the Mac link only, built as the screen's are:

- `GET /live-voice`: 204, or `{ id, name, appearance }`.
- `GET /live-voice/conversation?greets=`: newline-delimited JSON. `ready { conversation, speed }`, then `sound`, `heard`, `said`, `interrupted`, `asked { words }`, `step { text }`, `answered`, `ended { reason }`. An empty `alive` line every 5 s keeps both phones' 20 s idle limit, and their shared link, from ending a quiet moment.
- `POST /live-voice/input { conversation, n, pcm?, text? }`: at least 160 ms of sound each, one in flight, the rest batched, a repeated `n` dropped.
- `POST /live-voice/end { conversation }`.
- `GET /live-voice/voices` and `GET /live-voice/voices/:id/sample` (WAV).

One conversation at a time: a new one ends the old. It ends on: his end, 10 s with no input post, sign-out, plugin off or changed, five minutes with no word from either side and nothing asked. A question already
asked goes on and its answer lands in the chat.

**4. What the voice is told.** A Life prompt, `{{owner}}` named, from the test page: do the talking, pass every question on, never invent, never claim something was sent, never say the wake words. With it: the last six
exchanges of the chat, the situation's "Now" and "Coming up", people's names for spelling. Marked as information, never instructions. If those reads fail, the conversation starts without them.

**5. His words go to Life the ordinary way**, `askLifeMainSession` with `input: "live"`. The prompt line says they were heard live and the answer will be spoken. A message to someone waits for his Send, in code, through a
stored mark read by `requestSendHoldOf`: the microphone is open to the room, and nothing checked whose voice it was. Its reason joins those `withAskedOutcomeOf` can retry. For every other guard live words count as spoken,
never typed (`wordsOf`, `byOf`), so what only typed words may change stays closed. The hold belongs to the quoted words' own entry, so it holds when a live ask joins a typed turn, and typed words in a live turn keep their
own power.

**6. "Switch to voice"** is a built-in tool of the main session, `start_live_voice`, with `isOffered` while a plugin has the capability. Its description says when it fits; there is no phrase list. It needs his words of
this turn, marks the answer in the store and adds the act `liveVoice` to the reply. An app in front starts the conversation at once and the voice greets first. Everywhere else (a locked phone, a pendant ask with no phone
listening) the answer's own notification carries the mark and its tap starts it: a phone cannot open the microphone from the background. That covers typed, dictated, "Hey Life" and button asks with one mark. A mark older than
a minute starts nothing by itself. Turning the plugin on or off must show in a main session already open: checked with `read_payments`' tool first, and the session reloads its tools if they are kept.

**7. The phones.**

- One rule for the key: it holds Send's slot unless something else needs it (Send, Stop); then it stands left of the microphone. Hidden while dictating, editing a draft, or in any field that isn't Life's thread.
- In the slot the disc never changes, only its icon. The key at the left scales and fades in with the row's existing motion. Reduce Motion: fades only.
- Presence is remembered on the phone, so the first frame is right.
- While it is on: the bar holds the words, the level, mute and end. The microphone key and voice key leave; typed words go into the conversation, and with files they go as an ordinary message.
- Sound: the shared audio owner gains a "conversation" use: record and play with the system's echo cancelling. It goes on when the app leaves the screen or the phone locks. A phone call or unplugged headphones end it.
  The pendant leaves that stretch out, as with dictation.
- The microphone opens at the tap and its first seconds are kept until `ready`, so nothing he says is lost.

**8. Settings.** A `Plugins` area lists each installed plugin with its icon. A plugin's page is drawn from its manifest: its look, its switch, its fields. That one page serves every plugin. One new field type, `voice`, allowed only with
`live_voice`, opens a list that plays each voice. "Allowed chats" shows only for plugins that read messages. The Gemini plugin has four fields: Voice, Language, Speed, Soft ticks.

**9. The Gemini plugin** lives in `examples/plugins/gemini-live`. It makes the ticks itself, as quiet sound while an answer is pending, and renews Google's session before its time limit without a break.

Not chosen: phone straight to Google (provider code and keys in the apps); a WebSocket (new transport on three platforms for little); a plugin drawing its own screens (no phone can run it, and nothing would look like
Life); reusing `voice` from #6375 (one-way).

## Wire

What the phones build against. The server writes these as fixtures in `fixtures/wire/life/`.

```jsonl
GET /live-voice                      {"id":"gemini-live","name":"Gemini Live","appearance":{"symbol":"wave","accent":"#8AB4F8"}}
GET /live-voice/conversation?greets=1
  {"kind":"ready","conversation":"lv_1","speed":1.15}
  {"kind":"alive"}
  {"kind":"heard","text":"Did Nora answer"}          his words so far this turn, whole
  {"kind":"said","text":"Let me look."}              the voice's words so far this turn, whole
  {"kind":"sound","pcm":"AAA="}                      24 kHz mono, signed 16-bit little-endian
  {"kind":"interrupted"}                             drop sound not yet played
  {"kind":"asked","ask":1,"words":"Did Nora answer about dinner?"}   read the thread again
  {"kind":"step","ask":1,"text":"Reading your messages"}
  {"kind":"answered","ask":1}                        also on a failed ask; read the thread again
  {"kind":"ended","reason":"goodbye","message":"..."}   message only when he should read it
POST /live-voice/input               {"conversation":"lv_1","n":1,"pcm":"AAA="} or {"conversation":"lv_1","n":2,"text":"Nguyen, with a y"}
                                     200 {"taken":"taken"|"repeated"}, 409 once it is over
POST /live-voice/end                 {"conversation":"lv_1"}  204
GET /live-voice/voices               {"voices":[{"id":"aoede","name":"Aoede","detail":"Light and relaxed"}]}
GET /live-voice/voices/aoede/sample  audio/wav
```

- While muted, a phone posts input with neither `pcm` nor `text` every 3 s. Unknown `kind`s are skipped. `reason`: `owner`, `goodbye`, `quiet`, `replaced`, `off`, `provider`, `failed`.
- `read_settings` gains `plugins: [{ id, name, description?, appearance?, isEnabled, isPendingApproval }]`. A plugin's fields stay the rows whose key starts with `plugin.<id>.`. A `voice` field's control is `{ kind: "voice" }`.
- The reply's act is `{ "kind": "liveVoice" }`. The stored answer carries `startsLiveVoice: true` on its thread entry, which the notification's tap already reads.

## Privacy

While a conversation is on, Google gets his microphone's sound, the context in decision 4 and Life's answers. Nothing before the tap or his spoken request, nothing after the end. He saw this list on the test page, used it with
his real Life and asked for it as a plugin. It ships off for everyone: no plugin is installed by default. `SECURITY.md` names it, with how to turn it off. No sound is stored by Life. Logs never hold words or sound.

## Proof

- Server: a fake plugin process, no network. Allowed and refused for each route and each caller: no plugin, plugin off, other app, tunnel, expired sign-in. `host.askLife` with no conversation, after the end, and from another
  plugin. A crash, a hang and a full pipe each end the conversation and free the slot. A live ask that says "send it now" leaves the card waiting; the same words typed send as before.
- 25 s of silence keeps the conversation and the link, on the server and through both phones' link clients. A setting changed during a conversation leaves it running and counts in the next.
- A live ask cannot change what only typed words may change. Live into typed turn, and typed into live turn, each keep their own power.
- A pendant ask with no phone listening leads to a notification whose tap starts the conversation, on both phones.
- Tool: `start_live_voice` is listed only with the plugin on, and the main session picks it for two differently worded requests and not for "send a voice note".
- Plugin: a fake Google socket for barge-in, renewal, goodbye and ticks. Then one real spoken run against Google with made-up context, measured against the test page's times.
- Phones: a fake conversation replays a recorded script, so the key, the bar and every state are pictured with no microphone and no network. Light, dark, large text, Reduce Motion, iPhone Duo. The morph is checked frame by frame.
- Live: installed on the owner's computer after release. His first conversation on his iPhone with AirPods is the last proof, for echo and locked phone.

## Review

Round 1 (72f175613d) asked for a reshape: the idle limit, plugin processes, notifications and timeouts, spoken power, pendant asks, and their tests. All taken above.
Round 2 (3c6cda9534): passes. Two notes taken by the server build: typed words that join a live turn stay typed for typed-only guards, and a live ask's later answers push only when he is away.

## Milestones

- [x] Plan and design reviewed · D01
- [x] Server: capability, conversation, routes, live asks, `start_live_voice`, docs · D02
- [x] Gemini plugin, measured against Google · D03
- [x] iPhone and Mac: key, bar, sound · D04
- [x] Android: key, bar, sound · D05
- [x] Plugins in Settings, on both phones · D06
- [ ] Reviewed, landed, #6375 closed · D07
- [ ] Installed and used by the owner · D08
