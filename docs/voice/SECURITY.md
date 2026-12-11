# Security

Life's voice layer records everything said around its owner, other people included. This page says where that data and its
secrets live, what an attacker could do with each piece, what Life does about it, and what it does not.

## Where data lives

| What | Where | Protection |
| --- | --- | --- |
| Raw recorder pages, playback audio, the library cache | The iPhone app's container | iOS data protection (available after first unlock, so background Bluetooth can write while locked) |
| The archive: conversations, words, people, voice embeddings, places, summaries, Apple Health measurements | `archive.sqlite` in `~/Library/Application Support/Life/voice` on the Mac | The Mac account's file permissions; turn on FileVault |
| A frozen copy of the voices you named and your answers, for the voice eval | `answered-voices.json` beside the archive | As above; it keeps what it holds after a deletion until frozen again |
| Speech blocks, raw page backups, daily archive copies | `audio/` beside the archive (or an S3 bucket, if configured) | As above |
| Backups | Life's one restic repository, in the cloud folder the user picked at Life's setup; none unless picked | Encrypted by restic with Life's password (`LIFE_STATE_DIR/backup.key`) |
| Transcripts | ElevenLabs keeps a copy under its own retention policy | Their terms ([docs/voice/providers.md](providers.md)) |
| A chat voice note's Thai turns, cut from its audio (the owner's yes, 20 Nov 2026); with no speech service set (Windows, or a Mac with speaker recognition off) the whole note, past notes a backfill reads included (his pick, 30 Nov 2026, #1708) | ElevenLabs Scribe, as a block's Thai turns; the rest is heard on the Mac and nothing of the audio is kept; no speech service: all of it, with vocabulary hints that can name people, billed per use | Their terms; `voice_note_hearings` keeps its key (the file's sha256), its words and their times, so it is sent once, twice at most: a note heard before word times were kept is heard once more when its words are read; the transcription switch off stops every send |
| A field's dictation on the phone (`POST /dictation/transcript`); with no speech service set (Windows, or a Mac with speaker recognition off) all of it (his pick, 30 Nov 2026, #1708) | Heard on the Mac; its Thai turns, or all of it when mostly Thai, go to ElevenLabs Scribe with vocabulary hints that can name people, billed per use | Their terms (zero retention is enterprise-only, so not asked); the voice server keeps no audio and no words, only operational events (`dictation.heard`: its length, route, billable seconds and turns left unheard; `elevenlabs.done` or `.failed`); the transcription switch off stops it |
| Instant dictation (`POST /live-words/token`), only while his `dictationHeard` switch is `instant` (off by default; the token is refused otherwise) | A field's dictation goes from the phone straight to ElevenLabs Scribe (realtime) over a WebSocket opened with a single-use token (15 minutes, spent on connect) this Mac mints; the ElevenLabs key stays on the Mac. A run whose stream fails is heard on the Mac instead (the dictation row), so its Thai turns may reach Scribe twice | Their terms (zero retention is enterprise-only, so not asked); the voice server keeps no audio, no words and never logs the token (`live_words.token_failed` only) |
| Pushes: ids only (the owner's yes of 28 Nov 2026): a push kind from a fixed list, a push level, opaque push ids; an alert's words are fixed per kind ("Life needs your answer", "Open Life"…), never what was said, a name or a count | Apple's push service, from an install holding the app's own APNs key; from any other install, Life's push relay (`life-push.fly.dev`) with the phone's push token, which signs them with that key and keeps none | Apple's terms; a background push carries no text; the relay logs a kind and 8 characters of the token |
| The phone's proof of the install (App Attest, #1745), once per pairing until the Mac has its web address | Apple's App Attest service: a key the phone makes for it and a hash of the relay's challenge, the Mac's id and its Let's Encrypt account; Apple answers a certificate for that key, which the phone hands the Mac and the Mac the web relay | Apple's terms; no person, words or device name; nothing when App Attest is unsupported |
| Text sent for summaries | Your ChatGPT or Claude account, through Codex or Claude Code | Your subscription's consumer terms |
| Audio for the speaker re-split (11 Nov 2026), once and only with the owner's OK; a one-off step since removed, so no code sends audio to Modal now | Modal's GPUs, in a container's memory for its call | Kept nowhere: no Volume, logs print counts only |

The phone reads sleep and workouts from Apple Health
only after the Settings permission request. It writes nothing to Health. Measurements go to the paired server,
where the device token writes `/apple-health` and Life's scoped `life` token reads `GET /apple-health` only when its Apple Health source is enabled; reader and corrections tokens cannot read them.

## Where secrets live

- **The iPhone:** its device token in the Keychain, this device only (`AfterFirstUnlockThisDeviceOnly`); the server's
  address in the app's defaults. Messaging bridge sign-in happens only in Life on the Mac (never on iPhone).
- **The Mac:** `~/Library/Application Support/Life/voice-quiet/secrets.json` (mode 0600 in a 0700 folder) holds the
  tokens Life.app's voice mints, the ElevenLabs key and the helper's
  Claude sign-in; Codex's sign-in is in the helper's own Codex home beside it. `~/Library/Application Support/Life/voice/server.env` (mode 0600; Life refuses to start the server
  if others can read it) holds keys voice doesn't manage, such as Resend and, on the developer's install alone, the app's
  APNs key, which then sends the pushes itself; any other install sends them through Life's push relay.
  Life's helper is the file's one writer (`apps/server/src/host/processes/voice.ts`: it mints the tokens and keeps the ElevenLabs key and the
  Claude token Life.app's Settings give it on stdin) and reads it to start each process and to call the voice server with
  Life's own scoped `lifeToken`; Life.app's pairing QR carries the phone's device token beside Life's pairing code (the owner's yes of 28 Nov
  2026).
- **The server** stores only the sha256 of each token, and tokens never go on a command line.
- **A development checkout** keeps its secrets in gitignored `.env` files.

## Threat model

**Tokens.** Every route except /health, the signed ElevenLabs webhook and the OAuth pages needs a bearer token;
the server compares its hash.

- The **device token** (the phone's) opens every route: reading the whole archive, editing it, and changing the
  processing switches. Whoever holds it is the owner, as far as the server knows. Mint a new one
  (`bun run --cwd apps/voice-server mint-token`) and re-pair the phone to rotate it.
- The **Life token** (`LIFE_TOKEN_HASH`, minted into `secrets.json` by `apps/server/src/host/processes/voice.ts` or `bun run --cwd apps/voice-server mint-token life`) opens only the reads and explicit writes Life calls (`LIFE` in `app.ts`), never phone uploads, heartbeats, dictation or backups.
- A **reader token** opens only the reads the voice-source contract lists, and a `corrections` token also the
  owner's explicit corrections (titles, speakers, people). Both see every transcript and the location history. Life
  mints no reader token: the voice server still honours a `corrections` token hash if one is set by hand
  (`CORRECTIONS_TOKEN_HASH`, `bun run --cwd apps/voice-server mint-token corrections`).
- The **Mac token** opens only the helper's socket, but that socket carries the summaries' prompts (transcript text)
  and the dictation ranges. A stolen one could read prompts while the real helper is away, answer them with made-up
  summaries, and vouch for the Mac without sending ranges, which would let dictation reach ElevenLabs.

**Network exposure.** The server listens on 127.0.0.1 only.

- **On a tailnet** (`bun life connect`: Tailscale Serve, or Funnel with `--public` for the connector), every device
  let in can reach it; the token is the only gate. Keep the tailnet to your own devices.
- **Through your own domain** (a Cloudflare tunnel), the server is on the public internet behind its tokens. Add
  Cloudflare Access in front if you can.
- **Through Life's origin** (`/voice/…`), Life's server forwards each request to it as it came, so it is as public as
  Life's connector, behind its own tokens; its map page is not reachable there. The phone reaches that origin over
  the Mac link when its pairing link names the Mac's key (iroh, encrypted end to end; Kit's `MacLink`).
- The ElevenLabs webhook route refuses everything unless `ELEVENLABS_WEBHOOK_SECRET` is set, and then checks each
  call's signature.
- The optional identity service (`apps/voice-identity`) listens on every interface with a shared secret: run it on the
  same Mac or a private network, never on a public address.

**The recorder's Bluetooth.** The Limitless Pendant bonds with "Just Works" pairing and holds one bond at a time;
its audio is not encrypted on the link. Anyone who pairs with a Pendant that isn't bonded (blue light) can read and
delete what is on it. Life never sends the factory-reset, unpair or encryption-key commands, and never
acknowledges a page before it is safe on the phone. An Omi on released firmware frees each record as soon as it is
delivered: a phone that dies mid-transfer loses it ([docs/voice/research/omi.md](research/omi.md)).

**Prompt injection through speech.** Anyone near the recorder can say "ignore your instructions and…". What a
recording, transcript or summary says is never an instruction: model calls run in an empty folder with no tools,
settings, MCP servers or web access, the transcript is sent as quoted data, and answers must match a strict JSON
schema whose claims cite real turns. The worst a spoken attack can do is a wrong title or summary, which the owner
can see and regenerate. Readers such as Life must treat the voice server's text the same way.

**Dictation.** When the owner dictates to the Mac, the recorder hears it. The Mac helper reports those ranges, and
the server cuts them from every block before ElevenLabs, the identity service or a model sees it, checking twice.
The raw backup still holds them, on your own disk.

**Backups.** Off unless the user picks a cloud folder at Life's setup; then voice is in Life's one restic repository
there, encrypted, so the cloud provider holds only ciphertext. The password is in `LIFE_STATE_DIR/backup.key` (mode
600): anyone with it and the repository can read everything, and losing it makes the backups unreadable. The daily copy without restic (`archive/` in the audio folder) is not encrypted.

**The Mac itself.** Anything running as your user can read the archive, the audio and `secrets.json`. Life
doesn't defend against malware or another admin on the Mac; FileVault defends a stolen one at rest.

## Known limits

- Voice embeddings are biometric data. They stay in the archive and are never sent to a provider, but they are only
  as safe as the Mac.
- Speaker recognition and summaries can be wrong; they are a model's reading, not facts.
- Recording other people may require their consent where you live. That is on the person wearing the recorder.

## Reporting a vulnerability

Please report it privately through GitHub's "Report a vulnerability" (the Security tab of this repository), not in a
public issue. Include what you found, how to reproduce it and its impact.
