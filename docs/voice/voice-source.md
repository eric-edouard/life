# The voice-source contract

What a reader of voice can rely on: a program that follows the owner's recorded speech, never writes in the
background, and knows nothing of the phone. The voice server never calls a reader and does not know which one reads it. Any other
voice recorder can offer the same routes and be read the same way. `openapi.json` has every shape; this page says what
the shapes mean.

## Auth

Every route takes `Authorization: Bearer <token>`. A reader gets its own token, never the phone's:

- `bun run --cwd apps/voice-server mint-token read` prints a token and `READ_TOKEN_HASH`. It opens the reads below.
- `bun run --cwd apps/voice-server mint-token corrections` prints a token and `CORRECTIONS_TOKEN_HASH`. It opens the reads and
  the corrections.
- `bun run --cwd apps/voice-server mint-token life` prints a token and `LIFE_TOKEN_HASH`. It opens only the reads and explicit writes Life calls (`LIFE` in `app.ts`), never phone uploads, heartbeats, dictation or backups.

Only the hash goes in the server's environment. Mint again to rotate. A token on a route it doesn't open gets 403; an
unknown token 401. The phone's device token is for the iPhone app alone and opens everything, the reads included.

## The feed: `GET /changes?since=&wait=`

- `since` is the cursor, a decimal seq. Start with `0` (or none) for everything. Keep the `cursor` of each answer and
  pass it next time.
- The cursor has no gaps: seq order is commit order, so a reader never passes a change it hasn't seen.
- A page holds up to 500 changes. Each row comes as it is now; a row changed again comes again with a newer seq. Keep
  rows by key and replace them. `more: true` means ask again at once.
- `wait=<0..60>` holds the request while nothing is newer, then answers an empty page with the same cursor.
- `removed` lists rows that are gone, `{ kind, ref }`: a turn moved off, a person merged away, a chapter an old run's rows had,
  dropped, a job withdrawn. Drop them.

What a reader needs from a page:

- **Conversations**: `id`, `startAt`, `endAt`, `kind` (`conversation`, `silent`, `dictation`, `imported`), `state`
  (`uploaded`, `transcribing`, `transcribed`, `summarized`, `failed`), `title`, `tldr`, `ownerTitle`, `place`.
  - `closed`: settled. The source heard on for 5 minutes past its end, so grouping adds nothing more to it. Late audio
    or an owner's edit can still reopen it, and the row comes again.
  - `retired: { successorId }`: merged or undone away. Drop what was built from it; the successor holds its words.
- **Turns**: keyed by `jobId` and `turnIndex`, with `conversationId` (the live conversation it falls in), `startAt`,
  `endAt`, `text`, timed `words` and `speaker`: `{ personId, personName, isOwner, isNoOne, basis, displayName, label }`. `isNoOne`: the
  owner's answer names no one, or the voice sounds like one called a stranger. Text never
  holds dictation or media. A renamed voice sends its turns again.
- **Chapters**: `id` (stable per conversation and start), `conversationId`, `startAt`, `endAt`, `title`, `summary`.
- **Jobs**: one recording each, `id`, `durationSeconds` (seconds of speech), `state`, and `endedOnSilence`: true when
  nobody spoke for at least 30 s after it, so no turn follows it closely. False says nothing either way: a long
  recording is cut at 2 minutes or at a 5 s pause, before anyone knows what follows. Null on older jobs. A reader
  waiting for the end of what someone said uses this, then `closed`, rather than any timing rule of its own.
- **People**: the owner's people, with their aliases.

The page carries more for the phone (`edits`, `quietRanges`, `mac`, `switches`, `vocabulary`). A reader may ignore it.

## Words on demand

- `GET /transcription-jobs/{id}/transcript`: a job's turns; a turn's index in `turns` is its `turnIndex`.
  `captureTiming=true` adds each turn's full visible word timings in capture time, with `at` as their origin.
  `null` means the turn has no capture placement. Empty text with no words means it is hidden by the feed's filters.
- `GET /conversations/{id}`: one conversation with its range, titles, latest valid run and jobs.

## Optional parts

- **search**: `POST /search` with a query; passages of about 30 to 60 s, best first. Matching by meaning needs the
  Mac's embedder; without it, words only.
