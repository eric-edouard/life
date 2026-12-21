# Sync between the phone, the server and the Mac

What each side owns, how it travels, and the wire formats that `openapi.json` doesn't cover.

The phone captures, places audio in capture time, labels speech and uploads; the server owns everything after. The
Swift client is `ServerClient`, in the Kit target `ServerAPI`, one file per server domain. `ContractTests` checks its
enums and paths against `openapi.json`, and `WireTests` reads the server's real answers in `fixtures/wire/`. A server
enum the app doesn't know decodes as `unknown` (`UnknownTolerant`).

## The driver

One run does all of it: Kit's `Driver.run`, whose steps `Driver.swift` lists: the outbox, the push token, derived audio
(and, once a day, old playback files evicted), one pull of the feed, the uploader (speech fragments, then timeline
facts with `sentThrough`) and the location history. The push token goes with the runs, never only at launch, until the
paired server has it, once more after each launch, and again on any background wake whenever `GET /changes` reports `pushTokenRegistered: false` (`PushToken`): iOS hands it over before pairing or offline, the
server drops a token APNs refuses, and a phone whose token the server lacks re-registers with APNs on its next sync instead of waiting for a relaunch. It never waits on the
feed: a failing pull would leave the owner's notifications on a stale token.
The feed goes before the uploader, so fragments leave out the newest quiet
ranges, and the cursor moves back for the fragments the server withdrew. `SyncStore` in the app only starts
it: after each Bluetooth sync that saved audio, on the server's silent push, on an edit, in a background task, when
the app comes forward, when the network returns and on the Shortcuts action "Sync Life" (`docs/voice/pendant.md`). One task
does it, one run at a time; a trigger during a run makes one more. In the background, a run that only new audio asked for starts at least 15 s after the previous run started
(to save CPU); the trigger is remembered, and any other one (push, edit, Shortcut, becoming active) runs at once. If iOS
suspends the app first, the request stays set and the next wake's trigger runs it. The raw backup is not in the run: one item can take
minutes, and during talk a run is asked for every 1.5 s, so after a run that reached the server, on Wi-Fi or power,
`SyncStore` starts a backup round in a second task beside it, one round at a time (with the backup last in the
run, feed pulls were a median 113 s apart in talk, 11.5 s without it). Each run logs `run.done` (its milliseconds and
the process's CPU milliseconds, each step's as wall/CPU) and each fragment `upload.sent` (pages, audio, milliseconds to render and send, and milliseconds since its
last kept second), read with `bun run events run` and `bun run events upload`; an uploader pass of 3 s or more also
logs `upload.pass`, each of its parts' milliseconds (scan, presses, speech, timeline). A "Hey Life" wake cancels a run
going on for over 3 s (`sync.preempted`) and starts a new one at once, and for 25 s the uploader sends fragments back
to back, without the background rest after each. With a simulated Pendant in the simulator the run
has no capture half: only the outbox and the feed go. In the foreground that same task then long-polls the feed
(`wait=25`), and a trigger cuts the poll short: nothing else pulls. Screens read again only when a run or a pull
changed something, or the outbox did. Offline, a run stops at its first request and the next one starts again from
the top; nothing is lost or sent twice.

## Who owns what

