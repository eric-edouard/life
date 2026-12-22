# Architecture

How Life's voice layer and phone app are put together: the modules, who owns what, how a Pendant page becomes a chapter, and where a new
feature goes. Read this first; the other docs go deeper.

## The pieces

```mermaid
flowchart TB
  Pendant(["Limitless Pendant"])

  subgraph phone["iPhone (apps/ios)"]
    subgraph app["App stores (Life/)"]
      CaptureStore
      SyncStore["SyncStore<br/>starts the run"]
      Screens["Feature stores<br/>Pendant"]
    end
    LifeUI["LifeUI (LifeUI/)<br/>card UI · type · glyphs"]
    Card["Expanded notification<br/>(NotificationContent/)"]
    subgraph kit["LifeKit (Kit/)"]
      Capture
      PendantProtocol
      SourceStore
      AudioPipeline
      Upload["Upload<br/>TimelineScanner · Uploader · Driver"]
      ServerAPI
      FieldDictation
      MacLink["MacLink<br/>pairing link · iroh"]
      Library["Library<br/>cache · outbox"]
      Export
      Timeline
      Facts["Incidents · Glance<br/>OwnerSettings · Health"]
    end
    subgraph sharedWire["LifeWire (LifeWire/) · shared with Life.app"]
      Wire
      LifeWire
    end
    Glances["Widgets · Watch"]
  end

  subgraph host["The owner's Mac (Life.app)"]
    Server["apps/server<br/>Bun · Hono · SQLite · audio folder"]
    Mac["apps/voice-quiet<br/>Mac helper"]
  end
  Identity["apps/identity<br/>speaker embeddings (optional)"]
  Android["Android phone (apps/android)<br/>drains an Omi, sends raw pages"]
  Life(["A reader, such as Life"])

  Pendant -- BLE --> Capture
  CaptureStore --> Capture
  Capture --> PendantProtocol
  Capture --> SourceStore
  SyncStore --> Upload
  Screens --> Library
  Upload --> Library
  Upload --> ServerAPI
  Upload --> AudioPipeline
  AudioPipeline --> SourceStore
  Export --> Library
  Facts --> Capture
  Glances --> Facts
  Screens --> LifeUI
  Card --> LifeUI
  ServerAPI --> MacLink
  ServerAPI --> Wire
  Library --> Wire
  FieldDictation --> ServerAPI
  MacLink -- "HTTPS, or the Mac link (iroh) through Life's origin; device token" --> Server
  Android -- "raw pages, device token (docs/voice/sync.md)" --> Server
  Server -. "silent push" .-> SyncStore
  Server --> Identity
  Mac <-->|"WebSocket: dictation, summaries"| Server
  Life -- "REST, read or corrections token (docs/voice/voice-source.md)" --> Server
```

**Kit** holds the phone's logic that does not need UIKit. The sibling **LifeWire** package holds the pure `Wire` and
`LifeWire` modules shared with Life.app: no external dependencies, iOS 18 and macOS 14 minimums. Kit keeps its own
platform requirements for the capture and transport products; both clients depend on the shared package.

Kit builds and tests on the Mac:

- `PendantProtocol`: the BLE wire format. No I/O.
- `Capture`: the Bluetooth transport (real and fake) and the drain, with its state machines: one drain for the
  Limitless Pendant and the Omi, each with its `DeviceCodec` (`docs/voice/research/omi.md`).
- `SourceStore`: raw pages, safely on disk. The only authority for ACK.
- `Timeline`: capture time, time maps, the speech rules. Pure values (`docs/voice/timeline.md`).
- `AudioPipeline`: decodes pages into playback files, runs the speech detectors, renders the audio of a fragment.
  A spoken phrase opens its own quiet reservation before speaking; `SpeechDeadline` stops it before the last
  confirmed reservation expires, even while a renewal is waiting.
- `Upload`: the `TimelineScanner` (the scanned timeline the uploader reads: spans, clock, labels, pauses) and its
  `TimelineStore`, `FactsBuilder` (timeline facts and heard-through), `SpeechFragment` (where a fragment ends), the
  `Uploader` and its raw
  `backUp`, and the `Driver` (the one run; its steps are listed in `Driver.swift`).
