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
5. **Uploads** (`Uploader`). Speech fragments first: the kept speech of whole pages from the cursor on, rendered to
   Ogg Opus 16 kHz and put once (`PUT /sources/{id}/speech/{firstPage}`). The server joins them into blocks and
   decides when a block closes (`cutter.ts`). Where a fragment ends (`SpeechFragment.next`), within 90 s of speech:
   at the last pause, a page's end outside kept audio with speech after it or heard-through past it, so speech still
   going on waits and seams fall in silence; with no pause and a minute waiting, inside the latest second the
   analyzers call non-speech; with neither, at 90 s. Then timeline facts (`FactsBuilder`,
   [`docs/voice/timeline.md`](timeline.md)), with `heardThrough` and `sentThrough`: where the first kept second not sent
   starts, or heard-through when none waits. The server closes blocks on it.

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
   or that can't be rendered, is skipped after three tries (`upload.skipped`, its pages), so the speech after it goes;
   a 5xx never is. Offline stops the run. No render starts after a minute in a run, so the edits and the feed never
   wait long behind a backlog; in the background each render is followed by a rest as long as it took, about half a
   core. `upload.sqlite` stays out of iCloud backups: after a restore or on a new phone, as after a reinstall, the cursor
   starts at the page holding the source's `sentThrough`, around the server's pages. Speech from before the cutover that no old part holds goes up this way; the
   server covers audio bought already or from before the Mac's first quiet range (`QUIET_RANGES_FROM`).

   `heardThrough` is the capture time up to which every page is on the phone: stored, a recorded gap, or held (an
   undecodable page kept for the owner), so a held page never stops uploads (`PageSink.savedIndex`; ACK still stops
   there). It comes from the Pendant's last status that had nothing more to send, less 3 s
   (`FactsBuilder.savedThrough`); while a backlog is still on the Pendant, from the start of the last page of the
   unbroken run the phone saved, less 3 s (`Backlog.savedPage`), since the Pendant sends oldest first. The page being written holds 1.5 s of audio (1.64 s at the 99th percentile), and a
   sealed page reaches the phone 77 ms to 0.5 s after the next one opens, never before (measured over 44k pages), so the
   Pendant's clock is within a fraction of a second of the phone's. Speech still going on always reaches
   heard-through, so it never ends a fragment. It runs at most 10 minutes past the newest stored audio (`FactsBuilder.quietAllowanceMillis`): the Pendant stores
   nothing in silence, so a quiet stretch still counts as heard, but a phone clock that jumps forward can't carry
   heard-through, which never moves back, far ahead.
6. **The location history**, in batches of 500.
7. **The raw backup** (`Uploader.backUp`), on Wi-Fi or power: the day's `source.sqlite` snapshot, sealed packs, and
   the audio of old jobs. It is not a step of the run: it goes in its own lane beside the runs, so new speech never
   waits behind an item (`docs/voice/sync.md`, `docs/voice/formats.md`).

What never reaches ElevenLabs:

- **Dictation to the Mac.** The Mac's quiet ranges, read from the feed's rows in the cache, are cut out of fragments.
  Which apps count is the server's list (`apps/voice-server/src/mac/quiet-dictation.ts`): Mac bundle ids, with their helper processes, and Windows
  images (`*.exe`, any case) from their own table. When unsure whether an app is voice input, it is on the list:
  matching too much only holds audio back, matching too little sends dictation to be processed.
  The phone doesn't wait for the Mac, so a dictation it hasn't reported yet can be in a fragment. The server joins no
  fragment until the Mac vouches for its block's end (its watermark, `docs/voice/sync.md`), and its job worker is still the
  gate to ElevenLabs (`jobs.ts` `claim`). A fragment a range touches is withdrawn unread, its audio leaves the audio store,
  and the feed says it went (`removed`, kind `job`, the fragment's id); the phone moves its cursor back and sends those
  pages again with the range cut out. Every word from the Mac (and every range its events close) starts the worker, so a
  block held for the Mac goes as soon as it vouches. It shows `macAway` while a refused event blocks it. The raw packs and the fragments waiting for
  their block do hold the dictation: they are stored, never processed.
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
   (`sentThrough`) once it holds a minute, or 30 s after its last speech with nothing kept since, by its own clock. A
   closed block waits for the Mac's word; a fragment bought already is covered (its audio leaves, its pages stay
   held) and one a quiet range touches withdrawn (its audio leaves, the phone sends its pages again); the other
   fragments are joined into one job, `queued`. A block that fails three times (`block.failed`) is withdrawn too. The
   worker's `claim` checks the Mac and the quiet ranges again before it sends: a range that came after the block
   closed withdraws the whole job.