| Data                                                                                                                   | Owner                                                               | Copy on the other side                                           | How it travels                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pages, receipts, ACK, clock model, speech labels                                                                       | Phone                                                               | None                                                             | The iPhone never sends them; the server sees fragments and timeline facts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A thin phone's raw pages (the Android app)                                                                             | Phone until ACK; the server keeps its copy                          | Server `raw_pages`, audio store `pages/…`                        | `PUT /sources/{id}/pages/{firstPage}`, `GET /sources/{id}/ingest` (below). The server labels and cuts them (`docs/voice/processing.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Labels, timeline spans, heard-through and sent-through of a raw-page source                                            | Server                                                              | Server `page_pieces`, `timeline_spans`, `sources`                | Written only by the server's page processing; the timeline route ignores a page source's heard-through and sent-through                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Timeline facts, heard-through and sent-through                                                                         | Phone                                                               | Server `sources`, `timeline_spans`                               | `PUT /sources/{id}/timeline`; a span replaces the one with its first page; heard-through only moves forward; `sentThrough` is the phone's latest word, where its first kept second not sent starts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Speech fragments (speech-only Ogg Opus of whole pages)                                                                 | Server: the fragments, which pages it holds, and where blocks close | The phone keeps the raw packs and one cursor                     | `PUT /sources/{id}/speech/{firstPage}`, once per fragment; `GET /sources/{id}/blocks?from=<cursor>` the pages the server holds from that page on (jobs and open fragments), read when the cursor moves back; `sentThrough` on the timeline (`docs/voice/timeline.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Live button press triggers (Limitless short press)                                                                     | Server (`button_presses`)                                           | Phone `upload.sqlite` (`pending_presses`) until posted & covered | `POST /sources/{id}/presses` (idempotent by press id, device token); accelerates Mac proof (`proof.request`) and block cutting without waiting 30 s; delivered to Life on `GET /changes` (`presses`) once its covering job settles or coverage proves no speech                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Raw packs, `source.sqlite` snapshots                                                                                   | Phone                                                               | Server audio store `raw/…`, `jobs/…`                             | `PUT /backup/packs/{sourceId}/{name}` (64 MiB), `PUT /backup/source-db/{sourceId}` (128 MiB, streamed to disk); `GET /backup/{sourceId}` says what is held (`docs/voice/formats.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Conversations, their ranges and ids                                                                                    | Server (grouping)                                                   | Phone cache, read-only                                           | Feed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Words (turns in capture time)                                                                                          | Server (`turns`)                                                    | Not kept on the phone (the feed sends it)                        | Feed. A conversation's words are the turns starting in its range; each turn carries its `conversationId` (a regroup logs the turns whose conversation it changed) and `words`, each word's time and length in its text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Chapters, titles, summaries (runs of version 11 and before; none are made now)                                         | Server                                                              | Not kept on the phone (the feed sends it)                        | Feed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Speakers, people, voice profiles                                                                                       | Server                                                              | Not kept on the phone (the feed sends it)                        | Feed; answers through the outbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Voices to name                                                                                                         | Server                                                              | The last answer, in Caches (`naming-queue.json`)                 | `GET /naming-queue` returns all groups. Life can pass `jobs` (up to 128 comma-separated recording IDs) for just the complete groups containing those recordings, in queue order. Outside the feed; the one server answer kept outside the cache, shown at once and read again in the background. People and their aliases come in the feed; rename, aliases and merge go through the outbox. A clip is the job's stored audio (`GET /transcripts/{jobId}/audio`, from `audio.start` seconds, never past its stretch of kept speech) or, from before the audio store, the phone's recording, `at` to `until`; its timed `words` count from `at` in both, and its turn (`jobId`, `speakerLabel`, `turnIndex`, `personId`). `likely` is his people with a voice profile, the most like this voice first, for the phone to order its names by. `isLikely` says its sound alone names its `personId` (the nearest person, at `RECOGNITION.likelyThreshold` and `margin`): one signal, which Life weighs. "Several people" names each clip's turn in place (`PUT /transcripts/{jobId}/speakers/{label}` with `turnIndex`), then sends `several` (`people`, `unknown`), all through the outbox |
| What was heard last, and speech without words yet                                                                      | Server (`reads/latest-turns.ts`), worked out at each read           | None: memory while the Pendant's page is open                    | `GET /turns/latest` every 2 s while that page is on screen: whole passages of the last day, about 40 turns, hidden words left out. Guesses come from a worker's last answer, never stored. The feed stays the record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Owner edits: the phone's quiet ranges                                                                                  | Server, as intents                                                  | Phone outbox until accepted                                      | The outbox (`OwnerIntent`): `POST /quiet-ranges`. Shown at once as "waiting to sync" (`PendingEdits`); a refused one shows the server's message and the screen goes back to the feed's value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Location fixes and visits, with Apple's place names                                                                    | Phone                                                               | Server `location_history`                                        | `POST /location-history`, each sent once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A conversation's place                                                                                                 | Server (its most accurate named fix)                                | Phone cache                                                      | Feed (`place`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Quiet ranges from the Mac                                                                                              | Server (made from the events on the Mac's socket)                   | Phone cache, left out of fragments                               | Feed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Quiet ranges from playback                                                                                             | Phone                                                               | Server `quiet_ranges` (source `playback`)                        | Left out of fragments on the phone; a closed span goes through the outbox to `POST /quiet-ranges`, in pieces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Quiet ranges from dictation (#802)                                                                                     | Phone                                                               | Server `quiet_ranges` (source `dictation`, `PHONE_DICTATION`)    | Stored on the phone up to the 10-minute cap before the microphone opens, cut to what was recorded and queued for the server in one write (2 s pad on both edges, widened by the Pendant clock's error bound; after any phone dictation, including a restored one, unanchored Limitless speech stays out. Omi has no anchors and uses the placed time for both live and ring audio); left out of speech fragments, not of the raw backup. The server keeps it only for the feed, so a reinstalled phone gets it back; a restored phone sends no speech before one whole pull. A crash keeps the capped stretch, closed and queued at the next launch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Mac watermark, Mac LLM state, dictating                                                                                | Server, live                                                        | Phone cache (`feed_state`)                                       | Kept from the last page of a complete pull, with when it ended (`pulledAt`, the last sync the status shows)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Push token registration state (`pushTokenRegistered`)                                                                  | Server (`alert_push_token`)                                         | Phone cache (`feed_state`)                                       | Every feed page; false after APNs drops a dead token, prompting the phone to re-register and upload on the same background wake                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Transcription and AI switches, engine, transcriber, Hey Life on the phone (`heyLife`), where dictation is heard, minutes before the app asks to be opened | Server (`processing_switches`)                                      | Phone cache                                                      | Every feed page; Life sets them with `PUT /switches` (the phone writes them through Life's `change_setting`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| The owner's vocabulary                                                                                                 | Server (`vocabulary`)                                               | Phone cache (`feed_state`)                                       | Every feed page, as one value; Life sets the whole list with `PUT /vocabulary` (the phone through `change_setting`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Why a conversation waits                                                                                               | Server (`waiting_reason`)                                           | Phone cache                                                      | Feed (`waiting`); the server's page in Settings lists them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The phone keeps no mirror of server state beside the cache (and the two Caches files above). A conversation's state
is the feed's `state` (Uploaded, Transcribing, Transcribed, Summarized, Failed); the phone adds only Not uploaded
yet, while audio of it is still only on the phone (`Uploader.unsent`). The status every tab
shows comes from the network path, the uploader, the outbox and the pulls (`ConnectionSummary`; the pulls' part is `PullHealth`: a failure shows once it survives a re-check and goes only on a success): kept speech
past the uploader's cursor counts as Uploading, and the sheet shows why the last fragment failed.

## Raw pages from a thin phone

`PUT /sources/{sourceId}/pages/{firstPage}` takes up to 500 pages as one multipart upload: `pages`, the raw records
concatenated in index order, and `metadata`, a JSON `PageBatch` (`fixtures/wire/page-batch.json`): `codec`
(`limitless` or `omi`), the `sha256` of `pages`, and each page's `index`, `length` and, when the phone placed it,
`startMs`. An index is the phone's store index: the flash life times 2^40 plus the device's own (`FlashLife`).

- The pages must be contiguous from `firstPage`; a batch may start past what the server holds, where the device lost
  records.
- A page already stored with the same bytes is accepted and kept once, so a batch sent again, or one overlapping it,
  is safe. Any 200 means every page of the batch is with the server.
- A stored index sent with other bytes refuses the whole batch with 409 `page_conflict`, nothing kept, naming the
  first such index (`page`): a new flash life needs its own band of indices, from there on.
- A bad hash, lengths that don't add up or a gap inside the batch: 400. The audio store down: 503 with `Retry-After`.
- The bytes go to the audio store (`pages/<sourceId>/<firstPage>-<sha256>.bin`) before the one transaction that
  records the pages (`raw_pages`).

`GET /sources/{sourceId}/ingest` answers `IngestState` (`fixtures/wire/ingest-state.json`), as does every 200 above:
`highestPage`, the highest index stored, or null, and `labeledUntil`, the capture time the server's labels reach,
or null. `highestPage` is a hint, not a resume cursor: a ring overwrite or a 503 leaves holes below it, so the phone
resumes from its own 200 answers. Both routes take the device token only. The phone still ACKs only what it holds
durably (the iPhone's `ackableIndex`, Android's `DrainedRun.advanceTo`): the server's copy never frees the device.

## Edits and the outbox

The outbox holds each edit as the owner's intent (`OwnerIntent`, Codable), with a client uuid and when it was made,
in the order made; it becomes its request only when sent (`OwnerIntent.request`). A run replays them one by one. A
2xx takes an edit out. A 4xx other than 401, 403, 408 and 429 keeps it as refused, with the server's message, until
the owner reads it; the next edit goes on. Anything else (offline, a 5xx, the token refused, too many requests) stops
the replay there, so nothing overtakes an earlier edit. Every edit is idempotent by its content or by an id the phone
chose: a grouping edit's id is its uuid, and a speaker answer naming a new person carries that person's uuid, so a
replay names the same person.

## The feed (`GET /changes`)

`feed.ts`: `since=<seq>`, a decimal (`0`, or none, for everything). The phone keeps it in `library.sqlite`
(`LibraryCache.swift`), each row under its key, and drops what `removed` lists. Readers read it too, with the same seq.

Every writer of something the feed carries logs `(kind, ref)` in `change_log`, last in its own transaction
(`change-log.ts` `logChange`). Kinds: `conversation`, `turn` (`<jobId>:<turnIndex>`), `chapter`, `job`,
`person`, `assignment` (a job id), `quietRange`, `edit`, `mac`, `switches` and `press`. A lock held to commit makes `seq` commit order, so a reader never passes a change it hasn't seen.

- A page is up to 500 log rows after the cursor, each `(kind, ref)` once, loaded as it is now. A row changed again
  comes again under the same key, with a newer `seq`. `more`: ask again at once.
- `wait=<0..60>` holds the request while nothing is newer (the server reads the newest `seq` each second and holds no
  connection), then answers an empty page with the same cursor.
- Turns carry the live conversation they fall in (`conversationId`): the server's placement is the one rule, the
  phone places nothing by time. A regroup re-sends only the turns whose conversation changed.
- Turns carry their speaker with `displayName`, the one name every reader gives it (`transcript.ts` `speakerNames`):
  the person's name, else "Speaker N" in its conversation, as the summaries render it, and `basis` (`owner`,
  `recognized` or `null`, from the turn's effective `speaker_assignments.source`). Text is already without
  dictation and media (`keptWords`, the one hiding rule); empty when all is hidden. A speaker change re-sends the
  conversations it speaks in, with their chapters and turns; audio landing before words already there (late, or sent
  newest first) re-sends its conversation's turns, whose numbers may move.
- Conversations carry `kind`, `state` (`uploaded`, `transcribing`, `transcribed`, `summarized` or `failed`:
  `conversation-state.ts`, the one rule), `runId` (the latest valid run, any version), `place`, `waiting`, `splitSuggestions`, `startEdit` and
  `endEdit` (the live split each edge comes from, or for `startEdit` else the merge that joined it: what Undo undoes)
  and, once merged away, `retired`; `closed` once grouping is done with it (`packages/voice-db/src/schema` `isSettled`). A dismissed
  suggestion re-sends its conversation.
- Jobs carry their state, pages, `durationSeconds` (seconds of speech audio) and `endedOnSilence` (true: the cutter
  closed the block on 30 s with nothing kept, `cutter.ts` rule 3; false: the cap or a pause closed it, whatever
  followed; null on jobs older than the field); the phone keeps no job rows. Each
  page also carries the owner's `vocabulary`, `mac.dictatingSince` (null once the dictation rules let a flag go,
  at 10 minutes), whole.
- `removed` lists rows that are gone: a turn a new map moved off, a person merged away, a chapter a new run dropped,
  a job withdrawn unsent because a quiet range touches it. A withdrawn speech fragment is listed the same way, kind
  `job` with the fragment's id, as is each fragment of a withdrawn job, with `firstPage` and `sourceId`: the phone
  moves its cursor back there before it saves the page (`Driver.pull`), so a kill in between loses nothing.
  Who spoke travels on each turn (`speaker`); naming a voice sends its turns and conversations again.
- Chapters are rows (`chapters`), written only by runs of version 11 and before, and kept; an id is stable per conversation and start.
- `mac`, `pushTokenRegistered` and `switches` come whole on every page; `mac` and `switches` log rows wake long polls. Background `voice.ready` nudges coalesce bursts to at most one per minute (`READY_COALESCE_MS`) so busy hours stay below the relay's 300/hour limit.

## Readers

A reader (a program following the owner's speech, never the phone) uses the routes in `docs/voice/voice-source.md`, with
its own `read` or `corrections` token. The voice server never calls it.

`GET /status` is for the owner's own sessions: the archive's invariants, the Pendant, the phone, the Mac, summaries
waiting, the backup and the last day's problems. Spending stays out of chats.

## The archive's invariants

`archive-health.ts` counts five things that must be 0: turns in no live conversation, live conversations that
overlap, search passages of a conversation that isn't live, the owner's speaker names on a job no live
conversation holds, and pages held twice (by two jobs that aren't failed, or two fragments). It runs every hour, emails the owner when a count rises (at most once per 12 hours) and is read
by `GET /status` and `bun run --cwd apps/voice-server check:archive`.

## After the cutover

The phone handed over once (`POST /handover`, now gone): the server's conversations became the phone's live set, old
parts' pages went on their jobs, and each source got `handed_over_at`. A reinstalled, restored or new phone's
uploader starts its cursor and its timeline at the page holding the source's `sentThrough` (`GET /sources/{id}/blocks`,
regardless of the historical `handedOver` flag), the last install's word: everything before it was sent or decided. So it never reads
derived files from before it, which backups leave out and a new phone doesn't have. It sends around the server's
pages; without a `sentThrough` it starts at the first page. Speech from before the cutover that no old part holds
goes up like any other (`docs/voice/processing.md`), except audio from before the Mac's first quiet range, which the server
covers. How ids are made and how a block maps back to capture time: `docs/voice/formats.md`.

## The Mac helper's socket

The Mac helper (`apps/voice-quiet`) opens one WebSocket at `GET /quiet-ranges/socket?protocol=3` with the Mac's token
as a bearer (`MAC_TOKEN_HASH`). Its hello and an ordered heartbeat every 10 s carry its time (`at`) and the last event it sent (`lastSeq`); a ping
every 30 s is liveness only and never moves the watermark. The server's side is `mac-socket.ts`. Another protocol (a
helper older or newer than the server; no `protocol` is 1) gets `426` with what to install, and `mac.refused`.

The helper is a sensor and a runner: it reports raw facts and runs what it is told; every rule is the server's.

The server speaks first, on every new socket, with the last seq it applied (`mac_watch.last_seq`):

```json
{ "type": "welcome", "lastSeq": 1792670000119 }
```

The helper sends nothing before it. If no welcome has numbered its outbox file yet (a new file, or the old one lost),
nothing in it was sent: it numbers every queued event above `lastSeq`, in order, and every later one too, so a lost
file with a clock behind the server's count is never taken for a resend. Once numbered, its count stays above the
server's, so it keeps every seq: an event at or below `lastSeq` is one the server applied whose ack was lost, acked
again and never applied again (out of order, an old mic-off could close a later dictation).

From the Mac, events, each with its seq:

```json
{ "type": "mic", "seq": 1792670000120, "at": "2026-10-11T08:00:00.120Z", "capturing": ["com.FluidApp.app", "com.apple.FaceTime"] }
{ "type": "sleep", "seq": 1792673600000, "at": "2026-10-11T09:00:00.000Z" }
```

`mic` comes whenever the set of processes with the microphone on changes, and once when the helper starts; `sleep`
before the Mac sleeps. `seq` grows with each event: one more than the last, or the time in ms if that is greater, and
always above the welcome's. The server caps each `at` at its own now (a Mac clock running ahead puts no hold or range
in the future), applies an event only when its seq is greater than the last it applied, runs it through the
dictation rules and answers `{ "type": "ack", "seq": 1792670000120 }`, which also covers every event before it. A seq
no greater than the last applied is a resend, acked and not applied, unless its time as the Mac sent it (`at`, before the cap) is later
than the last applied event's (`mac_watch.last_at`): then the helper's count went back, and the event is refused (`mac.seq_behind`, close
code 4409) and blocks, never dropped. The helper keeps an event in its outbox file until the ack and sends the whole
outbox again, in order, on every new socket and every 10 s heartbeat. After its outbox, each socket's first word is