- **recorded**: `GET /recorded?from=&to=` (instants, at most 31 days apart): the stretches a Pendant recorded in
  between (`startAt`, `endAt`, pauses under a minute joined), and `since`, the start of the first recording held. No
  stretch after `since` is the Pendant off or out of reach, never a quiet day.
- **spending**: `GET /spending?from=&to=` (instants, at most 31 days apart): what Voice spent in between, for Life's
  model spending: its transcription jobs by admission (`billed` once done; `maybe_billed`, a send it may have been
  billed for, never counted as billed; `unsettled`, seconds still an estimate), the chat voice notes it heard (no
  seconds: an answer lost, maybe billed) and its model runs on the Mac. Life uses the rate for each job's provider
  and date from `core/prices.ts`.
- **places**: `GET /where?at=` (an instant: the stay around it) and `GET /visits` (every stay, or by `place`, or
  `latitude`, `longitude`, `radiusM`; `from`, `to`; at most 200, newest first). A day's stays are `/visits` between
  its bounds: a local day depends on where the owner was then, which only the reader knows. A stay is
  `{ place?, latitude, longitude, arrivedAt, leftAt }`; `leftAt` is null while the stay is under way. `/where` at the present instant may answer with a point that carries a time, while `/visits` gives the same stay with `leftAt` null: a reader of departures uses `/visits`.
- **voices**: `GET /speakers/voices?from=&to=` (instants, at most 24 hours apart; a reader's token opens it). Read-only.
  One row for each speaker label of each job with a turn starting in the span: `jobId`, `speakerLabel`, `basis`
  (`owner`: he answered this voice; `recognized`: the voice server named it by sound; null: nobody named it), `status` and
  `personId` as stored (`status` `not_relevant` is his answer "not relevant", a person is not meant; null when the
  label has no row), `mixed` (the label holds several voices), and `likeness`: up to two people, each `personId` and
  `score`, at least the likeness threshold (`RECOGNITION.likenessThreshold`) like the voice, judged without the exemplars of the span's own conversations. Empty when the label has no voice vector.
  `basis: null` can come with the status `stranger`, `candidate` or `unknown` from recognition. A label whose turns the
  owner answered one by one has no whole-label answer here; each such turn's name is in the transcript.
  A score is a likeness, not a probability. The phone never calls it.
- **corrections**, only the owner's explicit ones, never in the background: `PUT /transcripts/{jobId}/speakers/{label}`
  (with `turnIndex` for one turn), `PUT /conversations/{id}/title`, `PATCH /people/{id}`, `POST /people/{id}/merge`.
  Splits and merges stay in the app.
- **Life's token** also opens `POST /voice-notes/transcript`: a chat voice note's words, asked when Life meets it
  (`docs/voice/processing.md`, "Chat voice notes").
- **Life's token** also opens `PUT /sources/{sourceId}/pages/{firstPage}`, for a `computer:` source alone (403 on any
  other): the calls Life hears on the computer (`docs/voice/processing.md`, "A computer's calls").
- **A computer is its own kind of source** (`computer:<uuid>`), beside the Pendant's and `import:`. It and a Pendant that
  hears the same call each have their conversation and turns in the feed: a reader that wants the words once keeps the
  computer's (Life does, `docs/sources.md`). `/recorded` is the Pendant's alone.
- **Life's token** also opens the routes that teach the owner's voice from the computer: `GET /owner-voice`,
  `POST /owner-voice/candidates`, `GET /owner-voice/clip` and `POST /owner-voice/confirm` (`docs/voice/processing.md`, "Speakers").
- **status**: `GET /status` and `GET /status/live` (its cheap part, for 30 s polling). `pendant` (`connection`,
  `recording`, `recordingKnownAt`, `batteryPercent`, `charging`, `knownAt`), `phoneHeartbeats` (each phone's
  newest report of the last day, newest first, `backlog.pages` among it; `pendant` is from the phone that knew last whether it records), `phones` (each phone heard from in 30 days, by model identifier: its
  build, last report and since when it runs that build), `pipeline` (where audio and summaries are, `docs/voice/transcription-server.md`) and `backup` are
  typed; the rest of `/status` is for the owner's own sessions and may change.
