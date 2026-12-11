# Decisions

The choices that shape lifelog and why, as they stand now. Read the one you are about to reverse first; if you
reverse it, change its entry here in the same commit.

## Capture

- **Native iOS 27, logic in a Swift package.** SwiftUI, generated with XcodeGen. Anything that doesn't need UIKit or a
  device (protocol codec, page store, time maps, export formats) lives in `apps/ios/Kit`, so it builds and tests on
  the Mac in seconds. Swift 6, complete strict concurrency, warnings as errors.
- **The Pendant protocol comes from public sources** (Omi, pendant-cli, Limitless help), each fact marked verified or
  not in `docs/voice/pendant.md`.
- **Raw pages: append-only packs plus SQLite receipts.** Bytes are appended to a pack and fsync'd with `F_FULLFSYNC`,
  then a receipt is committed (WAL, `fullfsync`). Decoding and speech analysis are a separate retryable queue that
  never blocks ACK.
- **ACK is a contiguous durable prefix.** ACK deletes every page at or below its index, so the app ACKs only the end
  of the unbroken run of durable or gapped pages, capped at what this drain itself stored. Omi's app ACKs the highest
  index seen, which can delete a page that never arrived; this app doesn't.
- **Receipts belong to a flash life.** Page indices restart after a clear or reset and a second Pendant reuses them,
  so a receipt vouches only for its life (serial and flash generation), and each life gets its own band of store
  indices. Conflicts and held pages wait for the owner.
- **Plain CoreBluetooth with state restoration, not AccessorySetupKit.** AccessorySetupKit would relaunch the app
  after a force-quit, but declaring it puts all of CoreBluetooth in its mode, so plain scanning stops working.
- **An Omi drains through the same pipeline**, with a known risk: released Omi firmware frees a record once it is
  delivered, before the phone stored it. The app warns on the Pendant screen and asks for an update once a firmware
  fixes it (`docs/voice/research/omi.md`).
- **Watchdogs are stopgaps.** A capture run loop once stayed parked on an await for a night, and once the whole
  capture froze: `watchStall` drops a silent link and `FreezeWatch` crashes a frozen app so iOS relaunches it with a
  report of every thread (`docs/voice/pendant.md`). When a report names the cause, fix it at its root and delete both.
- **Original capture time is the canonical timeline.** Every word, boundary and place is anchored to the Pendant's
  clock, corrected where measured. Uploaded audio has its own timeline and a time map back (`docs/voice/timeline.md`).
- **Upload only speech, with no loudness gate.** A second goes up when Silero VAD or Apple's sound classifier hears
  speech, padded 1 s each side, cutting only gaps of 3 s or more. A loudness gate cut real phone calls; this rule
  sends about a third of the audio and keeps over 99% of the words.

## Server