```json
{ "type": "hello", "engines": ["claude", "codex"], "running": ["…"] }
```

A hello means the Mac is awake. `running` lists the model calls the Mac still runs from before this socket; after a
server restart they hold their slots until they answer.

The dictation rules (`apps/voice-server/src/mac/quiet-dictation.ts`): only the dictation apps listed there count (Mac
bundle ids and their helper processes; Windows images, `*.exe` in any case, from their own table; calls are
conversations, so FaceTime and browsers don't); each dictation becomes a quiet range as soon as its microphone flag
turns off, padded 1 s before and 0.5 s after (back-to-back dictations within 1.5 s overlap naturally, while longer
pauses stay open for non-dictation speech); one over 10 minutes, or cut by sleep, is dropped; a flag on past 10
minutes stops holding the watermark at once and counts again only once off. The state (a dictation open, a block, and
whether the Mac sleeps) is in `mac_watch`, so a restart loses nothing. Only
dictation apps are named on the server: `mac.event` counts the other processes capturing (`others`), and the helper's
own log names them, to find a missing dictation app.

The watermark: once the socket said hello, the Mac vouches that every dictation before its last ordered proof is among the quiet ranges,
except from the padded start of a dictation not yet a range. It moves only on ordered proof: an event applied, or a hello or heartbeat whose `lastSeq` is applied, at its `at`;
never on a ping, a pong or a model answer. When the socket closes, it stops at the last of these, in server time; held back the same way. A
Mac asleep, or silent for 2 hours (off, or the helper gone), vouches through now, except while something is held when
it went: then the watermark stays there. Events apply only in the order sent: one the server can't apply closes the
socket unacked and blocks the watermark from 1 s before the Mac was last heard, whatever the silence, until the
helper's next event applies. The close says why: `invalid event` (code 4400, `mac.event_invalid`: the helper logs the
event, drops it and queues a fresh `mic` with what captures now, so the next one applies at the reconnect; when one
does, the span from the block to it becomes a quiet range of
source `unknown`, since the dropped event may have started a dictation; the helper trims names and lists to 200 and
sends only valid times, so only a bug makes one), `seq behind` (4409: the helper marks its file not numbered, so its next welcome
renumbers what remains), or 1011
(`mac.event_failed`, the database: it sends the event again). A block records `mac.stuck`, and every recent
conversation that ends after it waits with reason `macAway`. If one ever stays (a helper that keeps sending an event
the server refuses), the helper's log says which; delete that event from
`~/Library/Application Support/Life/voice-quiet/outbox.json` while the helper is stopped, and the block clears once the
next good event applies. `POST /quiet-ranges` is for the phone's playback ranges (`source: "playback"`, the owner's
token); the Mac's token opens the socket only.

