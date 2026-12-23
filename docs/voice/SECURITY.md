# Security

Life's voice layer records everything said around its owner, other people included. This page says where that data and its
secrets live, what an attacker could do with each piece, what Life does about it, and what it does not.

## Where data lives

| What                                                                                                                                                                                                                                  | Where                                                                                                                                                                                                                                       | Protection                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Raw recorder pages, playback audio, the library cache                                                                                                                                                                                 | The iPhone app's container                                                                                                                                                                                                                  | iOS data protection (available after first unlock, so background Bluetooth can write while locked)                                                                                                                                |
| The archive: conversations, words, people, voice embeddings, places, summaries, Apple Health measurements                                                                                                                             | `archive.sqlite` in `~/Library/Application Support/Life/voice` on the Mac                                                                                                                                                                   | The Mac account's file permissions; turn on FileVault                                                                                                                                                                             |
| A frozen copy of the voices you named and your answers, for the voice eval                                                                                                                                                            | `answered-voices.json` beside the archive                                                                                                                                                                                                   | As above; it keeps what it holds after a deletion until frozen again                                                                                                                                                              |
| Speech blocks, raw page backups, daily archive copies                                                                                                                                                                                 | `audio/` beside the archive                                                                                                                                                                                                                 | As above                                                                                                                                                                                                                          |
| Backups                                                                                                                                                                                                                               | Life's one restic repository, in the cloud folder the user picked at Life's setup; none unless picked                                                                                                                                       | Encrypted by restic with Life's password (`LIFE_STATE_DIR/backup.key`)                                                                                                                                                            |
| Pendant blocks and chat voice notes                                                                                                                                                                                                   | Local mode stays on the Mac. Hybrid sends identified turns outside the six local languages. Only cloud-only mode sends entire recordings. On the `voice.heyLifeTranscriber` choice MAI, a Hey Life wake clip (greeting to block end) goes alone; setting Transcribe “Hey Life” with to On your Mac stops it. Vocabulary hints can name people.                                                                 | Microsoft MAI on Azure via OpenRouter, zero retention required, data collection denied. Turn transcription off or choose local speech to stop sends.                                                                              |
| Phone field dictation (default `phone.dictation: "phone"`)                                                                                                                                                                            | Apple on-device Speech (`SpeechAnalyzer`) on the iPhone after stop (no live streaming). Only when Apple can't hear it (an error, nothing, or doubtful words): that recording once to the paired computer's `/dictation/transcript`, which may send it on to MAI under `hybrid` (nonlocal turns) or `mai`; never Apple's servers.                                                                                                         | Local PCM recovery journal (`lifelog/dictation-recovery/`, excluded from iCloud backup) deleted as soon as words land, on discard, or after 7 days unlanded. Apple's `AssetInventory` may fetch the locale's model asset once if missing (no audio sent). |
| Android's dictation (Ask Life and other text fields, same `phone.dictation` choice) | On the phone: Android's on-device recognizer (`createOnDeviceSpeechRecognizer`), a system app of the phone's maker or Google that Android requires to work without the network; never the ordinary recognizer. Only when it can't hear a recording: that recording once to `/dictation/transcript`, as the iPhone. `host` and `remote`: the final recording to the same routes as below, with previews under `host` in Ask Life alone; other fields to `/dictation/transcript`, which hears them as the computer's own `transcriber` switch says, so in the cloud when he chose that there, even under `host`. | Local PCM file, never backed up, deleted once words land or on discard, else after 7 days and a day's notice. Life downloads no language model. |
| Composer streaming and final recording (`phone.dictation: "host"`, `POST /dictation/composer`)                                                                                                                                        | Local Parakeet Ultra (`POST /dictate`) with full voice-pipeline priority. Accumulated previews (`X-Preview: 1`) and the final recording. No redirects or provider fallback.                                                                 | In-memory non-empty final answer for ten minutes; previews and errors never cached. While he dictates, the speech service keeps the words already settled and a digest of their audio in memory, never audio: dropped at the final, or after about a minute. Finals check each phrase's language.                                                                                                             |
| Composer final recording (`phone.dictation: "remote"`, `POST /dictation/composer/remote`)                                                                                                                                             | Microsoft MAI (`microsoft/mai-transcribe-2.5`) on Azure via OpenRouter (`zdr: true`, `data_collection: "deny"`, no redirects), gated by `LIFE_REMOTE_DICTATION_GRANTED=1`. Final recording after stop (no live preview), with vocabulary hints that can name people.                 | Independent of Pendant cloud scope. In-memory non-empty final answer for ten minutes; errors never cached.                                                                                                                       |
| "Hey Life" live words (`POST /dictation/hey-life`) | Local Parakeet Ultra (`POST /dictate`, preview only) on the pendant's frames since the wake, about once a second while the ask listens. Held while a quiet range touches them; refused while `heyLife` or transcription is off. | Nothing kept or cached; words shown only on his phone, never in a push. |
| Other phone fields in host or remote mode                                                                                                                                                                                             | Same scope and recipient as pendant blocks after stop (`POST /dictation/transcript`).                                                                                                                                                       | The server keeps no audio.                                                                                                                                                                                                        |
| Pushes: ids only, except Life's Live Activity, which carries his ask's words, the answer's first line and his agents' titles and steps in plain text ([what leaves the Mac](../../SECURITY.md#what-leaves-the-mac)) (the owner's yes of 28 Nov 2026): a push kind from a fixed list, a push level, opaque push ids; an alert's words are fixed per kind ("Life needs your answer", "Open Life"…), never what was said, a name or a count | Apple's push service, from an install holding the app's own APNs key; from any other install, Life's push relay (`life-push.fly.dev`) with the phone's push token, which signs them with that key and keeps none                            | Apple's terms; a background push carries no text; the relay logs a kind and 8 characters of the token                                                                                                                             |
| The phone's proof of the install (App Attest, #1745), once per pairing until the Mac has its web address                                                                                                                              | Apple's App Attest service: a key the phone makes for it and a hash of the relay's challenge, the Mac's id and its Let's Encrypt account; Apple answers a certificate for that key, which the phone hands the Mac and the Mac the web relay | Apple's terms; no person, words or device name; nothing when App Attest is unsupported                                                                                                                                            |
| Text sent for summaries                                                                                                                                                                                                               | Your ChatGPT or Claude account, through Codex or Claude Code                                                                                                                                                                                | Your subscription's consumer terms                                                                                                                                                                                                |
| Audio for the speaker re-split (11 Nov 2026), once and only with the owner's OK; a one-off step since removed, so no code sends audio to Modal now                                                                                    | Modal's GPUs, in a container's memory for its call                                                                                                                                                                                          | Kept nowhere: no Volume, logs print counts only                                                                                                                                                                                   |

A call Life hears on the Mac or PC (`voice.listensToCalls`, off until the owner turns it on) holds everyone on the call, who
are not told. It waits in Life's machine folder until the server has it, then sits in the archive and `audio/pages/`
like any recording, under the same transcription settings. Life's token can store pages for a `computer:` source and no
other ([what leaves the Mac](../../SECURITY.md#what-leaves-the-mac)).

The phone reads sleep and workouts from Apple Health
only after the Settings permission request. It writes nothing to Health. Measurements go to the paired server,
where the device token writes `/apple-health` and Life's scoped `life` token reads `GET /apple-health` only when its Apple Health source is enabled; reader and corrections tokens cannot read them.

## Where secrets live

- **The iPhone:** its device token in the Keychain, this device only (`AfterFirstUnlockThisDeviceOnly`); the server's
  address in the app's defaults. Only the verified phone can use `reconnect_messaging_network`. See [bridge sign-in](../use/bridges.md).
- **The Mac** keeps the voice tokens in
  `~/Library/Application Support/Life/voice-quiet/secrets.json` (mode 0600 in a 0700 folder).
  Life's helper mints the tokens and writes this file. On Mac, Codex uses the private Life memory home for linked ChatGPT accounts. Separate voice logins stay beside this file until explicitly linked.
  The pairing QR includes the phone's device token. Life calls the server with its scoped `lifeToken`.
- **OpenRouter** sign-in writes `OPENROUTER_API_KEY` to `LIFE_STATE_DIR/sign-in-keys.json`
  (normally `~/Library/Application Support/Life/state/sign-in-keys.json`). The host falls back to
  `OPENROUTER_API_KEY` in its environment. It passes the key to the voice server only for an explicitly
  authorized cloud mode. Switch transcription to Local to stop cloud speech. Revoke the key in OpenRouter
  to disable it for every use, including other Life features that share it.
- **Other server keys** such as Resend and the developer install's APNs key live in
  `~/Library/Application Support/Life/voice/server.env` (mode 0600). Life refuses to start the server
  if others can read it. Other installs send pushes through Life's push relay.
- **The server** stores only the sha256 of each token, and tokens never go on a command line.
- **A development checkout** keeps its secrets in gitignored `.env` files.

## Threat model

**Tokens.** Every route except /health, and the OAuth pages needs a bearer token;
the server compares its hash.

- The **device token** (the phone's) opens every route: reading the whole archive, editing it, and changing the
  processing switches. Whoever holds it is the owner, as far as the server knows. Mint a new one
  (`bun run --cwd apps/voice-server mint-token`) and re-pair the phone to rotate it.
- The **Life token** (`LIFE_TOKEN_HASH`, minted into `secrets.json` by `apps/server/src/host/processes/voice.ts` or `bun run --cwd apps/voice-server mint-token life`) opens only the reads and explicit writes Life calls (`LIFE` in `app.ts`), never phone uploads, heartbeats, dictation or backups. For teaching the owner's voice from the computer it opens `GET /owner-voice`, `POST /owner-voice/candidates`, `POST /owner-voice/confirm` and `GET /owner-voice/clip`: one offered clip whose range the server works out, never a block's whole audio (`GET /transcripts/{jobId}/audio`), a recorded sample (`POST /owner-voice`) or the wake seeds.
- A **reader token** opens only the reads the voice-source contract lists, and a `corrections` token also the
  owner's explicit corrections (titles, speakers, people). Both see every transcript and the location history. Life
  mints no reader token: the voice server still honours a `corrections` token hash if one is set by hand
  (`CORRECTIONS_TOKEN_HASH`, `bun run --cwd apps/voice-server mint-token corrections`).

**Network exposure.** The server listens on 127.0.0.1 only.

- **Through your own domain** (a Cloudflare tunnel), the server is on the public internet behind its tokens. Add
  Cloudflare Access in front if you can.
- **Through Life's origin** (`/voice/…`), Life's server forwards each request to it as it came, so it is as public as
  Life's connector, behind its own tokens; its map page is not reachable there. The phone reaches that origin over
  the Mac link when its pairing link names the Mac's key (iroh, encrypted end to end; Kit's `MacLink`).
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

**Dictation.** When the owner dictates to the computer, the recorder hears it, and it is transcribed under the same
settings as other speech, cloud speech included when enabled (the owner's decision of 22 Dec 2026). Ranges stored
before then stay out of every block, their words hidden.

The iPhone and the Android app exclude the padded times of phone dictation from pendant speech. Omi has no clock anchors, so Life
uses the time it places on live and stored audio. If that time is wrong, the pendant's copy of dictated words
can be transcribed under the same settings as other speech, including cloud speech when enabled.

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