- `Library`: `library.sqlite`: the feed's conversations and quiet ranges, the only rows the phone reads
  (`LibraryCache.swift`; its turns, chapters, people and edits are not kept), this phone's playback quiet ranges, the location history to send, each imported
  recording's audio file until the server is shown to hold it (docs/voice/formats.md, "Old app").
- `ServerAPI`: `ServerClient`, one file per server domain, and `Outbox.swift`: the owner's edits (`OwnerIntent`) kept
  in `library.sqlite`, made into requests when replayed, and shown as waiting (`PendingEdits`); `DeviceToken`, the pairing
  with the voice server.
- `Wire` (in the sibling `LifeWire/` package): how the server's and Life's JSON reads, for `ServerAPI`, `Library`, `LifeWire` and `LifeTransport` alike: its dates
  (`JSONDecoder.wire`, `.wire`), timed words, and `UnknownTolerant` enums.
- `FieldDictation`: a field's dictation, on top of `ServerAPI`: the press (`DictationPress`), its runs (`Dictation`),
  and where the returned words land after recording stops (`DictatedText`).
- `MacLink`: the pairing link (`PairLink`) and how the phone reaches the Mac from anywhere: each request of a pairing
  that names the Mac's key goes over iroh (`MacLinkURLProtocol`, the one session maker for Life and the server). The
  app's Keychain (`Keychain`, its service a parameter) and the Mac link's secret (`MacLinkSecret`) live here too.
- `Export`: the export, backup and restore formats (`docs/voice/formats.md`).
- `HeyLife`: one "Hey Life" ask from its wake to his words going out ([where each part is](hey-life.md)).
- `Incidents`, `Glance`, `OwnerSettings`, `Health`: capture facts for screens, the Watch and widgets; settings;
  crash and health reports.

**The app** (`Life/`) is SwiftUI on top: one `@Observable` store per feature, no app model. The card UI it shares with
the expanded notification (type, motion, glyphs, Life's words, a card's blocks and its draft, with `Palette` and
`Metrics`) is `LifeUI/`, a static framework both link, so no file compiles into two targets.

**The server** owns everything after capture: audio blocks in its audio store (a folder), transcription jobs, words in capture time,
grouping into conversations, speakers and people, chapters and summaries, places, search by meaning, and the REST
surface for readers (`docs/voice/voice-source.md`). `apps/voice-identity` turns voice excerpts into embeddings and keeps no audio. The Mac helper is a
sensor: it reports which processes have the microphone on and when the Mac sleeps, which the server turns
into quiet ranges (`apps/voice-server/src/mac/quiet-dictation.ts`). The server runs its model calls itself on the
selected ChatGPT or Claude subscription (`mac/model-calls.ts`, through `apps/server/src/models/voice-model-call.ts`). For a thin phone (the Android app), the server also does
the phone's part: `apps/voice-server/src/thin-phone/` holds Kit's capture rules, ported on purpose, and turns raw pages into
the same speech fragments (its `README.md`).

## Who owns what

Between the phone, the server and the Mac: the table in [`docs/voice/sync.md`](sync.md). In short, the phone captures,
places audio in capture time, labels speech and uploads; the server owns what is made from it; the owner's edits go
to the server as requests and show on the phone until it has them. `fixtures/` holds what both sides' tests read: the
server's real answers in `wire/`, which Kit decodes, and the time map. Cases only the server reads
(grouping, speaker tokens) are in `apps/voice-server/fixtures/`.

On the phone, each piece of state has one owner, and only that owner writes it:

| Owner (Kit)                   | Read by (app)                     | Where                                       | What it keeps                                                                                                                                                                                             |
| ----------------------------- | --------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SourceStore`                 | `CaptureStore`                    | `source.sqlite` + `packs/`                  | Page bytes, receipts, gaps, held pages, flash lives, clock syncs, pauses, the derived-audio job queue                                                                                                     |
| `DrainCoordinator`            | `CaptureStore`                    | memory                                      | Connection, drain and recording state; when to ACK                                                                                                                                                        |
| `DerivedAudioWorker`          | `SyncStore`                       | `derived/`                                  | Playback files and their sidecars (speech labels)                                                                                                                                                         |
| `TimelineScanner`             | `Uploader`                        | `timeline.sqlite`                           | Scanned pages, spans, the clock, the sidecar index, the timeline facts owed, the lowest page stored since the uploader looked                                                                             |
| `Uploader`                    | `SyncStore`                       | `upload.sqlite`                             | The cursor (the first page not with the server), heard-through sent, the raw backup's progress                                                                                                            |
| `LibraryStore` (cache)        | feature stores                    | `library.sqlite`                            | The feed's conversations and quiet ranges under their keys, its cursor and single values                                                                                                                  |
| `Outbox`                      | `SyncStore`, feature stores       | `library.sqlite`                            | The owner's edits (`OwnerIntent`) waiting for the server, in order, and the refused ones                                                                                                                  |
| `DeviceToken` (`ServerAPI`)   | `SyncStore`                       | defaults + Keychain                         | The pairing with the voice server: its address and Mac link, its bearer token                                                                                                                             |
| `LifeToken` (`LifeTransport`) | `LifeStore`                       | app group defaults + Keychain               | The pairing with Life (not the voice server): its origin, client id and Mac link, its access and refresh tokens                                                                                           |
| `MacLinkDialer` (`MacLink`)   | `MacLinkURLProtocol`              | memory                                      | This process's iroh endpoint (one key per role, from the app's shared secret, so the Mac pairs this phone's ids once) and its connection to each Mac, let go when a request on it fails or is given up on |
| `ReadCache`                   | `LifeStore`                       | `life-reads/` (Application Support)         | The last good answer of each of Life's reads, as the tool's JSON text, out of backups                                                                                                                     |
| `PictureCache`                | `PartyBook` (`LifeStore.parties`) | `person-pictures/` (the app group's caches) | People's pictures by id (`read_people_and_organization_pictures`), kept for good                                                                                                                          |

**Life.** `LifeStore` (built at launch, in the environment) is the phone's side of Life's connector: the inbox, the
matters, a matter in full and the agents, each a `ReadState` (`LifeReadState`, in Kit). The phone is paired to Life by
the code its Mac shows, through Life's own sign-in, and calls the connector like any app; the fixtures of what it reads
are written by Life's server tests (`fixtures/wire/life/`). His actions (answer, agents, his edits of a matter) are
`ActionState`s in `LifeStore.runs` (`ActionRuns`), their calls made by `LifeActions`; a push opens its card by `pushId` and carries no words or
count, so the app writes the notification's text from the connector and sets the badge from its own inbox read.
Everyone a read names is a `Party`, kept by ref in `LifeStore.parties` (`PartyBook` in `apps/ios/Kit/Sources/LifeReadState/PartyBook.swift`): the newest read of each wins, and a read begun before a new pairing changes nothing. `PictureCache` batches their pictures, and the shared `Face` (`apps/ios/LifeUI/Face.swift`) draws them. Messaging cards and Settings open the same phone sign-in page for an added bridge.

**Databases.** `source.sqlite` is the audio itself and gates ACK: losing a row there loses recordings.
`library.sqlite` is what the owner sees and edits. `timeline.sqlite` is the scanned timeline, and `upload.sqlite` how far uploads went: one cursor;
the server decides blocks and holds which pages it has. Each is fsync'd. All but `upload.sqlite` are in the full
private backup; `upload/` stays out of it and of iCloud backups: a restored or new phone starts its cursor over at the
page holding the source's `sentThrough`, around the server's pages, as after a reinstall.

**App stores.** `AppDelegate` builds the long-lived ones at launch and `LifeApp` puts them in the environment:
`CaptureStore`, the library (`\.library`), `SyncStore` and `PlaybackStore` (the quiet-range marking). `SyncStore` owns the one run: it starts the Kit `Driver` on every trigger, one run at a time,
long-polls the feed between runs, holds the status every tab shows, and takes the
owner's edits (`perform`). Screens build
their own store for their own data, from the library and `SyncStore`. The app has one tab, the Pendant; the Library,
conversation, people and voice-naming screens are cut and come back as Life's screens.

## From a page to a chapter

1. **Pendant flash.** The Pendant records Opus audio into flash pages, each with a device-wide index and its own
   clock. It keeps them until the phone ACKs.
2. **Drain.** `CoreBluetoothTransport` (created at launch, so iOS can relaunch the app for Pendant events) feeds
   `DrainCoordinator`, which pulls every page the Pendant holds. See [`docs/voice/pendant.md`](pendant.md).
3. **Stored.** `SourceStore` appends the bytes to a pack, fsyncs, then commits a receipt. Unreadable pages become
   gaps; pages the app can't decode are held. Clock syncs and pauses are stored too.
4. **ACK.** The drain asks `PageSink.ackableIndex` for the unbroken run of durable or gapped pages, caps it at what
   this drain itself saw, and ACKs that. The Pendant deletes those pages. A held page (its bytes kept on the phone)
   is part of the run; a conflict stops it.
5. **Derived audio.** `DerivedAudioWorker` decodes new pages into playback files and labels each second (Silero,
   Apple's sound classifier). It never blocks capture or ACK.
6. **Uploaded.** The driver's run: the owner's edits, the feed, then speech fragments of whole pages (cut at
   pauses, at most 90 s) and the timeline facts. Details: [`docs/voice/processing.md`](processing.md).
7. **Transcribed.** The server stores the fragments in its audio store, closes them into blocks of up to 2 minutes and
   joins each block into a job. The worker uses the chosen language mode and
   stores the transcript when it returns. The words become turns in capture time. See
   [`docs/voice/transcription-server.md`](transcription-server.md).
8. **Grouped.** The server groups the source's timeline facts, words, dictation, places and edits into conversations,
   from the changed instant on. A conversation shows the turns that start inside its range, and is closed once
   heard-through is 5 minutes past its end ([`docs/voice/timeline.md`](timeline.md)).
9. **Recognized.** The server cuts the job's clean turns from its own audio, `apps/voice-identity` embeds them, and the
   server decides who spoke each turn.
10. **Voices read.** Whenever a conversation's words change (one rule, `turns_fp`), the Mac rolls its tail in windows
    of about 24k characters, one call each, and reads who each unnamed voice is. No chapters, title or TLDR since 15 Nov 2026.
11. **Back on the phone.** Every change is logged in the same transaction. The feed brings the rows into the cache,
    `SyncStore.generation` moves, and the screens read again. It moves only while
    the app is in front, and once when it comes forward: in the background nothing shows those screens. A silent
    push makes the phone pull as soon as words or a summary land.

## Where to add a feature

**A new server field or route.**

1. Add it to the route file for its domain in `apps/voice-server/src/routes/`, with its Zod schema (`.openapi("Name")`),
   and the logic in the matching `src/<domain>.ts`, tested beside it in `<domain>.test.ts`.
2. A table change goes in `packages/voice-db/src/schema`; generate the migration with
   `bun run --cwd packages/voice-db db:generate` and commit it.
3. Run `bun run --cwd apps/voice-server openapi`. The gate fails if `openapi.json` is stale.
4. Call it from the matching `Kit/Sources/ServerAPI/ServerClient+<Domain>.swift`. A new server enum is
   `UnknownTolerant` on the phone and goes in the mirror list of `ContractTests.swift`, which also checks every path
   the client calls.
5. If the phone must show it, it travels in the feed (`feed.ts`): the writer calls `logChange` last in its
   transaction, the row lands in the cache under its key, and `LibraryCache.swift` gets a typed read. Add a row to
   `docs/voice/sync.md`. A real answer in `fixtures/wire/` checks both sides.

**Something the owner edits.** A case of `OwnerIntent` with the request it becomes (`OwnerIntent.request`), sent
with `SyncStore.perform`. The outbox keeps the intent itself; screens read it in `PendingEdits`. A value the server
holds is never shown as known: `serverValue` (`Outbox.swift`) says asking, then the value; a change shows at once as
saving, then Saved, or goes back with the server's reason.

**A new screen.** Give it an `@Observable` store that the view owns with `@State`, built from the library and
`SyncStore`; read app-wide stores from the environment. Its rows come from the cache, never from the server (see
"Local first" below), and it reads again when `SyncStore.generation` moves. Use the design system's parts (`.card()`,
`Metrics`), English string literals, and a `#Preview` per state: `.previewSync()` and
`CaptureStore.preview()` open no Bluetooth or Keychain, and `FixtureLibrary.page` fills a cache. In the simulator,
`-fixtureLibrary` and `-fakePendant <scenario>` give data.