The cutover from protocol 1 (ranges sent by the helper) keeps its hold: the migration turns a watermark held behind
the last time the Mac was heard into a block, which the new helper's first event clears, and the new helper sends an
old `outbox.json` of ranges as the events that make the same ranges. In order: let a dictation finish and the old
helper's outbox drain (its log says it was acked), stop the old helper, deploy the server, then install the new
helper. Life.app ships both in one build, so a Life update does all of it.

The same socket carries model calls the other way. The server sends:

```json
{
  "type": "llm",
  "id": "…",
  "engine": "codex",
  "model": "gpt-6.1-sol",
  "effort": "medium",
  "system": "…",
  "prompt": "…",
  "schema": {},
  "maxTokens": 16000,
  "timeoutMs": 170000
}
```

The Mac runs Codex or Claude Code on the selected subscription, in an empty folder with no tools (that stays the
helper's, so the server can't run tools on the Mac), kills it at `timeoutMs`, and reports what happened, raw:

```json
{ "type": "llm.output", "id": "…", "stdout": "…", "stderr": "…", "final": "…", "status": 0, "timedOut": false }
{ "type": "llm.unrun", "id": "…", "signedOut": true, "unrun": "no claudeToken in secrets.json" }
```

`final` is Codex's answer file. The server reads it (`mac-llm.ts`): Claude's structured output, else its result;
Codex's final answer once a turn completed; else a failure, `auth` (the CLI is signed out), `limit` (the plan's
limit), `timeout`, or `failed`, with one line of detail and anything shaped like a key removed. The hello must list
`engines`; the Mac runs only the engines it lists. A new run freezes its engine; each completed call stores the
actual provider, model and reasoning effort. `auth` and `limit` fail that engine's calls and keep them off the Mac
for 10 minutes.

The server sends at most 4 calls at once (`MAC_SLOTS`), counting those the hello says still run; the rest wait on
the server. A call's 3 minutes start when it is sent, and a call unanswered by then fails alone. A closed socket
fails the calls not sent yet. The calls sent stay: the Mac keeps running them and answers on whichever socket is
open when they finish. An answer that comes after its
call failed (for up to 30 minutes) is still kept for its run when usable. A failed call's run waits for the Mac and
later resumes from its kept answers (`docs/voice/processing.md`). Model calls never go to a paid API.