- **Recheck a named voice once (owner's ask, 10 Nov 2026).** Without that voice's conversations, at least half
  its sampled turns must first guess another person; the named person must still have a profile.
  The most frequent other person is suggested. The only stored fact was `speaker_assignments.rechecked`, set
  when an owner answer replaced an owner row of the same scope; recognition never set it. Rechecks are gone since:
  the column keeps its rows, unread and unwritten.
  Rechecks are derived in the naming worker, outside the morning push, badge and map. The phone asks them after the voices to name, "Keep X" first.

- **The voice bench's answers reach the archive through the server (owner's decision, 10 Nov 2026, reversing his
  "bench only" of that morning).** His review found many of his past names wrong, so they belong in lifelog. The
  review still writes the bench's `answers.jsonl`; `bench apply` lists what differs from his answers in the archive
  now, and `--write` sends each as his own correction (`PUT /transcripts/{jobId}/speakers/{speakerLabel}`, with the
  reader's corrections token, on this Mac). The bench never opens the archive to write, and stores no "sent" mark:
  a second run compares again. That route takes "several people" too, for a speaker or one turn: nobody's evidence.
  The bench's page stays a development tool the CLI serves on 127.0.0.1 from the bench's private folder: no token,
  no tunnel, and its only writes are an answer and a new scoring, from its own origin.
- **A local voice map on the Mac (owner’s yes, 9 Nov 2026).** lifelog serves its first page at `/voices`,
  a static shell with vendored Plotly and no personal data. A scoped `map` token opens only `GET /speakers/map`,
  the queue’s existing audio and answer routes, and per-turn naming PUT only for (job, label, turn) triples
  in the current cached map's clips. Missing turn indices and triples outside it receive 403; device and corrections
  tokens retain their existing scope. The map reads the queue’s
  cards and words in their order, with the same likeness ranking as recognition; easy targets are cards above the
  candidate threshold.
  PCA projects people and queued unnamed group centroids separately for each embedding model and revision,
  cached for each incremental queue build. Named clouds read currently named turn samples through the shared
  assignment resolver, including owner evidence (solid) and recognition matches (hollow). Each person and model
  shows at most 400 samples, chosen by deterministic stride across recording time (sample creation time for legacy
  rows), on those same centroid-fitted axes. Point kinds are explicit; vectors never leave the server.
  Sidebar checkboxes toggle each person and unnamed voices, with All/None controls.
  Likeness is not a calibrated probability. Naming uses the queue’s answer route or scoped per-turn PUT.
  `bun run voices` keeps the map token in the Mac Keychain (`lifelog-map-token`), activates its hash in Host’s
  owner-only `server.env` and restarts its verified supervised server child only when that hash changes.
  Its restart probe requests the nil transcript UUID's audio and expects 404 without building the map.
  It opens a loopback link with the token in the fragment, never a query. The map routes are also
  reachable through the public tunnel with that token; the static shell contains no personal data.
  Life’s separate server still serves no page.
  Queue and map builds share linkage, clips, profiles and decoded samples. One read-only Bun Worker owns the
  incremental queue and projection, with revision and rows in one transaction: even shared builds exceeded the
  200 ms request-thread budget. Phone queue reads and the morning digest await that same snapshot through their
  request-start revision; speaker scope selects phone cards. Host compiles the worker, unreferenced and closed on exit.
  Map GET returns a shallow copy of the last completed snapshot while refreshing (`building`), or 202 initially.
  Completed snapshots publish despite concurrent writes; the next read refreshes, avoiding starvation. Polling
  preserves a Several people edit. Failed workers report diagnostics and settle waiting readers; phone queue reads
  reject snapshots behind the requested revision. A failed revision retries only after 30 seconds or a revision
  change. Scoped PUT checks the displayed map's clips. The worker never writes the archive.
  Synthetic fixture: 40,150 samples, 192 dimensions, 30 people, 2,000 cards and 2,575 points; timings bound this fixture.
  Timings (Bun 1.4.2): queue 17,795 → 3,251 ms; shared map 10,799 → 678 ms; worker cold/warm 4,106/~3,200 ms; maximum stall 10,804 → 39 ms.

- **Split mixed voices by turn before asking (owner's decision, 9 Nov 2026).** Recognition groups a label's sampled
  turns after removing the owner's turns. Distinct groups with enough speech get recognized turn rows; a split
  supplies neither a name nor evidence. Matching and nearby naming apply to every group. The largest group stays
  the label's only phone card; the map lists the others and names their turns through the existing PUT. The map also
  offers the phone's "Several people" answer: name clips first, then submit the existing answer. No phone change.
  A turn containing two voices needs re-cutting within the turn and is outside this change.

- **The server owns conversations; the phone captures.** One side owns each fact: the phone captures, places audio
  in capture time, labels speech and uploads; the server groups, transcribes, recognizes, summarizes and serves. The
  phone's library is a cache, and the owner's edits travel as intents (`docs/voice/sync.md`). Two owners of the same fact
  disagreed.
- **One quiet rule (15 Nov 2026).** A conversation ends at a confirmed Pendant pause or after 5 minutes with nobody
  speaking, and closes on the same constant. The 45-second quiet, the 500-metre move and the 60-minute cap cut pieces
  that were not conversations; they are gone. Conversations begun before `PIECES_BEFORE` keep their starts as
  boundaries so their ids, which Life cites, never change (`docs/voice/timeline.md`).
- **Paid slots are taken where they are spent (20 Nov 2026, for dictation).** ElevenLabs' concurrency is one count of
  every Scribe send (`scribe-slots.ts`): a submitted Scribe job, a send that may be billed, and the sends under way, each
  counted once by its key. Reading audio and the speech service take none. Dictation waits ahead of everything, at the
  speech service (its own waiting place) and at Scribe; work under way is never cut, it goes next. Waits are bounded so
  reconcile never mistakes a live one for a send cut off, and a send that may have been billed keeps its slot until
  it is settled, never sent again.
- **The server keeps the audio and cuts the blocks.** The phone sends speech fragments of whole pages; the server
  keeps them and closes blocks of up to 2 minutes on its own clock, so a retry never needs the phone. The cutter is the
  only way a job is made (`docs/voice/transcription-server.md`).
- **One SQLite file, one writer.** A transaction is a synchronous function that runs to its end alone, so the change
  log's order and the paid-once admission check hold without locks. Every query runs on the event loop: keep passes
  incremental.
- **Lifelog Host is the whole install.** The server, the Mac helper, Codex, `cloudflared` and `restic` run in one menu-bar
  app on the owner's Mac; audio stays on its disk; phones reach it on a tailnet or through a tunnel; backups are
  restic into iCloud Drive. The tunnel's token goes in cloudflared's environment, never its arguments, which `ps`
  shows. The backup password is minted once and never replaced: a new one would lock out every snapshot.
  Superseded 30 Nov 2026: Life.app runs voice (docs/plans/2026-11-28-one-mac-app.md).
- **Secrets in a 0600 file, not the Keychain.** The Keychain trusts one binary, so every rebuild asked for a password
  and nothing ran until someone answered. The helper and Host share `secrets.json`.
- **Paid work happens once.** A page is in one fragment and one job that isn't failed; a send that may have been
  billed is never sent again; a new prompt version reaches new conversations and failed runs (the owner's Generate: since 18 Nov 2026 this path is gone),
  never the whole archive. One exception, the owner's (29 Oct 2026): the speech blocks recorded in Thailand before
  the context router, where Thai was spotted but only parts went to Scribe (343, about 13 h), are heard by Scribe
  whole once more (a step since removed; `transcripts.scribe_words_at` still marks them, read by nothing). Their words change turn by
  turn, never their turns: the owner's speaker names and the voice samples point at turns by index and label.
- **Scribe's speakers redone by Nemotron 3, once (11 Nov 2026).** Before Life's memory was rebuilt, every completed
  Scribe job (5,963 with audio; Scribe merged two people under one voice in about 12% of the voices he named)
  took who-spoke-when from the speech service's own diarizer, run on Modal GPUs (a one-off step, removed after its
  run: `rediarize.ts`, `local/modal_speakers.py`, `bench rediarize`, in git history). Scribe's words, turns
  and indexes stay: he preferred them to Nemotron 3.5's on 10 of 10 blind spots, and Nemotron 3.5's better overlap
  needs its own words. One map (each old label to the new label holding most of its seconds) moves every row keyed by
  label; an owner answer stays whole only where its voice did not merge with another. Nemotron 3 separated 61% of the
  sentences he gave someone else inside Scribe's voices (Nemotron 3.5: 56%). The run relabeled 2,856 jobs, found 2,459 already
  matching and left 648 with no speech; after it, the stored speakers separate 67% of those sentences. A block Scribe transcribes after the run
  (Thai, or a speech-service failure) still carries Scribe's speakers.
- **The speech service's turns follow the speaker who has the floor (13 Nov 2026).** Nemotron 3's diarizer hears
  overlapping voices, but the transcriber writes one stream of words, and that stream follows whoever was already
  speaking. The service used to cut a turn where the next one starts and never go back, so when B spoke inside A's
  sentence, the rest of A's sentence belonged to no turn and its words went to the nearest turn, usually B's. Now the
  one speaking keeps the floor until their segment ends, then the earliest-started of the segments still covering
  takes over; someone who starts meanwhile gets the words only once the first stops. Of the short runs of words that
  fell inside another speaker's turn, 93% were pieces of that speaker's sentence, not reactions. Measured on 150
  ordinary blocks: 8.5% of speech seconds had lost their speaker, and the new turns change the speaker of 6.9% of
  words. Turns stay a partition, so nothing that reads them changed. The stored speech jobs take the corrected turns once, turn by turn
  (their words, turns and turn indexes kept; each stored turn takes the label of the new turn holding most of its
  seconds; owner answers, names, samples and summary guesses follow their voices). That puts right about half of the
  misplaced words, not all: a stored turn made by the old cut can hold two speakers' words. A job is taken only when
  the old cut, run on the recomputed segments, reproduces its stored speakers; one that does not was heard differently
  and is left alone. The run (13 Nov 2026): of 5,019 completed speech jobs, 3,482 could be reproduced and were taken
  (1,052 have no words, 180 no stored speakers, 305 were heard differently at the time). 1,220 changed and 2,262 already
  matched. 5,143 turns took another speaker (13.7% of those jobs' turns). Unnamed turns went from 32,124 to 31,427. On a
  copy, the voice eval's other people's turns given to the owner went from 112 to 66. The step, its route and its tests
  are deleted (in git history: PR 476), like the 11 Nov one. A true re-split of stored turns (renumbering them) was not done.
- **Transcription: the speech service, Scribe for the rest (23 Oct 2026).** The `transcriber` switch picks it:
  `speech` sends a block to `apps/voice-identity` (Nemotron 3's speaker turns, VoxLingua107's language per turn, Parakeet
  Ultra's words, on MLX on the Mac), and only Thai turns go to ElevenLabs Scribe (v3 since 11 Nov 2026: $0.20/h like v2 now, its answers keep v2's shape, and it won the owner's blind Thai test against v2). The owner's goal (29 Oct 2026) is
  the best transcription in every language wherever he is. VoxLingua's top guess misses most short Thai (it hears Lao,
  Javanese, English and dozens more, and Parakeet writes made-up words), so a turn is routed by a small logistic model
  over VoxLingua's scores and the rest of the block, its weights fitted by `bench context fit` on blocks Scribe heard
  whole (seven numbers; no figure of a day or a block is committed). Where the owner is sets the bar, never the model:
  learned as a feature, place made Thai spoken elsewhere count as not Thai. On 310 blocks, scored on days the fit left
  out, it missed about 2% of Thai where Thai is spoken (11% for the 10% rule before it, 63% for the 70% rule before
  that), sending about half that speech to Scribe, and about a tenth of Thai elsewhere. A block goes to Scribe whole
  once half its judged seconds are routed (the owner's choice, 29 Oct 2026): at a tenth, as the rule before it, it missed 0.1% of Thai but sent 40% of
  English and French against 18%. The zone at the block's recording comes from lifelog's own heartbeats (kept 90
  days, `ownerZoneAt`), its one use of where the owner was. Until 24 Oct 2026, every turn
  neither English nor French or with no words went: VoxLingua tags short noisy French as other languages, and with
  credits out a whole morning waited. `scribe`
  (the default) sends every block to Scribe whole, as before. Parakeet Ultra was as close to Scribe on English and
  French as anything measured, and Nemotron closer on speakers than pyannote; no open model is good enough on Thai
  (`docs/voice/research/transcription-bench.md`). Apple's and Whisper's transcription were rejected earlier for Thai and
  mixed audio.
- **Summaries (now the voices read) on the owner's subscription, through the Mac.** ChatGPT (Codex) or Claude Code runs every model call
  with no tools, settings or MCP servers; when the Mac is away or at its limit, work waits. There is no paid API
  fallback.
- **Search by meaning runs on the Mac (5 Nov 2026).** EmbeddingGemma-300M under llama.cpp, a Lifelog Host child,
  replaces OpenAI's embeddings: better on the owner's languages, free and local. Life's memory uses the same embedder.
  Superseded 30 Nov 2026: Life.app runs voice (docs/plans/2026-11-28-one-mac-app.md).
- **The Mac helper is a sensor and a runner (October 22).** It reports raw facts (the processes with the microphone on,
  sleep) and runs the CLI it is told to, reporting the raw output; which apps count as dictation, the padding and
  limits, and what a CLI's output means, are the server's (`quiet-dictation.ts`, `mac-llm.ts`). So a helper for
  another platform is a thin port, and one rule has one copy. What must stay on the machine stays: the empty folder
  and no-tools flags (the server could otherwise run tools on the Mac), the outbox until acked, and the subscription
  readings, filtered to percentages before they leave.
- **A run reads only the voices (15 Nov 2026, prompt version 12).** Chapters, per-chapter summaries, title, TLDR and AI
  splits are gone; old runs and chapter rows stay as stored (`latestSummary`), and no table is dropped. Both engines
  answer one strict JSON schema; output that fails the checks is kept as `invalid` and kept until its words change (the owner's Generate: since 18 Nov 2026 this path is gone). A run keeps each usable answer, so
  an interruption resumes instead of restarting. The owner's title always wins.
- **Speakers are tokens named when read.** The model writes `{S2}`; the server renders the person's name, else
  "Speaker N", so naming a voice later fixes every summary at no cost.
- **A thin phone's pages are labeled and cut on the server, by the iPhone's rules.** Silero VAD v6 runs on the
  official ONNX model (snakers4/silero-vad `v6.0`, `silero_vad_16k_op15.onnx`, MIT, in `apps/voice-server/models`) in
  onnxruntime-web 1.30.0's WASM runtime, single-threaded; Opus decodes with opus-decoder 0.7.12 (libopus in WASM). Both
  run in a Bun Worker (`vad-worker.ts`, a second entrypoint of the compiled server), so the runtime's Emscripten globals
  stay out of the server's thread, and so does about 0.6 s of CPU per minute of audio (M-series Mac). Both are reached
  by their packages' own entry points; the compiled server embeds the runtime's WASM and glue (`build-host.ts`, by
  ORT's documented file names) and finds them by name, so it reads nothing beside it. `build-host.test.ts` proves the
  macOS binary labels pages and the Windows one compiles with them (nothing runs it on Windows yet). NOTICE, beside the
  binary and in Host's Resources, carries their licenses. Rejected: onnxruntime-node, a native addon beside a shared
  library that `bun build --compile` can't carry or cross-compile; a hand-written Silero in TypeScript, model code
  nobody else checks. On the fixture its probabilities are within 0.05 of Kit's Core ML model and its labels identical,
  in one batch or in batches of 100 pages. Apple's sound classifier has no portable equivalent and is left out: on a
  page source, speech is Silero's alone and audible the energy detector's, so grouping may split at a stretch only the
  classifier would have heard as noise. Fragments are the original Opus packets, not re-encoded as the iPhone does:
  no encoder to carry, no second loss, a few tens of ms at a stretch's edge rounded inward to whole packets, so nothing
  a quiet range covers is ever kept.
- **The server's VAD never hears dictation.** A page source is labeled only up to the Mac's watermark, and a packet a
  quiet range touches is never decoded: Silero hears silence there. The iPhone labels on the phone, which is the
  owner's own device; the server is not, so the rule holds with no exception for speech detection.
- **Dictation is stored, never processed.** The Mac helper reports when the owner dictates to the Mac; the ranges
  the server makes of it are cut from every job before ElevenLabs, `apps/voice-identity` or a model sees it, checked in the cutter and again in the
  worker's `claim`, and the watermark and the ranges are read again where audio leaves (when Silero takes a piece,
  before a block's job is admitted, at each send, before each identity request). The raw backup holds everything the
  Pendant heard. No exception: the Pendant's button no longer sends anything to an AI.
- **Dictation on the phone: the device that knows the clock decides (21 Nov 2026).** The iPhone drops pendant audio
  heard during a dictation (#802): it keeps the dictation as a local quiet range on its own clock, the clock that places
  the pendant's audio, and never uploads what it covers. The server never places a dictation on pendant audio itself:
  it would have to infer which remote clock stamped that audio, and three review rounds found that inference wrong (a
  clock measured late, audio buffered under an older clock, a clock with no measurement). The phone posts the stretch
  as a quiet range (source `dictation`) only so a reinstalled phone gets it back from the feed; the server's processing
  never reads it, so another source's audio at that instant stays eligible. Android gets no phone dictation for now.
- **A field's dictation is heard, never kept (21 Nov 2026).** What the owner dictates into the phone's field is his
  request for words, not the Pendant's capture: it goes to the speech service and, for Thai, to Scribe, ahead of all
  other work (`POST /dictation/transcript`), and none of its audio or words is stored on the server (ElevenLabs keeps
  what Scribe hears, under its policy). With no speech service set it goes whole to Scribe (the owner's pick, 30 Nov
  2026, #1708). Its words are whole or not given. A lost answer is said again,
  never sent to Scribe twice, so there is no claim or replay row (a voice note keeps one because Life asks again by
  itself).

## People, places and search

- **Speaker recognition is self-hosted.** MECT-B2 (AntSpeaker) on a small CPU service, so voices and embeddings never
  reach a third party. It replaced SpeechBrain ECAPA on 11 Nov 2026: on the owner's known voices its first guess was
  right more often than any other model's (`docs/voice/research/voice-bench.md`). Its licence is CC BY-NC-SA: fine for a
  personal install, to settle before lifelog is sold. The stored samples were embedded again once, on Modal CPUs
  (his yes of 11 Nov; the audio in memory only), except those on audio from before blocks, which were dropped. Only the owner creates people and adds evidence; a match needs a score and a lead over the
  runner-up, else unknown. On the Mac, Lifelog Host installs it with a pinned `uv` from the bundled lock and
  supervises it like its other processes: production lost naming for a day when it was a separate thing to start.
  Superseded 30 Nov 2026: Life.app runs voice (docs/plans/2026-11-28-one-mac-app.md).
- One list of voices to name covers the whole history (owner's decision, 9 Nov 2026). Exact average linkage uses
  group vector sums and counts instead of an all-pairs matrix before the sample set grows. Cards with playback come
  first, then by the words a name unlocks; overheard groups with at least 300 words are eligible. Brief strangers and
  media are left out. Clips are built only for returned cards (`docs/voice/processing.md`, "Speakers").
- Unnamed samples no longer expire by age (owner's decision, 9 Nov 2026). This replaces the previous promise to delete
  voice data that was nobody's evidence after a month. Samples stay until named or rejected; strangers' samples
  remain negative references. An unnamed or several-person voice is still nobody's evidence. Only clips attributed
  by the owner become person evidence; retention grants no permission to send embeddings outside the server.
- Old voices recover through the existing sampler (owner's decision, 9 Nov 2026). One database migration reopens
  conversation-held jobs with stored audio. The sampler alone decides eligibility, preserves existing samples and
  owner assignments, retries least recently attempted jobs first and permits only one pending pass at a time.
  Dictation and unsafe old audio remain excluded; recovery never transcribes again.
- Split voices use the existing nearby naming path (owner's decision, 9 Nov 2026). References cover the whole
  conversation and the job's own direct matches, with the measured thresholds unchanged. No chaining, automatic
  person merge or new evidence: the owner's assignments win. For a lone profile, `rankPeople` scores the missing runner at 0.6 (confirming review, 9 Nov);
  no caller bypasses it. A 0.65 voice fails ordinary, candidate and nearby profile naming; a 0.55 owner
  short turn fails its margin. Owner turns at 0.65 still match through the existing 0.6 owner threshold.
  Current `origin/main` (30d9002d) uses zero and names the 0.62 borderline case; its null regression
  expectation and incident comment were restored from the last review commit's parent (3741c5f3).
  Offline `bun apps/voice-server/scripts/eval-voices.ts --check` passed: 4,146 turns, all baseline
  counts unchanged; no answers or baseline rewritten. This replay excludes nearby naming and candidate sets,
  which are covered by synthetic regressions.
- **"Not anyone I know" is a stranger the owner doesn't care about** (the owner's words, 3 Nov 2026). A voice that
  sounds more like those than like anyone named is a stranger too (status `stranger`): never named, grouped,
  recovered or asked about. Its samples remain negative references.
- **"Not relevant" is its own answer** (the owner, 11 Nov 2026: "sometimes people I know but lazy to input name or
  think they're not relevant"). Status `not_relevant`: that voice is not asked about again, its samples kept, never a stranger's
  reference, so a friend's voice left unnamed teaches no stranger; the same person in a later conversation is a new
  voice and may be asked once more. Earlier "Not anyone I know" answers stay as given.
- **The phone's names follow the voice** (11 Nov 2026): the name pills are ordered by the card's `likely` (his people with a voice profile, the most like the voice first), then by
  name. "Several people" is answered by ticking who is in it; naming a clip stays the precise path and adds to the
  ticks. With a tick, nobody unknown is sent.
  Under a clip, people add up: a clip several of them speak in is sent as that turn's `several` (the owner, 11 Nov:
  "within cards I can't select several people"); "Don't know", a video or someone new stand alone.
- **Places come from the phone's fixes and Apple's names**, on the device and free. No Google, no saved places. The
  server keeps the whole location history, behind the same auth as everything else.
- **Search: keywords on the phone, meaning on the server.** The phone's trigram index always works offline; the
  server adds passages found by meaning and by every word typed, the two rankings fused: a passage both find
  outranks one only one finds.

## Readers and glances

- **Readers use a contract, not the phone's API.** A reader such as Life follows the feed with its own `read` or
  `corrections` token, never writes in the background, and lifelog never calls it (`docs/voice/voice-source.md`).
- **lifelog signs no tokens for readers.** Its OAuth issuer (`packages/auth`, Better Auth) signed Life's tokens until
  24 Oct 2026; Life now signs its own (Life's `oauth.ts`, approved by a pairing code on the Mac), so the issuer, its
  pages, `AUTH_SECRET`, `LIFE_URL` and the `auth_*` tables went. A reader reaches lifelog only with its own `read` or
  `corrections` token.
- **Events trace each chain.** Every step the owner relies on (pushes, the Mac socket, quiet ranges, uploads,
  ElevenLabs, what the phone saw) is an event of ids, states, counts and status codes, kept 14 days; `bun run events`
  reads them in time order beside the Mac helper's log.
  The phone's own outages are its events: `life.call.failed` (a call that streams no progress, with its tool and kind),
  `maclink.dropped` and `maclink.redialed` (a Mac link the Mac dropped, then the dial the next request made for it, by
  the Mac's id prefix): `bun run events maclink`, `bun run events life.call`. A card's push the notification extension
  showed as it came is `notification.fallback` (`timedOut` or `unread`, after how many ms); the extension's events wait
  in the app group and go with the app's next start in the foreground, each with its own `at`.
- **Widgets, controls and the Watch read one snapshot** of the Pendant's last reports with their times, and each
  decides freshness when it reads, so a glance turns to "last known" on its own.
- **A pause holds while the link that confirmed it is up.** A paused Pendant sends nothing, so the usual 6-minute
  freshness would turn it to "last known"; but a pause ends only by a press or a command, and either pushes a status
  on the same link. Recording keeps the 6-minute rule: the firmware can stop on its own.
- **Face buttons try the background, then open the Watch app.** A Watch face button's intent runs in the Watch app
  (`allowedExecutionTargets`), tries the phone for 2 seconds in the background, then brings the app forward. Going
  through the server doesn't help: background pushes are throttled and dropped after a force-quit.
- **Only the Pendant's own changes notify.** A pause or resume the app asked for stays quiet; a lost link waits ten
  minutes before it says so.
- **The Pendant's button asks no AI.** PR 595 cut the press that sent the last minute to Claude or ChatGPT. The server
  has no code for it.

- **Chat voice notes are heard like blocks, and stored by Life** (20 Nov 2026, the owner's yes to Thai through Scribe).
  One way to hear: the endpoint and the worker share `hearRouted`; the endpoint keeps no audio and makes no job, so
  the archive stays the pendant's. Its paid send is claimed by the file's hash before it leaves. With no speech service
  set, the whole note goes to Scribe (the owner's pick, 30 Nov 2026, #1708).

## Apple Health

- Apple Health has its own sequence cursor in `apple_health`, outside `change_log`. A day's hundreds of
  measurements must not wake the phone's voice long poll or Life's voice watcher. Only the device token opens
  `GET /apple-health` and `POST /apple-health`.
- The phone reads sleep and workouts from Health, never writes to it, and keeps one acknowledged end per kind. Health is
  its durable store; a failed chunk is read again. The seven-day overlap catches recent changes, not deletions or
  measurements arriving more than seven days late.

## The repo

- **Better-T-Stack's layout, with lifelog's own tools.** The owner's platforms plan (22 Oct 2026) ran
  `bun create better-t-stack@latest lifelog --frontend none --backend hono --runtime bun --database sqlite --orm drizzle
  --api none --auth better-auth --payments none --addons turborepo biome ultracite skills --examples none --db-setup none
  --web-deploy none --server-deploy none --no-git --package-manager bun --no-install` (3.47.0) into a scratch folder,
  and the repo moved into its shape: `apps/voice-server` (Hono), `packages/voice-db` (Drizzle, SQLite), `packages/auth` (Better
  Auth, as it already was), `packages/config`, a Bun workspace with a catalog (every version two packages share),
  Turborepo, Biome with Ultracite and the skills lock. The native apps stay in `apps/`. Left out of the skeleton:
  varlock (`config.ts` validates the environment with Zod), tsdown (the server ships as `bun build --compile`), libsql
  and Drizzle 1.0's release candidate (the archive is `bun:sqlite`, synchronous on purpose), `bunfig.toml`'s
  `env = false` (the server reads `apps/voice-server/.env` in development), a hoisted install (nothing runs a binary from
  `node_modules`: Host downloads its helpers pinned) and `bts.jsonc` (this entry keeps the command).
- **Clients are generated at build time, never committed.** The Android app's `api/` module is generated
  from the whole contract (OpenAPI Generator; tuples read as JSON), so a contract change needs only a rebuild. Plan of
  record: the iPhone moves Kit's hand-written `ServerAPI` onto a generated Swift client (Apple's
  swift-openapi-generator) in one PR, so the client lands with its first caller. That generator drops a nullable
  property (`anyOf` with `type: null`, apple/swift-openapi-generator#817); the PR handles it or waits for the fix.
- **A card's context is read by Apple's swift-markdown (21 Nov 2026, decision 81).** Kit's `ContextMarkdown` turns it
  into the blocks the context sheet draws; `AttributedString(markdown:)` reads only inline text. It is the one package
  from outside the repo, pinned exactly in `Kit/Package.swift` and `Kit/Package.resolved`, and kept in its own target so
  the Watch and the extensions never link it.