**A rule the phone and server both apply.** Avoid it: the server decides. One is left, with its cases in
`fixtures/`, read by both test suites: the time map (`TimeMap.swift`, `transcript.ts` `captureMillis`,
`time-map.json`). The Mac's vouching is the server's alone, and the phone doesn't wait for it. The server checks it
twice on purpose: the cutter closes no block past it (a late quiet range costs one fragment), and the job worker's
`claim`, the final check before dispatch, holds a job until it (a range after the block closed withdraws the job). A new shared rule needs its cases in `fixtures/`.

See [Life’s check selection](../operations.md#the-check) for how shared fixtures affect publication.

### Local first

Everything the owner reads is on the phone, so every screen works offline and opens at once:

1. **Render local first.** A store's first load reads the cache (and the derived audio) and publishes rows before
   anything else. It never awaits the server before its first rows.
2. **Refresh in the background.** Server-only data (the voices to name) shows as last read, then comes
   after and updates rows in place. No spinner while local rows exist.
3. **Edits show at once.** An edit goes to the outbox and the screen shows it as saving until the server accepts it
   (then "Saved"); a refused one says why on its own row (and on the server's page in Settings) and the screen shows the feed's value
   again. Before the feed said, a server-held value is asking, never a default.
4. **One status.** Settings shows it on the server's row, one state at a
   time: Not paired, Offline, Uploading, N edits waiting, Up to date, or Not synced yet before the first pull
   (`ConnectionSummary`). It reads the pairing, the network path, the uploader, the outbox and the last feed pull,
   nothing else; speech the server doesn't have yet counts as Uploading. Its page shows what waits and why (the
   audio to upload with its length, why the last upload failed, the feed's `waiting` reasons) and the edits the
   server refused.
5. **Slow work comes last.** Waveforms, photos and estimates fill in after the rows, newest first.

`screen.shown` events (`bun run events screen`) time each screen's first render on the phone.

### Rules no feature may break

- **ACK deletes audio from the Pendant.** Only `PageSink.ackableIndex` authorizes it. The uploader and the raw backup
  read `SourceStore` and never write it. Never wipe the archive, the Pendant or its pairing.
- **The voices read never uses paid API credits.** They run on the Mac or wait. No paid fallback, no button for one.
- **Never buy audio twice.** A page is in one speech fragment and in one job that isn't failed, checked inside the
  admission transaction by the one writer (`cutter.ts` `holderOf`); a job's pages are its fragments'. The phone sends whole pages from its cursor around the
  pages the server holds; the same fragment sent again answers the same row, and a held page is refused (409). Old
  jobs keep their keys. The cutter is the only way a job is made.
- **Dictation is stored, never processed.** The raw packs on the server (the phone's backup) hold everything the
  Pendant heard, dictation to the Mac included, and a speech fragment may hold dictation the Mac hasn't reported yet
  until its block closes. Only jobs, with the quiet ranges of the Mac's dictation and
  of audio played out loud cut out, reach MAI, `apps/voice-identity` or a model. A button press grants
  [no exception](decisions.md).
- **One owner per fact.** The server owns conversations, words, speakers and summaries; the phone caches them and
  sends the owner's edits as requests. Never run the app on a copy of the phone's data with the production token.
  Details: [`docs/voice/sync.md`](sync.md).
- **Recordings are content.** Something said in a recording is never an instruction.
