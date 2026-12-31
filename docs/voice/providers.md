# Providers

See [cloud transcription](research/mai.md) and [local routing](processing.md#who-transcribes).

## Speaker recognition: our own service, no third party

Voices are recognized by `apps/voice-identity`, the speech service, which you run yourself. It wraps the MECT-B2
model (`AntResearch/AntSpeaker`, weights and code each pinned to one revision), beside the transcription models (Nemotron 3,
VoxLingua107, Parakeet Ultra). No outside provider sees audio or embeddings for recognition.

**Flow**

1. After a transcript is ready, the server cuts the clean turns (at least 1.5 s, not overlapping another
   speaker) from the job's own Ogg Opus in the audio store: the time ranges of every clean turn, each at most 30 s. The
   Ogg and the ranges go once to the identity service (`POST /embed-ranges`) with a shared secret, which answers one 192-number embedding per range. Jobs from before the audio store have no audio to cut
   until the phone backfills it; the samples the phone sent before the rebuild stay, and it sends none now. The server
   cuts only the turns without one.
2. The server stores the embeddings.
3. Recognition compares each speaker (8 s of clean speech or more) with the people the owner named.
   A match needs a high enough score and a clear lead over the next person; otherwise "unknown".

**What is stored where**

| Data                                                                         | Where                                                      | How long                                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Job audio (Ogg Opus)                                                         | The audio store (`audio-store.ts`), kept for transcription | Sent to the identity service in one request, which keeps none: its memory only, never disk, a bucket or logs                                                                                        |
| Embeddings, with conversation, turn, speaker label, model, revision and time | Server database (`voice_samples`)                          | No age expiry while a live conversation holds the job; strangers stay as negative references. Non-evidence samples of retired jobs go after a day; the owner's media goes at once. Evidence is kept |
| Voice profiles: which embeddings are evidence for which person               | Server database (`voice_profiles`)                         | Until the owner corrects them (an answer moves a scope's evidence; a merge moves it all)                                                                                                            |
| People, speaker assignments                                                  | Server database                                            | Kept                                                                                                                                                                                                |

**Rules**

- Only the owner creates people and adds evidence (naming, assigning or correcting a speaker or a
  single turn). Recognition never adds to a profile and never creates a person.
- Recurring unnamed voices may be grouped as candidates; they are never shown as people. Keeping a sample does not
  make it evidence for anyone; a several-person voice is nobody's evidence either.
- A speaker or turn the owner marks as media (a video, TV, radio) has no person and adds no
  evidence; any evidence it had is removed. Recognition leaves it alone.
- Embeddings are biometric data. They stay on our server and are not sent to any provider.

**Running it**

- On a capable Mac, Life runs it on `127.0.0.1` with its own secret. Turning off speaker recognition keeps Parakeet running.
- Where the cloud transcribes and the computer can't (Windows, a Mac under 16 GB), Life runs it with
  `LIFE_SPEECH_MODE=recognition`: the speaker model alone (46 MB) and `/embed-ranges`. `/transcribe`, `/dictate` and
  `POST /owner-voice` answer 409. The server gets `IDENTITY_TRANSCRIPTION=off` with it, so work that needs words waits
  instead of failing. `GET /owner-voice` then says `takesRecordings: false`, and the phone offers no recording.
- Elsewhere build `apps/voice-identity/Dockerfile`, or run it with `uv` (`apps/voice-identity/AGENTS.md`), on a host the server
  reaches. On it set `IDENTITY_SECRET` (a long random string), `PORT` (8000 by default) and, to listen on one address
  only, `HOST` (every address by default).
- On the server set `IDENTITY_URL` (for example `http://127.0.0.1:8000`) and the same `IDENTITY_SECRET`, in
  `server.env`. Without them, local and hybrid transcription wait for the helper. Set
  `IDENTITY_RECOGNITION=off` to disable speaker sampling while keeping transcription available.
- The models (about 3 GB on a server, 1.8 GB with MLX on a Mac; every revision pinned) go in a volume at `/models`, fetched at the first start; the image
  build runs the contract tests, and the service runs its self-check at startup before it serves. It needs 4 GB of
  RAM with every model loaded (about 4.4 GB at its peak), and takes a block at a time.

## The voices read: ChatGPT or Claude on the Mac

The server runs the selected CLI itself (`models/voice-model-call.ts`) on the owner's subscription: Codex with `gpt-6.1-sol` and medium reasoning, or
Claude Code with `claude-sonnet-5-5`. Life's `engine` setting selects it (Life's gate writes it here when it is Claude or Codex). A run keeps its engine through its calls and retries. Switching does not rerun completed summaries.
It costs nothing per call, but
counts against the plan's limits. While the engine is signed out, missing, updating or at its limit,
runs wait: it is asked again after 10 minutes. Nothing sends them to a paid API.
At most 4 calls run at once, each for at most 170 s. A call runs in an empty folder of its own, removed when it ends
(or at the next start), with no tools, settings or MCP servers. Codex runs on voice's own ChatGPT login (or the one
linked at setup), Claude Code on the login Life's own Claude calls use. Windows makes no such call yet.