2. **The worker sends it** to ElevenLabs from the audio store, with retries, and stores the transcript when the send's answer,
   the webhook or the 5-minute tick brings it.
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
sentence. While a job over it isn't completed, the reason is `transcriptionOff` or `creditsOut`. Otherwise, `macAway` while a refused event blocks the Mac's
watermark (`docs/voice/sync.md`), `phoneQuiet`
when heard-through is more than 10 minutes behind and before the conversation's end while the Pendant records (audio of
it the phone hasn't sent), and, with AI on, for a conversation with words that is still open or due (The voices read,
below), `macAway` (its summary waits for the Mac).

### Pausing transcription and AI

Two switches, Life's settings `transcription` and `voice.ai`, changed only through Life's settings gate (his
Settings screen, Ask Life, or `bun life settings set transcription false --said "<his words>"` on the Mac):

- **Transcription** covers audio to ElevenLabs and voices to `apps/voice-identity`. Off, blocks still go up and wait on the
  server (`waiting.reason` `transcriptionOff`). Jobs already with ElevenLabs still finish and come back.
- **AI** covers the voices read on the Mac (`pipeline.ai`, the switch's name `ai`), and is off by default. Off, no read is
  made or waited for: nothing is due, and turned back on, the next drain looks at every conversation once. Search's embeddings run on the Mac's embedder, under neither switch.

The server keeps both in one row (`processing_switches`) and checks them before every call. The phone reads them in
the feed; Life's gate sets them (`PUT /switches`). Turned back on, what waited goes on by
itself. The Pendant sheet shows no card for it (Settings does), and no screen offers a summary while AI is.

The same row holds `openAppAfterMinutes`, the delay of the "Open Life" alert (Settings, Alerts; 0 is off). It is not
a switch, but it is set the same way.

### Who transcribes

The same row holds `transcriber`, who transcribes the next blocks (`PUT /switches {"transcriber": …}`; the status
and the feed show it with the switches):

- `scribe` (the default): each block goes to ElevenLabs Scribe whole, as above.
- `speech`: each block goes to the speech service (`apps/voice-identity`, `POST /transcribe`), which answers Nemotron 3's
  speaker turns, VoxLingua107's scores per turn and Parakeet Ultra's words (`route-turns.ts`). Only Thai goes to
  Scribe (the owner's rule, 24 Oct 2026). Turns never overlap: whoever is speaking keeps the
  floor, and someone who starts meanwhile gets the words only once the first stops. Each turn of a second or more gets a chance of being Thai, from VoxLingua's
  scores, whether Parakeet wrote anything in it, its length and how Thai the rest of the block sounds. It is routed
  when that chance clears the bar of the zone the owner was in when the block was recorded (`ownerZoneAt`): lower
  where Thai is spoken. A block mostly routed goes to Scribe whole, as a `scribe` job (why: `docs/voice/decisions.md`).
  The routed turns are cut from the block's own Ogg Opus (packets moved, a
  quarter second around each) and sent to Scribe once, without a webhook; their words come back into the turns'
  seconds with the service's speakers. The transcript has Scribe's shape, so turns, conversations, speakers, the
  feed and Life read it the same. Why these models: `docs/voice/research/transcription-bench.md`. The historical bench records the router's numbers.
- `local`: each block goes to the speech service too, and nothing is routed to Scribe: every language it hears is within
  the service's set. Its jobs are `speech` jobs; repeated failures or unreadable audio fail locally and never fall back
  to Scribe.

A job keeps the transcriber it was sent with (`transcription_jobs.transcriber`). The service busy, the block is
queued again (not an attempt); down, failing or past its 120 s wait (504), it is an attempt, and in `speech` mode the third goes to Scribe whole, its attempts going on (three sends in all), so nothing
loops. Its routed turns, or the whole block, wait for a Scribe slot (`scribe-slots.ts`) for what is left of its 10 minutes since its
claim, its audio's read included, less a minute, so reconcile never takes a live wait for a restart; no slot in time, the block is
queued again, not an attempt. At the slot the switch, the credits and the quiet ranges are checked again, and the POST
restarts the block's clock (`request_sent_at`). One cut off by a restart goes again after 10 minutes, unless its routed turns had left for Scribe: those may
be billed, so it fails, holding its slot until then. Its `billableSeconds` are Scribe's price of the seconds it heard. Without `IDENTITY_URL` set,
`speech` still sends to Scribe, and so does Life's `voice.speakers` setting off, which leaves it unset. ElevenLabs credits used up, Scribe's jobs wait queued, but the speech service
still hears every block: one with only English and French completes; one that needs Scribe waits for the credits,
queued and never due, until a read of them finds them back, and is then heard again (on the Mac, free) before its
Thai turns go. The blocks waiting when the rule became Thai only were made due once by a migration (24 Oct 2026), so they
were heard again under it. The waiting reason `creditsOut` follows: every busy conversation while Scribe transcribes; with the speech
service, a conversation with a block waiting for credits (`waitsForCredits`). The status counts them
(`waiting.forCredits`) and Life's menu shows them. Dictation never reaches either: the worker's gate runs first.

### Chat voice notes

Life sends a chat voice note's audio (Ogg Opus, at most 10 minutes and 16 MB) to `POST /voice-notes/transcript`, with
the instant it was sent and its original file's sha256. It is heard like a block, by the same steps: the speech
service, then `routeTurns` by the zone the owner was in at that instant, and Scribe for the routed turns
(`hearFirst` and `hearRouted`, `hear-routed.ts`, which the worker's blocks use too); a note mostly Thai is cut whole into
one excerpt rather than sent as a job. With no speech service set (Windows; a Mac with speaker recognition off) there is
nothing to route: `hearFirst` makes the whole note one turn, route `scribe`, and Scribe hears all of it. The answer is
its words, nothing is stored of the audio, and no job, conversation or
turn comes of it. Before the Scribe send the note's key is claimed in `voice_note_hearings` with the speech service's
words (`localText`; empty with no speech service): done,
it answers its words again; a send under way (5 minutes) answers 503; a claim older than that (a lost answer, a
restart) answers those words and is never sent again; Scribe taking nothing now (`later`) drops the claim. The
switch off, the speech service busy or down, the credits used up for a note that needs Scribe, or no Scribe slot free
at once (Life waits 180 s, mostly for the speech service): 503, nothing claimed, and Life asks again later. A note whose
Scribe send failed otherwise keeps the speech service's words (none with no speech service), never sent again. The note keeps
its slot until its words are stored or its claim dropped; Life hanging up stops it at the speech service and before Scribe. Its token is Life's corrections token.

### Instant dictation

While his `dictationHeard` switch is `instant` (`PUT /switches`, the app's Settings, Dictation; `mac` by default), the
phone streams a field's dictation straight to ElevenLabs Scribe (realtime) and shows the words as they come; at the
pause the committed words land, and a stream that failed is heard on the Mac instead (below). To avoid a cold-start
delay on press, the phone keeps one pre-minted single-use token in memory (10-minute TTL, never written to disk) while
active with `dictationHeard` on `instant` and `transcription` on, drops it when either turns off or on re-pairing,
opens the socket in parallel with microphone setup, and replenishes it after a successful run. `POST /live-words/token`
(device token only) mints ElevenLabs' single-use token for that socket (15 minutes, spent on connect) with the key that
stays on the Mac, and answers 503 `transcription_off` while `dictationHeard` is `mac`, `transcription` is off, or
`transcriber` is `local` with a speech service set; nothing is kept or logged
(`live_words.token_failed` when ElevenLabs refuses: 502). The phone's
socket sits outside `scribe-slots.ts`'s count and `GET /spending`.

### A field's dictation

The phone sends what the owner dictated into a field (Ogg Opus, at most 10 minutes and 16 MB) to
`POST /dictation/transcript`, device token only. It is heard like a voice note (`hearFirst`, then `hearRouted`),
routed by where the owner is now, and ahead of everything else: the speech service's interactive place
(`X-Priority: interactive`) and Scribe's (`interactive`, waiting up to 60 s for a slot). With no speech service set
(Windows; a Mac with speaker recognition off) there is nothing to route: `hearFirst` makes the whole dictation one
turn, route `scribe`, and Scribe hears all of it. the voice server keeps no audio and no
words, only operational events (`dictation.heard`: its length, route, billable seconds, turns left unheard and, when heard on the Mac alone, `speechMs` and `totalMs`, where its wait went;
`elevenlabs.done` or `.failed`); the answer is `no-store`. Words come back only whole:
any routed turn Scribe had to hear (one the router judged, or one whose speech-service words the merge drops) left
without Scribe's words (Scribe failed, answered nothing for it, or its audio could not be cut), or any failed Scribe
send, answers 502, and the owner says it again; busy, off or out of credits answers 503 with nothing billed. A lost answer is
never asked of Scribe again: the phone shows "Not written. Please say it again." An answer lost on the way (the phone
stopped waiting, `Dictation.answerWithin`, or the connection dropped: a stalled Mac) keeps its recording: "Your Mac did
not answer." with Try again, and the route answers the same bytes from its first hearing for ten minutes (in memory,
by their hash), so nothing is heard or billed twice. ElevenLabs keeps what Scribe is sent
(the Thai turns, or all of it when mostly Thai, with vocabulary hints that can name people) under its policy (zero
retention, `enable_logging=false`, is for enterprise accounts only, so it is not asked).

### No limits

Nothing holds or caps transcription: every admitted job goes. Spending counts every job.

### Speakers

When a block's job completes, the server cuts its clean turns itself (`excerpts.ts`). A clean turn has a
speaker, at least 1.5 s, no overlap with another speaker and no word stretched over 3 s (the provider sometimes
stretches a word over speech it didn't transcribe): `uncleanTurn` in `apps/voice-server/src/speakers/sample-quality.ts` is the one rule. Clean turns are cut
from the job's own Ogg Opus, longest first up to 200 per job, each to its first 30 s. The audio and the turns' ranges
go to `apps/voice-identity` once (`POST /embed-ranges`), which returns one embedding per range; they are stored as voice
samples of source `server`, and the server recognizes. Identity gets the whole Ogg, so a block whose map touches a
quiet range (dictation, playback) is never cut, nor is an old job's audio the phone sent again (`PUT /jobs/{id}/audio`):
it may hold dictation from before the Mac kept quiet ranges. A turn the phone sampled before the rebuild keeps that
sample. The 5-minute tick retries unfinished jobs held by a live conversation, with no age limit. Each job keeps its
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
  this margin. Owner turns at 0.6 still match without a margin; weaker short turns need the same 0.1 lead.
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
  `assign_speaker` tools and "Who's this?" find people by them, so a nickname never creates a duplicate. Only the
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
waiting, not failed, when the Mac is away. Owner titles are never replaced.

**One rule, one kind of run** (`rolling.ts`, `intelligence.ts`, `voices-call.ts`). Every read is a roll. A live
conversation grouped on the server, of talk, is **due** when its words differ from what its last finished roll read
(`conversations.turns_fp`: its turn keys, and whether it was open), or when its latest run waits. However late its words
came (held audio, credits out, the phone offline), it is read once they are there, and it shows `macAway` while the Mac is
gone. With AI on, due conversations roll after each grouping, when the Mac wakes, and every 5 minutes while it is there,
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

When ElevenLabs' webhook completes a job, a summary run ends, transcription is switched back on, or the phone holds
audio it could send while the Pendant records (see Latency), the server sends the app a silent push
(`content-available`, priority 5, `"voice": "processing"`) to its alert push token. The app runs the driver at once,
in the foreground or woken in the background. iOS may hold or drop such pushes, and never delivers them after a
force-quit, so the next Bluetooth sync or launch catches up. Each push APNs answers is an `apns.sent` event (`apns.skipped` without a token, `apns.failed` with no answer); a card's names Life's `pushId`, so a card Life logged `card.push_accepted` is traced to Apple's answer. The same token gets one
alert of the server's own, "Open Life" when the Pendant's audio has waited on the phone past the owner's delay (see
Latency), and the ones Life asks for. Every push is a `Push` (`@life/push-relay/push`): a kind, a level and opaque
ids, never words, a count or a badge; an alert's fixed words per kind live in `apps/push-relay/apns-request.ts`. An install holding
the app's own APNs key signs and sends its pushes itself; any other sends them through Life's push relay
(`life-push.fly.dev`, `apps/push-relay/relay.ts`), which holds that key. Without a push token yet, the push is recorded as an
`apns.skipped` event.

### Location

The phone records one fix every five minutes while the app runs and the Pendant isn't known to be paused, with its
own time and accuracy. Bluetooth keeps the app running in the background, so with Always access the fixes cover the
day. iOS visits come too: arrival and departure at places the owner stays, reported even while the app isn't running
(it relaunches the app). Every fix and visit goes to the server's location history once, at the end of each run; a
visit is sent again when its departure comes. A fix carries Apple's name for where it was taken (`placeName`), when the
phone has one. The server names a conversation's place from its most accurate named fix (`places.ts`); grouping reads the fixes for
travel; the history answers a reader's `GET /where` and `GET /visits`.

## Phones send pages, the server decides

A thin phone (first the Android app, draining an Omi) labels nothing and renders nothing. It sends its raw pages, byte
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
   detector's (each second's level). Limitless pages wait for their decoder.
2. **The server's VAD never hears dictation.** Only audio before the Mac's watermark (`vouchedThrough`, the one the
   cutter uses) is labeled, so every dictation in it is already a quiet range, and no packet a quiet range touches is
   decoded or given to Silero: it is silence there, never read. A range the Mac reports later, over audio already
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
   all of it once every page is labeled and nothing came for 10 minutes; sent-through is where the first kept second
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
