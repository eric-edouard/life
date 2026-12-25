# Processing

What happens to the Pendant's audio after capture. The server does most of it: it keeps the audio, transcribes it,
groups it into conversations and recognizes speakers. The phone's part is short: it labels
speech and uploads it as fragments; the server cuts the blocks. Who owns what between them: [`docs/voice/sync.md`](sync.md).

## On the phone

One run (`Driver` in Kit; `SyncStore` in the app starts it) goes after each Bluetooth sync that saved audio (in a
Bluetooth wake too), on the server's silent push, in a background processing task, when the app comes forward and
when the network returns. A run cut short loses nothing: the next resumes. Capture never waits for it. In order:

1. **Derived audio.** `DerivedAudioWorker` decodes new pages into playback files and labels each second (Silero,
   Apple's sound classifier). It rests while the phone is hot. A job is timed by the clock from its first page on
   (the last anchor before it and those after), not by every sync ever. Each file's sidecar goes to the timeline's
   index before the job completes: a crash in between runs the job again, and it hands its finished files again, so
   nothing lists the derived directory. Once a day, playback files whose audio ended over a week ago are deleted to
   save space; their labels stay, and playing or exporting such audio encodes the file again from the source packs
   first.
2. **The timeline.** `TimelineScanner.scan()` reads new pages (in the order they were stored, so a page filling a hole
   below pages already scanned still counts), gaps, clock syncs and pauses into spans in `timeline.sqlite`, and notes
   from where timeline facts changed (the labels came in with step 1).
3. **The owner's edits** (`Outbox.replay`), in the order made, each made into its request as it is sent, before any
   upload, so an edit never waits behind a backlog.
4. **The feed** into the library's cache, page after page, before any upload: the fragments then leave out the
   newest quiet ranges, and the cursor moves back for the fragments the server withdrew. A pull that fails doesn't
   hold uploads back: they go with the quiet ranges the cache has, then the run stops. In the foreground it is then
   long-polled.
5. **Uploads** (`Uploader`). Speech fragments first: the kept speech of whole pages from the cursor on, remuxed
   directly as Ogg Opus 16 kHz from contiguous packet-aligned Pendant Opus frames (falling back to PCM re-encode only
   for mid-packet cuts, gaps or bad frames) and put once (`PUT /sources/{id}/speech/{firstPage}`). The server joins them into blocks and
   decides when a block closes (`cutter.ts`). Where a fragment ends (`SpeechFragment.next`), within 90 s of speech:
   at the last pause, a page's end outside kept audio with speech after it or heard-through past it, so speech still
   going on waits and seams fall in silence; with no pause and a minute waiting, inside the latest second the
   analyzers call non-speech; with neither, at 90 s. A live button press or a "Hey Life" cut (`Uploader.noteCut`:
   3 s before the greeting, and a second past his end of speech after it, from the live pages,
   `HeyLifeSpeechEnd`) ends one at the first whole page reaching it, with no heard-through wait. Then timeline facts (`FactsBuilder`,
   [`docs/voice/timeline.md`](timeline.md)), with `heardThrough` and `sentThrough`: where the first kept second not sent
   starts, or heard-through when none waits. The server closes blocks on it.
   His end of speech is heard from the wake's start, first in the audio already kept
   (`HeyLifeLiveWords.retainedChunks(since: wake.start)`), then in each live page: once he spoke 0.5 s, 1.2 s with no
   voice ends it where the voice stopped. Silero decides which frames are a voice (Kit's `HeyLifeVoice`, CPU only, so it
   runs with the app in the background); loudness decides only when it can't load or fails. His next words re-arm the ask
   from the last cut. Once per wake the phone logs `hey_life.turn_end` (`HeyLifeTurnRecord`,
   `bun run events hey_life.turn_end`): where and when his speech ended, by what (`docs/voice/hey-life.md`), and
   whether he spoke again within 15 s; no words.

   The server accepts a wake mark only while the owner's `heyLife` switch is on (Life's setting
   `voice.heyLife`, off by default); off, it answers `accepted: false` and nothing changes. A device
   posts a possible greeting to `POST /sources/{sourceId}/wakes` as `{ start, end }`: `start` when the
   phrase began, `end` when its detector fired, at most 5 s later (else 400). The server keeps the
   newest eight in memory, so a second "Hey Life" never takes the first one's place: each block is cut and sent with
   the wake it holds, and with the first when it holds two. The next mark drops the ones whose ask stopped listening
   and whose job is done. A restart loses the acceleration and leaves normal processing intact.
   A marked block closes early once sent-through and the next fragment, if present, prove two
   seconds without kept speech. Sooner when the phone heard his speech after the greeting end: it posts
   `POST /sources/{sourceId}/wakes/speech-end` as `{ start, speechEnd, closed? }` (a held mark's `start`, within
   a second, else `accepted: false`), and the marked block closes at the fragment whose kept speech reaches `speechEnd`. He may speak
   on: a later speech end for the same wake, within the two minutes an ask listens from its first wake's start and even after its job completed,
   closes the block holding it after the wake's, so his continuation goes in seconds.
   `closed: true` says his request ended there: no later end reopens it, and nothing after it is taken as his ask.
   It still needs Mac proof and passes the quiet checks. This short
   pause never sets `endedOnSilence` or creates a button press. The cut runs as soon as the mark or
   a later fragment arrives, even while other sends are under way.

   A mark inside kept audio puts its eligible job first among recordings, and so does a pending
   button press for every job on its source it waits on, from 120 s before `pressedAt` (`claimDueJobs`:
   the wake's job first, then the oldest pending presses' jobs). The wake's job does not wait for a block
   already at the speech service: it takes one extra local slot (`drainPool`) and goes with
   `X-Priority: interactive`, so the background block yields to it between model steps, on the same loaded
   models. Dictation still goes first: the wake's block yields to `/dictate` the same way. A wake's job that was not sent after all (MAI or the speech service busy) goes again after 5 s the first time; any other requeue waits a minute. A press's words stay on local transcription.
   The transcription mode and its permissions stay the same. The local speaker check starts beside the MAI send, not
   after it (at interactive priority for wakes, and at ordinary priority for any hybrid block sending turns to MAI): the
   clean turns the local words draw are embedded as soon as local speech answers, and the stored transcript reuses each
   embedding whose range it wants exactly (the same range gives the same vector), embedding only ranges MAI's words
   moved. Once local speech answers, the worker also releases its local speech slot before waiting on MAI so a hybrid
   backlog overlaps the next block's local transcription with the previous block's cloud wait. In `local` mode,
   `/transcribe` skips VoxLingua107 (`X-Languages: 0`), and on Apple Silicon (MLX) when memory isn't short, Parakeet
   (GPU) runs alongside Nemotron and VoxLingua (CPU). An unmarked job
   in the same source and conversation whose capture starts within Life's join gap (15 s) of a marked job's speech end
   shares that interactive scheduling priority (behind a marked wake and dictation, ahead of ordinary work), including
   when it completes before the marked job. Scheduling carries no identity authority. Later clean samples in the same
   conversation trigger another match between a marked job and its sampled peers using the existing recognition rules.

   The wake clip is the marked job's audio from the greeting's `start` to the block's end, in the
   block's seconds (`wakeClipOf`, through the job's map); speech before the greeting is outside it.
   When the marked job completes, the event `wake.clip` records its job id and the clip's `start` and
   `end` (`start` is also the seconds left out before it), never words. By default (`heyLifeTranscriber`
   `local`, Life's setting `voice.heyLifeTranscriber`) the clip stays on the Mac like the rest. On his
   choice `mai`, with Hey Life on and the host's own grant (`LIFE_WAKE_CLIP_GRANTED`, passed with the
   OpenRouter key only for that choice), the clip goes to MAI as one more range of the hybrid route
   (`hearRouted`'s `clip`), alone or beside hybrid's turns, and MAI's words replace the local ones inside
   it. Speech before the greeting and the rest of the pendant audio stay local. Refused, unreachable or
   failed, the clip keeps its local words at once (`wake.clip_local`) and the job completes.

   For live hands-free sends (`POST /dictation/hey-life/verified`), `heyLifeCheck` (Life's setting
   `voice.heyLifeCheck`, in Privacy) defaults to `wake`: once the voice that said "Hey Life" is confirmed
   his, clearly non-owner speakers after it are cut while unsure, short or unplaced words stay in marked
   `isPartlyUnconfirmed` so outgoing messages wait for his Send. Setting it to `everything` requires every
   kept word to be in a clean turn confirmed his.

   One rule decides what goes up: kept speech on every page the server doesn't hold, across the whole archive, read
   an hour of capture at a time. The phone keeps one cursor in `upload.sqlite`: below it every page is with the
   server or has nothing to send. Past it, the server's pages (`GET /sources/{id}/blocks`: jobs and fragments, old
   parts' pages the cutover gave included) are taken out with their audio (`SpeechFragment.unheld`); they are read
   when the cursor moves back or a fragment is refused. The cursor moves back for a page stored below it (a late
   drain, a held page repaired) and for a fragment the feed says the server withdrew (the feed's row carries its
   first page). A page goes in one fragment: a 409 `held` reads the server's pages and renders again without
   them, and the same pages and audio sent again answer the same fragment, so a crash before the cursor is saved buys
   nothing twice. Any 2xx moves the cursor. Another refusal, or an outage, waits 30 s before each retry, and the
   server's page in Settings says why (`upload.failed`). A fragment the server refuses for itself (a 4xx but 408, 429 or `held`),
   or whose stored content can't be rendered, is skipped after three tries (`upload.skipped`, its pages), so the speech
   after it goes; a 5xx never is, nor the phone's own failure (a full disk, a busy store): that speech waits. Offline stops the run. No render starts after a minute in a run, so the edits and the feed never
   wait long behind a backlog; in the background each render is followed by a rest as long as it took, about half a
   core. `upload.sqlite` stays out of iCloud backups: after a restore or on a new phone, as after a reinstall, the cursor
   starts at the page holding the source's `sentThrough`, around the server's pages. Speech from before the cutover that no old part holds goes up this way; the
   server covers audio bought already or from before the Mac's first quiet range (`QUIET_RANGES_FROM`).

   `heardThrough` is the capture time up to which every page is on the phone: stored, a recorded gap, or held (an
   undecodable page kept for the owner), so a held page never stops uploads (`PageSink.savedIndex`) nor the ACK. It comes from the Pendant's last status that had nothing more to send, less 3 s
   (`FactsBuilder.savedThrough`); while a backlog is still on the Pendant, from the start of the last page of the
   unbroken run the phone saved, less 3 s (`Backlog.savedPage`), since the Pendant sends oldest first. The page being written holds 1.5 s of audio (1.64 s at the 99th percentile), and a
   sealed page reaches the phone 77 ms to 0.5 s after the next one opens, never before (measured over 44k pages), so the
   Pendant's clock is within a fraction of a second of the phone's. Speech still going on always reaches
   heard-through, so it never ends a fragment. It runs at most 10 minutes past the newest stored audio (`FactsBuilder.quietAllowanceMillis`): the Pendant stores
   nothing in silence, so a quiet stretch still counts as heard, but a phone clock that jumps forward can't carry
   heard-through, which never moves back, far ahead.
6. **The location history**, in batches of 500.
7. **The raw backup** (`Uploader.backUp`), on Wi-Fi or power: the day's `source.sqlite` snapshot and sealed packs.
   It is not a step of the run: it goes in its own lane beside the runs, so new speech never waits behind an item
   (`docs/voice/sync.md`, `docs/voice/formats.md`).

What never reaches MAI:

- **A quiet range,** read from the feed's rows in the cache, is cut out of fragments, and the server's job worker is the
  gate to MAI (`jobs.ts` `claim`). A fragment a range touches is withdrawn unread, its audio leaves the audio store, and
  the feed says it went (`removed`, kind `job`, the fragment's id); the phone moves its cursor back and sends those
  pages again with the range cut out. The raw packs hold it: stored, never processed.
- **Dictation on the phone** (#802): the iPhone drops pendant audio heard during a dictation before upload, by its own
  clock, so it never reaches the server (`docs/voice/sync.md`, quiet ranges from dictation).
- **Recordings the app plays out loud** (speaker, AirPlay, a car or a Bluetooth speaker; not headphones, told from
  Bluetooth speakers by name only): the phone stores the span, padded 2 seconds and stored again every 30 s while it
  plays, as a quiet range of its own, and cuts it out of fragments. Once closed, the span goes to the server through the
  outbox, in pieces, so words already bought inside it are hidden there too. Spoken phrases require a saved quiet
  range before speaking on any route, because headphones may disconnect mid-phrase.

## On the server

Details of each step are in [`docs/voice/transcription-server.md`](transcription-server.md) (blocks, jobs, cost) and
[`docs/voice/timeline.md`](timeline.md) (grouping). In short:

1. **Fragments stored, blocks cut, a job created.** Each fragment goes to the audio store. The server closes a source's
   open fragments into a block itself (`cutter.ts`): at 2 minutes of speech, on a pause of 5 s the phone saw
   (`sentThrough`) once it holds a minute, or 30 s after its last speech with nothing kept since, by its own clock. In a
   closed block, a fragment bought already is covered (its audio leaves, its pages stay
   held) and one a quiet range touches withdrawn (its audio leaves, the phone sends its pages again); the other
   fragments are joined into one job, `queued`. A block that fails three times (`block.failed`) is withdrawn too. The
   worker's `claim` checks the quiet ranges again before it sends: a range that came after the block
   closed withdraws the whole job.
2. **The worker transcribes it** from the audio store. It saves the returned words and speaker turns.
3. **Turns.** Each transcript becomes turns in capture time (`turns`), through the job's time map. A conversation's
   words are the turns that start inside its range; dictation and media are hidden in one place (`keptWords`).
4. **Grouping** for the source runs over the block's range, forward-only (`docs/voice/timeline.md`). Conversations change
   in the feed.
5. **Speakers** are recognized from the job's own audio (below).
6. **The voices read** rolls for every conversation whose words changed (below).
7. **Waiting reasons** are written on each live conversation and logged when they change.

### Latency

Targets, while the Pendant is connected and the phone online: speech to words about 5 minutes or
less; every wait has a reason. `GET /status`
shows what happened over the last day, as the median and 90th percentile: seconds from a block's last speech to its
upload, and from its upload to its words (the chapter latency of runs before version 12 stays). The phone uploads at each
Bluetooth sync and when the app comes forward. While the latest heartbeat says the Pendant records and the Pendant's
heard-through is more than 5 minutes behind, the 5-minute tick sends the phone a silent push to send what is ready
(`askForUploads`, `ready: "upload"`), so at most one every 5 minutes. Only the iPhone's sources count: a raw-page
source's heard-through is the server's own and never hides the iPhone's lag. If it is behind by more than the owner's delay
(Settings, Alerts: Off, 10, 15 by default, 30 or 60 minutes), the same check sends one visible alert, "Open Life"
(`ready: "open"`). Tapping it opens the app, which uploads as it comes forward. It goes once per episode: only the tick
that first finds the delay passed sends it, so a deploy in that 5-minute window skips it.

"The Pendant records" has one rule on the server (`pendantRecording`): the heartbeat's last confirmed state
(`recording.lastKnown`), else its current one. The phone keeps the last confirmed state across a lost link, while the
current one turns `unknown` until the Pendant reports again. The Pendant keeps recording to its flash while it is out of
reach, and its audio comes once the link is back. So the push keeps going, a stalled conversation keeps waiting on the
phone (`phoneQuiet`), and `GET /status` keeps saying it records. The last confirmed state has no age limit: a Pendant
whose battery died keeps the push going until the phone's app restarts. The phone sends a heartbeat when this value changes (`HeartbeatSchedule`), so the two change together.

### Waiting reasons

A conversation that isn't finished says why in the feed (`waiting.reason`, `since`), and the app says it as a
sentence. While a job over it isn't completed, the reason is `transcriptionOff`. Otherwise, `phoneQuiet` when
heard-through is more than 10 minutes behind and before the conversation's end while the Pendant records (audio of it
the phone hasn't sent), and, with AI on, for a conversation with words that is still open or due (The voices read,
below), `macAway` (its voices wait for the engine).

### Pausing transcription and AI

Two switches, Life's settings `transcription` and `voice.ai`, changed only through Life's settings gate (his
Settings screen, Ask Life, or `bun life settings set transcription false --said "<his words>"` on the Mac):

- **Transcription** covers audio to MAI and voices to `apps/voice-identity`. Off, blocks still go up and wait on the
  server (`waiting.reason` `transcriptionOff`). Jobs already with MAI still finish and come back.
- **AI** covers the voices read on the Mac (`pipeline.ai`, the switch's name `ai`), and is off by default. Off, no read is
  made or waited for: nothing is due, and turned back on, the next drain looks at every conversation once. Search's embeddings run on the Mac's embedder, under neither switch.

The server keeps both in one row (`processing_switches`) and checks them before every call. The phone reads them in
the feed; Life's gate sets them (`PUT /switches`). Turned back on, what waited goes on by
itself. The Pendant sheet shows no card for it (Settings does), and no screen offers a summary while AI is.

The same row holds `openAppAfterMinutes`, the delay of the "Open Life" alert (Settings, Alerts; 0 is off). It is not
a switch, but it is set the same way.

### Who transcribes

The `transcriber` switch applies to pendant blocks, chat voice notes and phone fields explicitly set to use the host.
The local composer has its own stricter rule below.

- `local` keeps every recording on the Mac. Parakeet Ultra stays loaded.
- `hybrid` first runs the speech service locally. Nemotron supplies the speaker turns and VoxLingua107 the top
  language on each turn of at least one second. English, French, German, Spanish, Italian and Portuguese stay
  on Parakeet, as do unidentified and shorter turns. For other languages the worker sends only complete Ogg Opus
  packets inside the selected turns, without padding or location rules. It maps the timed words back to the original
  recording and keeps the local speaker labels.
- `mai` authorizes whole recordings for cloud transcription. Missing local speech never activates this mode.

Only an explicit cloud choice permits sending audio and vocabulary to Microsoft MAI Transcribe 2.5 via OpenRouter.
An existing key or language list alone grants no permission. See [the worker](transcription-server.md#the-job-worker)
for failures and paid send recovery.

### Chat voice notes

`POST /voice-notes/transcript` returns text and timed words. The voice server never stores the audio.
A claim keyed by the file hash in `voice_note_hearings` prevents duplicate paid sends. Notes heard before
word timing was available retain their original text and charge. An interrupted send is never bought again.

### A field's dictation

While recording on the iPhone, raw 16 kHz mono PCM is written progressively to a local recovery journal (`lifelog/dictation-recovery/`, excluded from backup) and is deleted only after transcribed words land in the draft or the user explicitly discards it, or after 7 days unlanded. Any transcription failure keeps the audio on disk for **Try again**.

There is nothing to choose (the owner, 23 Dec 2026). The iPhone hears a dictation with Apple's on-device `SpeechAnalyzer` once he stops, in the first three languages of the iPhone's own list (`SpeechTranscriber` for all it can write, together; then, only when that is doubtful, `DictationTranscriber` for a language it lacks, as Thai, since beside it every language takes many times longer): the language Apple is surest of is what he spoke, so nothing detects one. One more language costs about 0.1 s on a Mac. No audio goes to Apple's servers, and no words show while he speaks.

Another language makes Apple write sound-alikes it isn't sure of, or nothing for that stretch while it stays sure of the rest. So `Doubt` (Kit) reads the winning language's word confidences and the voice under no sure word: under 0.75 on average or over 2 s uncovered is mild doubt, under 0.5 or over 3 s is strong. Voice is sound within 18 dB of the recording's loud end and over -45 dBFS, so pauses and a room's noise never count. Sure words land at once and nothing leaves the iPhone. Doubtful ones take the paired computer's hearing of the whole recording (`POST /dictation/composer`, `AppleThenHost`), so a dictation that changes language is never stitched. Its head start: while he speaks, every 4 s the last 4 s are heard on the iPhone, and from the first doubtful ones on the recording so far is sent (`X-Preview: 1`), which loopback Parakeet alone hears.

The computer has 15 s, or 4 s for mild doubt when it never answered before. Without its words Apple's land under a line saying some may be wrong, filling the field instead of sending. A computer that heard a phrase in a language Parakeet doesn't have and sent nothing to MAI answers `unsure`, and its words land the same way; when it sent another turn, such a phrase is not marked. With no Apple words at all it has 90 s, then the field says the computer's own reason and keeps the recording; a computer that hears nothing locally (503 `identity_busy`) leaves Apple's own error.

On the computer, only the loopback speech helper (`POST /dictate`) hears it, running Parakeet Ultra with **full voice-pipeline priority** (background `/transcribe` and `/embed-ranges` yield between stages and 30 s Parakeet slices, and `voice-server` defers new background dispatches meanwhile). What is sent while he speaks runs Parakeet alone; finals add VoxLingua107 on each phrase, with no speaker turns. When both `voice.transcriber` and `LIFE_CLOUD_SPEECH_SCOPE` are `mai`, a final goes whole to MAI instead.

The iPhone sends only what the computer doesn't hold yet (`ComposerUpload`, Kit), so Send costs the same however long he talked. Each request carries the bytes after `X-Kept`, with `X-Recording` and the digest of the whole recording so far (`X-Sha256`); the voice server puts it back together byte for byte in memory (`heldRecordings`) and hands everything below the same whole Ogg as a whole send. A preview's `held` confirms what is kept, and only that is left out next. Kept audio is dropped when the final arrives, or after a minute of silence. When it doesn't match (a restart, a lost request), 409 `send_whole`, and the phone sends it all at once. Try again sends whole. A final's `dictation.heard` says the `bytes` it brought and the `bodyMs` they took to arrive.

The voice server still has the whole recording each time, but only its end is heard again (`X-Resumable`, `apps/voice-identity/app.py` `dictate`). Once more than 20 s is unsettled, the words before a pause settle: the speech service keeps those words, their languages and a digest of their audio in memory, never audio, until the final, or about a minute without a request. A request whose audio starts with the same bytes goes on from there; any other is heard whole. So a preview or a final costs about the same after ten seconds or ten minutes. On a made-up script read aloud this made as many mistakes as hearing it whole (87 and 86 in 534 words, most from one synthetic voice).

A final in Parakeet's languages lands at once, under `hybrid` too. A phrase is his sound up to half a second of quiet. One of 2 s or more is judged alone, a shorter one with its neighbor (alone, the check mostly guesses wrong), except a second or more of sound Parakeet wrote no words for, as it often does with Thai: that is always judged. A short phrase of a local language often gets a neighbor's label (Occitan, Yiddish), so one with words whose six local languages keep 5% or more of the check's probability counts as local (`route-turns.ts` `isLocalPhrase`; on public clips cut into phrases, French, German and Spanish ones sent away went from 12.3% to 5.3% and others caught from 100% to 99.7%; strongly accented English is still often sent, 45% of its phrases against 67%). The final's `dictation.heard` event keeps each phrase's code and scores, never its words. When any phrase is in another language and both `voice.transcriber` and `LIFE_CLOUD_SPEECH_SCOPE` are `hybrid`, the recording goes through the turn by turn hearing below, where MAI hears the nonlocal turns; in local mode it comes back empty only when none is in a local language. Composer dictation used within a day keeps Parakeet and VoxLingua107 loaded, across restarts (`.dictated` in the model folder, an empty file): reloading them after 5 idle minutes took seconds as he started to speak. While the computer is short of memory (macOS's pressure level warning or critical, Windows' low-memory signal, `short_of_memory`) they go after 5 idle minutes like the others, and Parakeet's GPU memory is no longer kept resident. "Hey Life" is heard as before.

While a "Hey Life" ask listens, the phone keeps a bounded volatile 4 s live packet pre-roll in RAM (excluding historical catch-up and unbounded timestamps, cleared across pairing, source, permission or capture changes), seeds once from packets intersecting `wake.start - 0.5 s` onward with actual packet bounds for `from`..`to`, and posts the pendant's frames to `POST /dictation/hey-life` about once a second to show the words in the ask's bubble and Live Activity. The route hears them as a composer preview (Parakeet only, never MAI) after the same check as the pipeline: no quiet range touches them, else 503 `held`; audio longer than its `from`..`to` (at most 10 minutes) is held too, since its stamps would not bound it. It strips all text before the matched greeting and withholds words with no greeting or nothing asked after it (empty `text`), keeping later follow-up sentences intact. The real ask still comes from the marked job; a wake's `/transcribe` and `/embed-ranges` run at interactive priority, so a preview never holds them.

Once an ask has 10 s of audio, and again each 10 s more, the voice server hears it so far behind dictation (ordinary `/transcribe`, one `/embed-ranges` call for each finished turn), one at a time, so the check at his speech end has only the newer voices left to compare. The speech helper remembers each embedding by the exact samples it came from, in memory, for 60 s after its last use. Nothing is decided early: the check hears the whole ask again and judges every turn as before, and drops early work still under way.

Final composer answers are cached in memory for ten minutes only when non-empty; previews, failures, and empty answers are never cached so Try again always re-runs.

### No limits

Nothing holds or caps transcription: every admitted job goes. Spending counts every job.

### Speakers

The paired iPhone can check `GET /owner-voice` (which returns `state` and the owner's `exemplars`
count for the current model: setup rows plus distinct evidence conversations) and explicitly save
references with `POST /owner-voice` (device token, Ogg Opus, 8 to 20 seconds and 1 MiB at most).
On Mac and Windows, this requires the full local speech service. One that only recognizes voices
([providers](providers.md)) takes no sample and answers `unavailable` until a voice is known; confirming a turn already
heard works with it. Nemotron checks for a single speaker
before overlaps are resolved. MECT-B2 embeds at least eight seconds of that speaker's speech,
excluding gaps. The server keeps each reference in `owner_voice`, grouped as its own exemplar in
the normal profile for that exact model and revision. It creates the owner if missing, and blocks
setup if multiple owners exist. Saving again when the owner already has evidence adds another
reference; an identical retried upload adds nothing. No setup job, transcript or audio file is
created. Wake and recognition thresholds stay the same.

To recover recognition from existing history, `POST /owner-voice/candidates` (device or Life token) unions
caller-supplied turns (such as refused wakes) with the newest 200 unnamed "Maybe you" samples of the
last 30 days, cuts overlapping or stretched-word turns down to their longest clean single-speaker
run of at least 3.05 s at 16 kHz (`cleanClipRange`, leaving safety margin above the 48,000-sample
minimum in `apps/voice-identity`), runs the full confirm validation (not media, not attributed to
another person, no quiet range in its block, playable Ogg covering the clip
range, current model and local speech available, no owner answer yet), leaves out turns that ended
less than 2 minutes ago, ranks them by recency then length, and pre-embeds any candidate without an exact-bounds cached
sample sequentially in memory under a shared 20 s deadline (up to 8, writing nothing to SQLite, and
dropping any clip whose embedding fails or misses the deadline). It returns at most 2 per
conversation and 8 overall, each with its clean `[start, end]` seconds in
`GET /transcripts/{jobId}/audio` and the transcript `words` inside that range for read-along
highlighting. If the model or identity service is unavailable, unembedded clips are dropped
(returning an empty list when the model is unavailable). Passing `exact: true` (at most 50 turns)
skips the "Maybe you" union and the 2-per-conversation / 8-total caps, returning verdicts for only
the requested turns as `{ candidates, unavailable }`: `unavailable` lists only turns definitively
ineligible under the same rules, each with its `reason`, while turns not evaluated because the model/identity service is
unavailable, transcription is paused, audio storage is unreachable, or the 20 s embed budget ran out appear in neither list so the client retries later.
A turn asked for exactly, or confirmed, has no minimum age.
`GET /owner-voice/clip` (Life token) returns one turn that passes the exact lookup's stored rules (the speaker model is
not asked, so a turn whose embedding failed still plays; the confirm checks it), as 16 kHz mono WAV
in base64: the server works out the range, so the caller never holds the block around it, which may hold
other people. WAV because Apple plays Ogg Opus only from macOS 15.4 and Life runs on 14.
`POST /owner-voice/confirm` (device or Life token,
required `{ jobId, turnIndex, start, end }`) revalidates the same rules (requiring at least 48,000
samples at 16 kHz), checks the clip range against the server's derivation (within 50 ms, else
recomputing), and keeps defensive refusal codes (`too_short`, `overlap`, `media`, `someone_else`,
`quiet`, `no_audio`, `answered`, `model_unavailable`, `identity_unavailable`) for
races instead of silently adding nothing. Cached DB samples are reused only when the turn has no
overlap and exact 16 kHz sample bounds match; preparatory embeddings are reused from the bounded
in-memory cache on an exact `(model, turn, speaker, 16 kHz bounds)` hit; otherwise the server embeds
that exact clean range locally through `POST /embed-ranges` (a job with no live conversation is its
own exemplar group), then persists the sample, per-turn owner answer and evidence inside one
transaction and schedules speaker upkeep. Only explicit owner confirmation writes to SQLite or adds
evidence; recognized turns never do, words stay between the server and the paired phone, and nothing
is written on refusal.

The computer's setup teaches the voice through the pendant with these routes, by the same helper commands on
Mac and Windows: `life voice owner-state`, `owner-turns <since>`, `owner-clip <jobId> <turnIndex>` and
`owner-confirm <json>` (`voice-server/teach-owner-voice.ts`). Life takes the newest 50 turns of its own
voice store begun since the page opened. A turn begun up to 5 s before counts only if it ended after the
opening: a phone clock may run a little behind. Finding and playing save nothing. Only the owner's yes does,
and an agent is refused `owner-confirm`. After a confirm that failed or was answered already, Life reads the state
again: a voice it knows by then is a success.

From his last word to the clip: the phone cuts and sends the speech once a page ends in a pause (at most 15 s
between runs in the background), the block closes 30 s after the last kept speech (`cutter.ts`), it is
transcribed, the watcher's long poll brings its turn into Life's store, and the step asks every 3 s. In a room that
stays noisy the block closes later: at a 5 s pause once it holds a minute of speech, or at 2 minutes.

When a block's job completes, the server cuts its clean turns itself (`excerpts.ts`). A clean turn has a
speaker, at least 1.5 s and no overlap with another speaker. A word stretched over 3 s (the provider sometimes
stretches a word over speech it didn't transcribe) stays out: such a turn gives the longest run of its words between
stretched ones, from first word's start to last word's end, if that run is still 1.5 s. `sampleRange` in
`apps/voice-server/src/speakers/sample-quality.ts` is the one rule. Clean turns are cut
from the job's own Ogg Opus, longest first up to 200 per job, each to its first 30 s. The audio and the turns' ranges
go to `apps/voice-identity` once (`POST /embed-ranges`), which returns one embedding per range; they are stored as voice
samples of source `server`, and the server recognizes. Identity gets the whole Ogg, so a block whose map touches a
quiet range (dictation, playback) is never cut, nor is an old job's audio the phone sent again in the Dec 2026 backfill:
it may hold dictation from before the Mac kept quiet ranges. A turn the phone sampled before the rebuild keeps that
sample. When local excerpt capacity is full (`job_busy`) or `apps/voice-identity` answers busy (`identity_busy`), the
sampler records `excerpts.skipped` once per job and reason for that busy spell and keeps the job in a bounded
in-memory pending set (keyed by job ID, draining on slot release or bounded retry backoff, marked wakes first, then
nearby continuations, then ordinary jobs, expiring stale work after 2 minutes). The 5-minute tick still retries
unfinished jobs held by a live conversation, with no age limit. Each job keeps its
last attempt time; least recently attempted goes first, so an identity outage on one job cannot starve the rest.
Only one pending pass runs at a time. A one-time database migration reopens every conversation-held job with stored
audio, including jobs whose samples expired; the same sampler decides which clean turns still need samples.
Recovery can add evidence for an existing owner assignment through `evidenceFromAnswer`, but never changes that
assignment. The phone sends no voice samples.
Only owner actions create people or add person evidence. Recognition writes `recognized` assignments, preserves
owner rows and never adds evidence; nearby matches never add evidence or propagate inferred names.
Recognition never sends audio for transcription.

Who spoke each turn (`speakers/decide.ts`, measured against the owner's answers: `eval:voices` replays `match` alone on a
frozen copy of them, and the gate fails when a change moves its committed counts until `eval:voices` rewrites them):

- A person's profile is one exemplar per conversation of their evidence: the centroid of its clips of 3 s or more. A
  voice's likeness to a person is its mean cosine to their two closest exemplars: one voice sounds different by room,
  microphone and call, and a single centroid blurred a phone voice into the room it was learned in.
- A speaker's clean turns together are the person their voice matches: likeness at least 0.6 and 0.1 ahead of the
  next person, with at least 8 s of clean speech.
- A voice under 8 s of clean speech is compared too, at likeness 0.5 and 0.2 ahead of the next person, for a person
  only: never a stranger, no unnamed group, no nearby reference (it has no voice vector). Measured on 1,890 short clips
  he named: 36% named, 98.9% right.
- A voice whose clean samples all went to turn rows recognition wrote is compared the same way on those turns' samples, so its other turns follow it; turns the owner answered are left out.
- A turn whose own voice is nearest the owner's, at 0.6 or more, is his, whoever the speaker is: the provider often
  puts him and someone else under one speaker. A turn under 6 s needs only 0.5 if it is also 0.1 ahead of the next
  person (short clips score lower, and his short requests said alone stayed unnamed). His own correction of a
  turn wins, and recognition never replaces it.
- "Not relevant" (status `not_relevant`) only stops the question for that voice (a later conversation may ask again): maybe someone he knows, so its voice is nobody's
  reference and nothing is scored against it.
- "Not anyone I know" means someone he doesn't care about: a stranger. A voice 0.05 more like the strangers (one
  exemplar per conversation of their clips) than like its nearest person is a stranger too, status `stranger`: no
  name, no turn moved to anyone, not named from nearby, in no unnamed group and never in "Who's this?". Measured on
  his answers: 16 fewer turns credited to him and 2 to someone else that weren't theirs, no right name lost; this
  holds for new recognition (turns already moved to him stay). A reader's `to: "unknown"` counts the same. Never
  among the owner's candidates. The strangers' samples stay as negative references, outside recovery and cards.
- An answer (the phone's, "Who's this?", or a reader's correction) writes the owner's row and moves its
  evidence, nothing more; a minute later the sweep matches every transcript again, that one included.
- Who a turn is: its own row (the owner's correction of it, or a turn moved to him), else its speaker's. One rule
  (`apps/voice-server/src/store/assignments.ts` `speakerOf`) for the feed, summaries, readers and new evidence, and a turn named on its own is never a
  sample of its speaker's voice (`ofItsSpeaker`).
- A voice that matches no profile can take a person named in the same conversation, across jobs or within its own
  job. When it cleared 0.6 but was too close to a runner-up, it takes its nearest person if that person was named
  there and leads everyone else named there by 0.15. Else it takes the name of a voice there that sounds 0.70 alike
  and leads the next person by 0.1. Only voices the owner named or that matched a profile at 0.65 count as references;
  references are fixed before nearby naming, so a voice named this way never names another or becomes evidence.
  For a lone profile, `rankPeople` scores the missing runner at 0.6, in every caller: ordinary and
  candidate matches need a 0.1 lead over it; nearby profile naming needs 0.15. Closed choices do not bypass
  this margin. Owner turns at 0.6 still match without a margin; weaker short turns need the same 0.1 lead,
  except on an install that knows no voice but the owner's: there his short turns keep the measured 0.5 bar (no
  runner to lead), since the missing runner guards other people's thin profiles, not his (21 Dec 2026).
- A provider speaker can hold several people. After the owner's turns leave it, recognition groups its remaining
  clean sampled turns within the job, label and embedding model by exact average linkage. It splits only when every
  group has at least two sampled turns and `minSpeakerSeconds` of speech, and every pair of group centroids
  has cosine at most `notThem` (0.2). Failing the grouping threshold alone does not establish another person. The largest
  group keeps the label's row; other groups get recognized turn rows and go through ordinary matching and nearby
  naming. A split supplies no name or evidence; unsampled turns stay with the label, owner rows win and written turn
  rows are kept. The phone keeps one card for the label's main group; the map lists split groups and names each
  group's turns through the per-turn route. Regroup can join them again.
- "Several people" in "Who's this?" or on the map lets the owner name each clip in place, its turn alone (one of the
  owner's people, someone new, or "don't know"), then Done says who: those the owner named, the owner, and
  "unknown too" if a clip was "don't know". The owner's row on the voice holds them (`candidates`)
  and names nobody, unless one other person is picked without "unknown too": the turns no voice decides fall back on
  that person. Recognition then decides each sampled turn among the candidates only: nearest, 0.1 ahead of the next,
  and at 0.4 when the set is closed (no "unknown too", and each candidate has a profile), else the usual 0.6, at once on the
  answer. A turn's row, once written, is kept. The voice is nobody's evidence and never a
  nearby reference; the clips the owner named are owner rows, and so evidence. Nothing else re-runs.
- Before the multi-select, "several people" named nobody and marked the speaker `mixed`. Those voices come
  back in "Who's this?", each on its own card (kind `several`, past the stranger and media checks) that opens with
  each clip to name; recognition leaves them as they are until then, and the column goes once none is left.
- A person can have other names (Mamie for a grandmother, Jojo for Marie-Jo). Summaries, the assistant's `person` and
  `assign_speaker` tools and "Who's this?" find people by them, so a nickname never creates a duplicate. Naming a voice
  with a typed name that matches the owner (name, first name or alias) or another known person assigns that person instead
  of creating a second copy, and whenever two distinct people's profile centroids come within 0.65 cosine of each other,
  the naming queue flags the pair once as a `same_person` card ("Same person?"). Only the
  owner sets them, on the person's page, and a merged person's name becomes an alias. An answer never learns the name
  the summaries heard: at a table it is often someone else's (a sister's name became another sister's alias, 18 Oct).
- Unnamed voices are grouped across conversations by how alike they sound (0.6, exact average linkage), each night and
  a minute after the owner's answers (`regroup`, with the sweep); a new voice is its own card until then. Group vector
  sums and counts replace the all-pairs matrix, with the same scoring and ties. Computation yields outside database
  transactions; only changed assignments are committed together. The queue asks about each group once across the
  whole history, including overheard groups with at least `NAMING.minWords` (300) words. Brief strangers, media and
  announcements still get no card. A queue card's clips come from the voice's samples, best first, else from its turns with the
  most words. A clip is its turn's words begun in the first 20 s, from the first to the end of the last; a clip of a job with stored audio
  names the job and the turn's start and end in that file (`GET /transcripts/{jobId}/audio`, Ogg Opus, `Range`
  honored), so every card has clips. A job from before the audio store has none, and the phone plays its own recording;
  cards with a clip to play come first, then by the words a name unlocks, counting each turn once. Clips are built
  only for returned cards. A card's id is its unnamed group, or its one voice's `jobId/speaker_0`, the id `fetch` and
  `assign_speaker` use too.

A named voice becomes a recheck when at least half its sampled turns first guess another person,
without evidence from that voice's conversations; the named person must still have a profile.
No route, screen or eval offers or counts a recheck any more; `speaker_assignments.rechecked` keeps the rows it once
marked, unread and unwritten (the rebuild's data-changes list decides them).

On 9 Nov 2026 the owner replaced the age-based deletion promise: unnamed samples stay available until named or
rejected, and rejected strangers remain negative references. The full retention rules are in
[providers.md](providers.md#speaker-recognition-our-own-service-no-third-party). Keeping an unnamed sample longer
does not make it anyone's evidence or allow external transmission; only owner-attributed clips become person evidence.

### The voices read

Since prompt version 12 (15 Nov 2026) a run only reads the voices: who each voice without a person is. It makes no
chapters, summary, title, TLDR or split. Runs of version 11 and before keep theirs as stored: the feed still shows an old
conversation's title, TLDR and chapters (`latestSummary`, `runs.ts`), and nothing writes them again. A conversation with no
such run has a null title and TLDR and no chapter.

The read runs only on the Mac, on the selected ChatGPT or Claude subscription; nothing sends it to a paid API. A call is
waiting, not failed, while the engine is signed out, missing or at its limit. Owner titles are never replaced.

**One rule, one kind of run** (`rolling.ts`, `intelligence.ts`, `voices-call.ts`). Every read is a roll. A live
conversation grouped on the server, of talk, is **due** when its words differ from what its last finished roll read
(`conversations.turns_fp`: its turn keys, and whether it was open), or when its latest run waits. However late its words
came (held audio, the phone offline), it is read once they are there, and it shows `macAway` while the
engine can't answer. With AI on, due conversations roll after each grouping and every 5 minutes while it can,
three at a time, newest first. A drain looks only at the conversations the change log touched since the last one and
those left due, never at the whole archive. At most one roll per conversation runs; a request during a roll makes one
more after it. Each due-conversation read accepts at most 50 candidates and returns at most 50 rows (or its smaller requested limit); the caller pages the remainder. Job claims seek the queued-job eligibility index in attempt/creation order, verified against the production query with `EXPLAIN QUERY PLAN`.

- A roll reads the turns past what the previous run of this prompt version read (the turns they share, in order), at most
  about 24k characters (some 20 minutes of talk), and only words before a block still being transcribed. An **open**
  conversation rolls only a full window; the tail waits until it closes. A longer one rolls window after window until
  its words are covered; then its fingerprint is kept. About one call per 20 minutes of talk, each turn read once.
- One voices call per roll (`voicesCall`): for each speaker token of the transcript, its kind (live, phone, media,
  announcement), whether it talks with the owner, the name said for it with the turns that show it, and the owner's
  person it seems to be. A name counts only with turns of this conversation; a known person only by a name or alias the
  owner has. The run's result is `{ speakerIdentities }`, merged with the previous run's over the turns they share (a
  voice in both takes the newer reading). Its `turns` are those read so far.
- Each roll is a run (`coverage.mode` `rolling`), so every reader shows the latest valid one: the naming queue
  and `GET /conversations/{id}` read its `speakerIdentities`. A roll the Mac dropped waits and resumes in place, asking
  only for what it has no usable answer to (`intelligence_calls`, keyed by run, stage and the call's hash, even one the
  Mac sent after the call timed out). A restart puts running runs back to waiting at boot. A run still running is never
  started twice. A failed roll is taken again 5 minutes later, then 10, 20, 40, then once an hour.
- An unusable answer (not JSON, cut off, or a provider error) is asked again twice, 5 and 15 seconds later. Each call
  keeps its tokens and the turns it read.
- A run writes no `owner_edits` and no `chapters` row. Grouping no longer takes AI splits from runs; an AI split already
  stored still cuts (`docs/voice/timeline.md`). Old "Split here?" suggestions are gone: the feed's `splitSuggestions` is empty.
- The feed's `runId` is the latest valid run of any version, which the phone sends back as `after`; its `title` and
  `tldr` come from the latest run of version 11 or before. The state `summarized` is set by any valid run, so a new
  conversation reads "summarized" with no title or TLDR: a wart until the phone drops its summary views.

**What every read shares.**

- Each turn's speaker goes to the model as a token (S1, S2…) with a legend: the owner, the owner's people by name,
  voices not identified yet. Old summaries wrote speakers as `{S2}`; the server renders that text when it is read with
  the one name every reader gives a speaker (`transcript.ts` `speakerNames`): a person's name, the owner's too, else
  "Speaker N", the conversation's voices without a person numbered in order of first appearance, exactly as the
  transcript and the feed's `speaker.displayName` call them (`speaker-tokens.ts`). Naming a voice later fixes every
  old summary with no new call; the feed sends the conversations that voice speaks in again, with their chapters.
- Renaming a person, correcting a speaker or answering "Who's this?" goes through the phone's outbox; the feed brings
  the result back, with changes made elsewhere (the owner's assistant).

### Silent push

When the worker completes a job, a summary run ends, transcription is switched back on, or the phone holds
audio it could send while the Pendant records (see Latency), the server sends the app a silent push
(`content-available`, priority 5, `"voice": "processing"`) to its alert push token. The app runs the driver at once,
in the foreground or woken in the background. iOS may hold or drop such pushes, and never delivers them after a
force-quit, so the next Bluetooth sync or launch catches up. Each push APNs answers is an `apns.sent` event (`apns.skipped` without a token, `apns.failed` with no answer), with its `ms`, the APNs `host` that answered and its `attempts` (absent through the relay); a card's names Life's `pushId`, so a card Life logged `requestForOwner.push_accepted` (with its card's `ref` and the voice server's `ms`) is traced to Apple's answer. The same token gets one
alert of the server's own, "Open Life" when the Pendant's audio has waited on the phone past the owner's delay (see
Latency), and the ones Life asks for. Every push is a `Push` (`@life/push-relay/push`): a kind, a level and opaque
ids, never words, a count or a badge; an alert's fixed words per kind live in `apps/push-relay/apns-request.ts`. An install holding
the app's own APNs key signs and sends an iPhone's pushes itself; any other sends them, and every install an Android
phone's, through Life's push relay (`life-push.fly.dev`, `apps/push-relay/relay.ts`), which holds that key and Google's. Without a push token yet, the push is recorded as an
`apns.skipped` event.

### Location

The phone records one fix every five minutes while the app runs and the Pendant isn't known to be paused, with its
own time and accuracy. Bluetooth keeps the app running in the background, so with Always access the fixes cover the
day. iOS visits come too: arrival and departure at places the owner stays, reported even while the app isn't running
(it relaunches the app). Every fix and visit goes to the server's location history once, at the end of each run; a
visit is sent again when its departure comes. A fix carries Apple's name for where it was taken (`placeName`), when the
phone has one. The server names a conversation's place from its most accurate named fix (`places.ts`); grouping reads the fixes for
travel; the history answers a reader's `GET /where` and `GET /visits`.

## A computer's calls

While the owner has Listens to calls on, Life sends the calls it hears on the computer as raw pages of a source
`computer:<uuid>`, codec `computer`: 20 ms Opus packets, 16 kHz mono, each after its 2-byte length, both sides of the
call in one track. They go through the next section's steps as a thin phone's do, except:

- **Placed by `startMs`.** Each page says when it plays; the server never reads a device's clock from it. A `computer`
  page without `startMs`, or under another kind of source, is refused (400).
- **Its own conversations.** A turn joins a conversation of the same computer only, never the Pendant's of the same
  minutes. Both raw recordings stay.
- **Each transcribes its own.** A computer's audio and a Pendant's never cover each other: the Pendant hears one side of
  the call, and the computer may miss his (a muted headset, another microphone). Life hides the words heard twice.
- **Quiet ranges are the source's own.** A range the phone or the Pendant opened cuts the Pendant's audio, never the call.

## Several Omis

An Android phone sends each Omi's pages as a source of its own, `android-omi-<its address>`. Several may record at once, so each
is heard whole, as a computer is (`isOwnRecorder`): none's audio covers another's, a turn joins a conversation of the same
Omi only, and the ids of two conversations that start on the same millisecond differ. An iPhone's pendants and what came
before Android's Omis had their own source share one timeline. Two Omis that hear the same words give them twice: nothing
hides that yet.

## Phones send pages, the server decides

A thin phone (first the Android app) labels nothing and renders nothing. It sends its raw pages, byte
for byte, as soon as they are durable (`raw_pages`, `pages.ts`; the contract is in `docs/voice/sync.md`), and the server
does what the iPhone does on the phone (the rules ported in `page-rules.ts`; all of it in `apps/voice-server/src/thin-phone/`), after every stored batch, every word from
the Mac and on the 5-minute tick, one bounded pass per source (`page-processing.ts`):

1. **Label** (`page-labels.ts`). The next 3000 pages in index order (about 5 minutes of Omi audio) are placed in time
   as the iPhone places Omi records (frames 20 ms apart from a run's first whole-second stamp, again where a stamp
   jumps), cut into pieces of whole pages of one span, 10 minutes at most, decoded and labeled by Silero, each second
   speech with 8 frames at 0.3. Decoding and Silero run in a Bun Worker (`vad-worker.ts`), one piece at a time, off
   the server's thread. A piece still growing when a batch ends stays open in the worker, its decoder and Silero's
   state kept, and goes on with the next batch, so labels never restart at a batch's edge (a restart labels it again
   from its first page). A piece is a `page_pieces` row: its pages, where it plays, its speech; its pages are then
   `labeled`. A missing page is waited for 2 minutes, then labeling goes on past it as a break; a page that comes after
   that (a late page) is labeled on its own, from its own stamps, leaving a piece still open as it is, and the cut
   goes back to it (`pages.late`). A worker that ends (a crash, an exit) settles every call waiting on it; a piece it
   held open is labeled again from its first page, whose pages were never marked labeled. Apple's
   sound classifier has no portable equivalent: speech is Silero's alone, and what is audible the energy
   detector's (each second's level).
   **A Limitless page** (`limitless-page.ts`) is read as Kit reads it: Opus from field 4, else 5, each packet at its own
   offset. It plays from the `startMs` the phone gave it, else from its own millisecond stamp. An encrypted page, one the
   Pendant marked unreadable, or one that doesn't parse is a known gap (`recordedGap`): its bytes stay stored, nothing
   of it is decoded or sent, and labeling goes on. Audio with no time at all (the Pendant's clock never set, no
   `startMs`) stays out of the timeline (`untimedPage`). A page with an
   impossible packet offset doesn't parse, and a time over a day past the server's clock is no time. Every page passed
   without its audio, of any codec, is in a `pages.skipped` event, with why. Its break is kept in memory until audio
   follows, over any number of uploads; after a restart those pages count as missing, never as quiet. A silence inside a page never splits its span, as it may on the iPhone: pieces are whole pages. The iPhone sends
   no raw pages, so nothing it sends comes this way.
2. **The server's VAD never hears a quiet range.** No packet one touches is
   decoded or given to Silero: it is silence there, never read. A range that comes later, over audio already
   labeled, withdraws the fragment as for the iPhone, and its audio is never decoded again: the cut reads the stored
   labels.
3. **Cut.** From the source's cursor (`sources.pages_cut_from`), the iPhone's uploader exactly: kept speech (1 s
   padding, gaps under 3 s kept, quiet ranges out) of pages no job or fragment holds, an hour of capture read at a
   time, ends where `SpeechFragment.next` ends it, at most 20 fragments a pass. Each goes in through `storeFragment`, as
   an upload would, so the cutter, the quiet ranges, `claim` and paid-once are the same. Its audio is the original
   Opus packets in Ogg, each stretch narrowed to whole packets, 0.4 s of silence between stretches. The cursor moves by
   compare-and-set: a fragment the cutter withdraws, or a late page, moves it back meanwhile, and those pages are cut
   again (without the range).
4. **Progress.** Heard-through is the labeled audio less 3 s (the record being written when the phone drained), or
   all of it and up to 5 minutes of silence after it (so the last conversation closes) once every page is labeled and nothing
   came for 10 minutes: whatever the source, for an Omi put away or a computer between calls sends nothing more. Audio that
   comes later still extends that conversation. Sent-through is where the first kept second
   not cut starts. The cutter closes blocks on them as on the iPhone's. `GET /sources/{id}/ingest` says where the labels
   reach (`labeledUntil`).

5. **Timeline.** Each labeled batch writes the source's timeline spans as the iPhone's `FactsBuilder` would
   (`docs/voice/timeline.md`, "Timeline facts"), and each pass regroups the source, so its speech becomes conversations
   and its transcripts land in them.

The parity case is `fixtures/pages` (made-up speech): Kit's `PageProcessingParityTests` writes what its own code makes
of it (labels, kept audio, fragments, timeline spans), and the server's tests match it.

**The iPhone's switch to pages** passes when, over one day of the owner's real capture sent both ways (the iPhone's
fragments as today, and the same pages sent raw to a second source), the server's fragments keep within 5% of the
iPhone's total kept seconds, and their transcripts within 5% of its words; and the iPhone sending pages costs no more
battery per hour (Settings' battery log) and no more than twice the bytes per hour uploaded. Then the iPhone stops
labeling and rendering, and Kit loses `Upload/SpeechFragment.swift`, the fragment half of `Upload/Uploader.swift`,
`AudioPipeline/SileroDetector.swift` and its model, `AudioPipeline/ActivityAnalysis.swift`,
`AudioPipeline/PreparedAudio.swift`, `SpeechPolicy` in `Timeline/Activity.swift` and the heard-through half of
`Upload/FactsBuilder.swift`; the server loses `PUT /sources/{id}/speech`. Playback files stay on the phone.

## Uploads and pairing

Uploads use an ordinary session, not a background one. A fragment is at most 90 s of speech (a few hundred KB), and
a lost upload is simply sent again with the same pages. The phone is paired with its server by a link,
`life://pair?url=…&token=…`, that the Camera opens in the app from a QR code (or pasted in Settings, under Server); the
app asks before it pairs, naming the server, and warns when it would replace another. The token lives in the Keychain (this device only), the server's URL in the app's defaults;
both are read on every request. There is no built-in server: a phone without a pairing is not paired. In debug
builds, launch with `VOICE_DEVICE_TOKEN` and `VOICE_SERVER_URL` in the environment to pair with that server.
The links an app must accept or refuse are `fixtures/wire/pairing-links.json`, which Kit's `PairingTests` read; the
Android app tests the same file.

Naming reads live conversations in indexed cursor batches; cross-conversation voice groups still keep all their evidence.
The cutter streams open fragments in capture order and carries the unfinished block across read batches.