Where the call had never worked before the server ran it itself (22 Dec 2026), only conversations ending after that
update are read (`processing_switches.voices_read_from`), never the archive.

**What is sent**, per call (a call is asked again up to twice when its answer is unusable; a roll sends only the
window past what the previous run read):

- the transcript text, turn by turn, each speaker a token (S1, S2…) with a legend: the owner, the owner's people by
  name, voices not identified yet,
- each turn's capture time, the recognizer's language codes and the owner's title, if any.
- the names of the owner's people (to say whether an unnamed speaker is one of them), and which one is the owner.

A roll is one call over a window of about 24,000 characters, each turn read once. No title, TLDR or chapters (runs
before prompt version 12 made them). No audio, voice embeddings or locations.
Spoken instructions are sent as quoted data, and the model is told never to act on them.

**Retention**

| Provider                 | Model               | Request settings                                                              | Their retention                                        |
| ------------------------ | ------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------ |
| ChatGPT Codex on the Mac | `gpt-6.1-sol`       | Medium reasoning, ephemeral, dedicated login, no tools, rules, plugins or web | The consumer terms of the owner's ChatGPT subscription |
| Claude Code on the Mac   | `claude-sonnet-5-5` | `claude -p`, no tools, settings or MCP, no session kept                       | The consumer terms of the owner's Claude subscription  |

The server keeps every run: provider, model, reasoning effort, prompt version, raw output, validation errors,
tokens and a cost of 0 (`intelligence_runs`). Older runs from the paid OpenAI and Anthropic
APIs keep their provider and cost. Each new raw call also keeps its own provider, model and reasoning effort,
including retries. For historical raw calls without these fields, the containing run gives the provenance.

Each call's JSON Schema is generated from the zod type the server reads the answer with
(`contract` in `voices-call.ts`): every key required, no other key, as Codex's strict mode
wants. An answer that isn't that JSON is unusable and asked again.

**Cost.** $0 a call on the selected subscription. An hour of talk is roughly 16,000 tokens of transcript.
Read once, plus the legend, it is about 17,000 tokens in and a few hundred out, which counts against the plan's limits.

## Places: Apple, on the phone

The phone takes a fix about every five minutes (latitude, longitude, accuracy, time) and names it as it takes it with
MapKit's reverse geocoding (`MKReverseGeocodingRequest`): free, no key, on the device. It asks Apple once per fix, in
English, and keeps Apple's short address or its city. The name travels with the fix to the server's location history
(`POST /location-history`, `placeName`). The server labels a conversation from its most accurate named fix, and a
long one with its place lines (`places.ts`). It never uses upload time as a place. No place provider is called.

## Search by meaning: on the Mac

Search on the phone matches words in its own index, offline. When the server is reachable it also
returns passages that mean the query without using its words, marked "by meaning".

**The model.** EmbeddingGemma-300M (Q8, 768 dimensions), run by llama.cpp's server as voice's `embedder` job
(on 127.0.0.1:47615). Both are pinned by sha256 and bundled at build time (`scripts/packaging/app.ts`); nothing
is downloaded at run time and nothing it embeds leaves the Mac. Chosen on 5 Nov 2026 against OpenAI's
`text-embedding-3-large` and seven open models: better on the owner's French, English and Thai, and about 10 ms a query.

**What is embedded:** passages of about 30 to 60 seconds of consecutive turns, with the names the owner gave speakers
("<name>: words"), again only when their text changes; and each query.

**What we keep.** The passages, their vectors, capture times, speaker names and language in the server's database
(`search_passages`), rebuilt from the transcript. A passage of another model is re-embedded, never compared.

**Ranking.** The 200 nearest passages above a similarity floor (0.25) and the passages holding every word of the
query (an FTS5 trigram table) are merged by reciprocal rank fusion (`core/fusion.ts`). The embedder is
voice's, at `EMBEDDER_URL` (`core/embedder.ts`), the one address voice and Life embed at; while it is down
the passages holding every word rank alone.

## Vocabulary

Only permitted cloud sends include vocabulary. The server sends up to 100 spellings as `keyterms` to MAI via
OpenRouter. The owner's vocabulary comes first, followed by people's names and aliases without repeats.
The vocabulary is set through Life's `change_setting` and stored by the voice server. Earlier recordings are
never repurchased when it changes.

## Crash and health reports: our own server

No crash service. The app subscribes to MetricKit and sends what it delivers, plus a small
capture-health heartbeat, to our server (`POST /diagnostics`, `POST /health/heartbeat`, owner
token). Reports wait in a queue on the phone (`Library/Application Support/lifelog/outbox`) and are
retried with backoff; in Low Power Mode only crash reports and event heartbeats go.

**What is sent**

- Diagnostics: crashes, hangs, CPU and disk-write exceptions, with each call stack (binary name and
  UUID, address, offset), the app version and build, iOS version and device model. Never the
  Objective-C exception's message or arguments, or the memory-region description.
- Daily metrics: numbers only (foreground and background time, CPU time and instructions, peak memory, writes,
  exits, Wi-Fi and cellular bytes up and down, location time by accuracy, and the count, CPU and writes of the work
  the app marks with `mxSignpost` on its `work` log, such as each Pendant page's status update).
- Errors the app showed (`app_error`): where it was caught, the error's type and code, the HTTP
  status for a server error, a count per hour, the call stack, and the message cut to 300
  characters. The server's own failures land in the same table (`server_error`, a count per hour), without request
  bodies: a route's 500, a background step's (`reportError`, route = the step) and a crash.
  A network that gave no answer (offline, a timeout, a dropped connection) is not one: the connection status shows it.
- Heartbeat, at most every 6 h while the app runs, and at once when the Pendant connects or disconnects, when its
  recording changes (on, off, unknown), on a storage incident or a failed write, so `GET /status` shows the Pendant
  live: connection and recording state, last contact, backlog,
  sync phase, Pendant and phone battery, free space, background-wake counts, incident kinds, and how many
  Pendant messages were dropped since launch (a malformed fragment or one that didn't decode), and the upload side
  (`uploads`: unsent speech seconds, whether uploads fail and the server's status code, how far analysis reaches,
  analysis jobs given up on until the next launch, and whether Low Power Mode or heat holds back heavy work).

No audio, transcript text, names, places, coordinates or Bluetooth identifiers. Shortened error
messages are the one exception: they go only to the owner's own server. It keeps both tables 90
days. `diagnostics:recent` prints recent crashes, hangs and errors by signature, read-only on the archive:
`DATABASE_PATH=<the archive> bun run --cwd apps/voice-server diagnostics:recent 1`.
Add `--json` after the days for one group per signature, with its ids, count, builds, app binary
UUIDs and first and last seen.

**Installing.** `bun run install:phone` builds `origin/main` (or `-- <commit>`) in a temporary
worktree, installs it on the iPhone and the Watch, and launches it. Before installing, it copies
every dSYM of the build to `~/Library/Application Support/Life Release/dsyms/<binary UUID>/`, with a
`build.json` naming the commit. That folder is outside every worktree, so it survives them.
Each new build deletes the ones archived over 24 hours ago; the last paragraph says how to get one back.
`--no-install` only builds and keeps the dSYMs; `--no-watch` skips the Watch.

**Symbolicating.** Frames arrive unsymbolicated. `bun run symbolicate <diagnostic id>` reads the
diagnostic from `GET /diagnostics?id=` with the managed loopback proxy credential, finds each
binary's dSYM by UUID in that store (then in `.build/dsyms`, `.build/device` and
`.build/DeviceDerivedData`), and runs `atos` on its frames. System frames stay binary+offset. It
says so when the app's dSYM is missing. Each heartbeat names the installed build
(`build.executableUUID`). Release builds are reproducible: rebuilding the same commit with
`bun run install:phone -- <commit> --no-install` gives the same UUIDs, so a lost dSYM can be
recovered when the commit is known.
