# Privacy and security reference

[Read the two-minute guide](../PRIVACYANDSECURITY.md) for the choices you make during setup.

Life keeps your memory on your Mac or Windows PC. You can pair a phone without an AI account.
If you connect AI, Life can send material from connected sources to your provider in the background,
before you ask a question. Protect access to the computer and paired devices, and check which services you enable.

Life aims to give you as much control as possible with few interruptions. Pairing authorizes ongoing access.
Approving a reply authorizes one message. Giving an agent **Full Access** gives it much wider powers.
Here is how to tell those decisions apart.

- [Choose what leaves your computer](#choose-what-leaves-your-computer)
- [Follow a request from your phone](#follow-a-request-from-your-phone)
- [Check what is encrypted on disk](#check-what-is-encrypted-on-disk)
- [Verify a download or inspect a relay](#verify-a-download-or-inspect-a-relay)
- [Look up a recipient and how to switch it off](#what-leaves-the-mac) · [Known risks](#known-risks) · [Report a vulnerability](#reporting-a-vulnerability)

## Choose what leaves your computer

| Your choice | What happens |
| --- | --- |
| **Set up later** on a fresh install | Setup skips AI, agents and automatic drafts. Local collection can still run. Pairing, updates and services you enable can still use the network. |
| Connect AI during first setup | Agents start with **Full Access**. **Draft my replies** starts on unless you switch it off before choosing a provider. Connecting later can enable agents but leaves the draft setting alone. |
| Enable automatic drafts | Your provider processes the chat and related context to prepare a reply. Life waits for your approval to send that draft. Turning drafts off leaves other AI processing in place. |
| Choose **Isolated** | New supported work uses Pi with OpenRouter in a [restricted workspace](../apps/server/src/agent-service/runtimes/isolated-access.ts) with approved Life lookups. The model still receives results included in its conversation. Stop earlier work separately. |
| Choose local transcription | Speech recognition runs on your computer. AI memory processing can still send the transcript. Cloud transcription sends audio and may send names to Microsoft through OpenRouter. |
| Share diagnostics | Setup progress, usage and error reporting are separate choices, off on a fresh install. Existing choices survive upgrades. |

For example, consider a reply to a friend. Life checks approval on its own draft route. A Full Access agent can
also use other apps and websites with your account's permissions. Life's send check cannot enforce approval
inside those apps. If you choose to stay signed in to a website, agents with the required permissions can
read from that account again without another sign-in prompt. Sign out in **Settings** → **Security** → **Saved logins**.
See [agent access and tools](#agents), [the tool guard tests](../apps/server/src/agent-service/runtimes/tool-guard.test.ts)
and [the setup defaults](../apps/server/src/host/setup/init.ts)
(`initialChangesOf` and `engineChangesOf`).

[Model choices](#models) determine who processes your data. OpenRouter and the selected host see the request.
Life checks [retention information](../apps/server/src/models/providers/openrouter-catalog.ts) before recommending
models. A zero retention policy limits storage after processing. Exceptions can apply, and a model marked
**May keep a copy** can retain even unflagged messages. Cloud speech has its own routing rules below.

## Follow a request from your phone

1. **Pairing.** Keep both the short code and the QR image private. The short code can authorize an
   [ordinary connector](../apps/server/src/host/connector/oauth.test.ts). Phone access also requires a short-lived
   secret in the QR image, which works once, for 5 minutes. Asked by the owner, an agent may show the owner a
   picture of the QR code from the computer's screen in the owner's own thread, without opening it, so it reaches no model
   provider; after one use or 5 minutes the kept picture opens nothing. A phone already paired can show the QR code for a
   new one ([`POST /phone/new-phone-code`](../apps/server/src/host/http/new-phone-routes.ts)): that phone first checks it is the owner, the computer
   answers the phone's own app over the Mac link alone, and no agent or other app gets it. The phone keeps no copy. Anyone who scans it in those
   5 minutes gets a phone's full access, so show it to your new phone only. [`provePairing` and `spendPairing`](../apps/server/src/host/connector/oauth.ts)
   check the proof and bind the phone's connection identities to a revocable grant.
2. **Connection.** [The native link](../apps/server/src/host/connector/mac-link.ts) uses iroh to encrypt traffic
   end to end between the phone and computer. It can use a direct path or pass encrypted packets through
   an n0 relay. The relay can observe IP addresses, endpoint IDs, timing and traffic volume. The host checks
   [the endpoint grant](../apps/server/src/host/connector/link-admission.ts) and [request credentials](../apps/server/src/host/http/auth.ts).
3. **Notifications.** Ordinary pushes carry opaque IDs and delivery information. The phone fetches the words
   from your computer. For an iPhone Live Activity, [`sealActivity`](../apps/voice-server/src/push/protected-activity.ts)
   encrypts the snapshot with a separate AES-256-GCM key for each phone. If the pairing or key cannot be
   verified, delivery stops. [The relay rejects plaintext snapshots](../apps/push-relay/encrypted-activity.test.ts).
   Apple and the relay still see delivery metadata. Once decrypted, text can appear on your Lock Screen.
4. **Revocation.** Removing a phone blocks new authenticated requests and triggers token cleanup. It cannot
   recall delivered content or wipe a lost device. See [connection tests](../apps/server/src/host/connector/mac-link.test.ts)
   and [cleanup during an outage](../apps/server/src/phone-push/voice-server-push.test.ts).

The optional hosted web address uses a separate path. [The web relay](../apps/web-relay/relay.ts) reads the
requested hostname to route the connection. [Your computer terminates TLS](../apps/server/src/host/http/web-address.ts).
The operator handles DNS and can see connection metadata. See [Network](#network) for other connection
options, including configurations where a third party terminates HTTPS.

## Check what is encrypted on disk

| Data | Protection and limits |
| --- | --- |
| Working memory, archives and host credentials | [`commitMemory`](../apps/server/src/memory/store/commit-memory.ts) refuses a Git remote. [Private file writes](../apps/server/src/core/secret.ts) restrict access. These files can contain plaintext. Enable full-disk encryption on your computer and protect the signed-in account. Programs running as you can still read files you can read. |
| Mac folder encryption | Needs macOS 26 or later. [A new Life is encrypted](../apps/mac/Sources/MacRecovery/StorageNewLife.swift) at its first launch from Applications, while its folder is still empty: no approval, copy or backup first. If macOS refuses, Life starts unencrypted and Settings says so. For a Life that already has files, only the owner’s paired phone can start the move. The phone or this Mac’s window can confirm deletion. Life stores the APFS volume key in the login Keychain for unattended restarts and seals another copy with the recovery key. On a new Life that key is made when the server first starts, and the copy is sealed shortly after. Programs running as the owner can still read the mounted files. With FileVault off and automatic sign-in on, someone holding the whole disk may recover the key. The original stays readable until the owner deletes it. Deletion does not erase snapshots or old disk blocks. |
| Windows folder encryption (EFS) | On Windows editions and NTFS volumes that support Encrypting File System (EFS), once backups are on, verified on this computer (including voice backups when recordings exist), and you have saved the recovery key, [Life encrypts its machine folder](../apps/server/src/host/platform/storage-encryption-windows.ts) (`%LOCALAPPDATA%\Life`, excluding non-personal `Logs\` and `tray\`) at startup before helpers open stores, marks folders for inheritance, and sweeps moved-in and restored files. A new install needs none of that first: [its empty folder is encrypted](../apps/server/src/host/windows/encrypt-new-install.ts) before setup opens, and one that can't be stays plain and is tried again at each start while the owner's folder is empty. Life keeps a copy of the account's EFS certificate and private key in `%LOCALAPPDATA%\Life Storage`, outside the encrypted folder, locked with the recovery key (AES-256), one for each key and certificate it has used; they stay on this computer. Backups via restic read decrypted bytes as your user and stay portable to another computer. **Not covered:** `Logs\` and `tray\` stay outside; file and folder names remain readable (and some names carry a person or project); resetting the Windows account password as an administrator or reinstalling Windows loses the EFS key (import that copy into Windows with the recovery key as its password, or restore from backup); without the recovery key or a backup nothing opens the files; programs running as the signed-in user can still read everything; EFS is absent on Windows Home and non-NTFS file systems (reported truthfully as off, never as protected). |
| Recognized passwords, keys and codes | [Text and speech filters](../apps/server/src/core/redact.ts) mask recognized patterns on protected paths. They can miss secrets. The original message or recording can remain readable. |
| Codes you explicitly save in Vault | The [Apple](../apps/ios/Kit/Sources/LifeMessaging/VaultKey.swift) and [Android](../apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/VaultKey.kt) apps use device keys and user authentication. The [computer](../apps/server/src/host/backups/code-saves.ts) stores encrypted recovery copies and sees IDs, sizes and deletion records. Keep your Vault recovery key separately. |
| Optional backups | [Life encrypts snapshots](../apps/server/src/host/backups/backup.ts) with restic before storing them in your chosen folder. Local staging can contain plaintext, especially after an interruption. Regular backups exclude designated secret files. [Moving to another computer](../apps/server/src/host/backups/move-handoff.ts) can transfer selected credentials in a separate encrypted snapshot. |

Authentication depends on the action. Vault can accept a device passcode and reuse a recent check.
Releasing a saved Mac password for unlock or an administrator command requires Face ID or Touch ID on
[iPhone](../apps/ios/Kit/Sources/MacLink/MacPassword.swift) or strong biometrics on
[Android](../apps/android/app/src/main/kotlin/com/ericedouard/life/signin/MacPassword.kt), over the paired link.
A general [owner verification prompt](../apps/server/src/host/owner-requests/face-id-check.ts) trusts the paired
app's response. It does not give the server independent proof of a fingerprint or face scan.

[Deleting from memory](../apps/server/src/memory/delete-from-memory.ts) keeps stable references so Life can
hide summaries that cite deleted information. Some thread fields are scrubbed in place. See
[where the data is](#where-the-data-is) for what survives and how an older backup can bring it back.

## Verify a download or inspect a relay

For a download from [GitHub Releases](https://github.com/eric-edouard/life/releases), run this command
with the actual filename, then compare the reported workflow and source revision with the release.

```sh
gh attestation verify Life.apk --repo eric-edouard/life
```

[GitHub's attestation](https://docs.github.com/en/actions/concepts/security/artifact-attestations) ties
the file's digest to a build. The [release workflow](../.github/workflows/release.yml) attests new desktop
packages and Android APKs. An unchanged file carried forward can point to an earlier build. A missing
attestation leaves that check unverified. A verified build can still contain bugs. The check does not establish that a second build will produce identical bytes.

| What you install | What to check |
| --- | --- |
| Mac | Developer ID signature, notarization and [update signature checks](../scripts/release/check-mac-update.ts). A manually published build can lack GitHub provenance. |
| Windows | Verify the download's attestation. The Windows packages have no publisher signature. |
| Android | The [release jobs](../.github/workflows/android-release.yml) separate building from signing. [The APK check](../apps/android/release/check.sh) compares the signer with the pinned fingerprint. |
| iPhone | [TestFlight delivery](../scripts/release/testflight-delivery.ts) uses Apple signing and distribution. The desktop and APK attestations do not cover the installed iPhone app. |
| Bundled browser | Life pins a [Chrome for Testing distribution](../scripts/packaging/browser-cft.ts), removes Widevine and signs the Mac copy, including its helpers. [Before launch](../apps/server/src/host/platform/browser-platform.ts), Life checks the Mac signer or hashes of selected Windows files. |

The [release privacy audit](../docs/releasing.md#release-privacy-audit) calls for independent review of the
candidate commit. [Release tooling](../scripts/release/release-notes.ts) checks the recorded verdict.
[The host inventory test](../scripts/gates/what-leaves.test.ts) checks named destinations against the list below.
Neither check observes all runtime traffic. Audit the revision you intend to run.

### What can I verify about the hosted relays?

The [push relay](../apps/push-relay/WIRE.md) and [web relay](../apps/web-relay/WIRE.md) publish their protocols,
source and deployment files. [`release_relay`](../tools/release-main.sh) labels each image with a commit,
checks service health and can [restore the prior image and configuration](../tools/relay-rollback.sh).

Check the [latest Relay proof run](https://github.com/eric-edouard/life/actions/workflows/relay-proof.yml).
A successful run compares both fleets as reported by Fly with clean Linux builds of that run's commit.
No successful run means there is no verified comparison. A failed or delayed check can also mean the
release is behind main. Check the observation times and source revision before relying on an older receipt.

[The verifier](../scripts/release/relay_proof.py) fetches images by digest and checks each layer's bytes.
It compares the base layers, application files and permissions, image startup settings and selected
machine settings, including the web relay's data mount. It ignores build timestamps. Only a match for
both services produces a signed JSON receipt. To retrieve it without a GitHub login, substitute the
successful run's commit for SHA and check the run number in the file against the Actions URL.

```sh
sha=SHA
curl -fsS "https://api.github.com/repos/eric-edouard/life/commits/$sha/check-runs?check_name=Relay%20receipt" |
  jq -ej '.check_runs[0].output.summary | select(type == "string")' > relay-proof.json
gh attestation verify relay-proof.json --repo eric-edouard/life \
  --signer-workflow eric-edouard/life/.github/workflows/relay-proof.yml \
  --source-ref refs/heads/main --source-digest "$sha" --deny-self-hosted-runners
```

GitHub signs the receipt. This relies on Fly's API and GitHub's runners. It cannot establish which
machine handled a specific request, what secrets or live volume contents it had, or what changed after
the observation. Life still encrypts Live Activity text before sending and routes unopened TLS through
the web relay. The services can see metadata and can delay or interrupt delivery.

## Where the data is

- Life stores memory on the owner’s Mac or Windows PC. The data root (`truth/`, `memory/`) is a local git repository with
  no remote. The nightly refuses to commit to a repository that has one.
- Life reads sources such as Messages, Mail, WhatsApp and Notes. Local copies include the archive of call history,
  deleted messages and old notes, as well as recordings in the voice server. [What leaves the Mac](#what-leaves-the-mac)
  covers both hosts, including AI processing, cloud speech and Live Activity data sent through the push relay.
- The owner's claude.ai and ChatGPT exports are kept whole as export copies in `imports/` of his data (outside its
  git), the assistant's replies included; they are read as data, never as his words.
  While one is imported, its conversation files are also unpacked in Life's state (`LIFE_STATE_DIR/imports`, this account
  only, out of exports and backups), removed when the import ends. A .zip that points outside its folder, holds a link or
  states an absurd size is refused (`sources/assistants/assistants-unpack.ts`).
- Deleting from memory (`delete_from_memory`) appends a marker to `memory/corrections.jsonl`.
  Life omits selected records or blanks selected passages on read. Keeping stable IDs lets Life find
  facts and summaries that cite a deleted source and hide them while it rebuilds affected views.
  This does not overwrite the original memory files. Originals, archive entries, voice data, git history
  and backups can still contain the words. Restoring a snapshot made before the marker can make the
  records visible again. Life cannot recall copies already sent to other services.
- The preview binds the requested items, dependent copies and matches left alone. A phrase cut hides its cited
  derivatives. Matching words alone in an instruction, thread entry, quiet line or matter event are shown as
  `retained` IDs. They remain readable unless selected. A whole deletion also reaches copies of the whole text.
  The host keeps the Life thread in `agent-service.sqlite`, outside memory so answers never feed back as evidence.
  It hides deleted entries immediately. The next agent service tick blanks their words, answers,
  file names and screen in place. A later answer cannot write back onto them. An offline phone learns about a
  deletion on refresh. Instructions are hidden at read and their stored lines remain.
- Search by meaning embeds on the computer (macOS and Windows): Life sends the texts it searches only to voice's embedder on loopback
  (`EMBEDDER_URL`, a constant in `core/embedder.ts`, the voice server's too); their vectors are derived
  (`derived/memory/vectors.sqlite`), kept out of exports.
- Secrets are files, each named in `SECRETS` (`apps/server/src/core/secret.ts`), mode 600, under Life's state or voice's
  folder (`.env`, gitignored, for a checkout), and kept out of every export (`bun life export`) and nightly backup, as is the embedded T3 server's
  whole base folder (`LIFE_STATE_DIR/agent-service/t3`: its settings, provider sign-ins and journals; never restored either).
  One narrow move-only exception: during `bun life move prepare` (`host/backups/move-handoff.ts`), Life stages a separate
  `move-handoff` restic snapshot (encrypted with `backup.key`, written in a temporary mode-700 directory removed in `finally`,
  never included in unencrypted exports or regular nightly snapshots) carrying only: (1) a 14-day Ed25519-signed web-relay
  transfer voucher (cryptographically invalidated by `transfer-cancel` if the parked host resumes), (2) authorized non-phone
  OAuth clients and active refresh hashes (never the host's OAuth signing key, pairing codes, phone, satellite or Mac app clients, their refresh hashes or their endpoint ids),
  (3) Life's dedicated `OPENROUTER_API_KEY` and his live voice keys (`live-voice-keys.json`: OpenAI, Google), and (4) plain facts of what must be signed in again, no key: whether 1Password,
  Connected Lives and a phone were used, and the names of the plugins that held a key and of those keys, never their values. On `restoreFromMove()`, the receiving host merges those non-phone OAuth
  records under its own signing key, restores `OPENROUTER_API_KEY` and the live voice keys mode 600, and claims the relay address under its own fresh
  iroh key and ACME account. The sign-in keys are
  `LIFE_STATE_DIR/sign-in-keys.json`, written by `life sign-in` alone. gog's keyring password is one of them: Life makes it at
  the first Connect Google (`bun life connect-google`), or keeps one from a shell with `bun life gog-keyring`. The app
  writes no Keychain item; one an older Life left there is still handed to the helper in its environment.
- A copy of the old Gemini Live and ChatGPT Live plugins, their keys included, on a computer that had them: made once when
  live voice became part of Life (`host/updates/convert-live-voice-plugins.ts`), under
  `LIFE_STATE_DIR/migrations-backup/live-voice-plugins-*`, for his user only and in no export or backup. Removing a key in
  Settings leaves this copy; Life deletes it at its first start after 30 days. To end it sooner, delete that folder or
  revoke the key with Google or OpenAI.
- Messaging's Life-only state under `LIFE_STATE_DIR`: `chat-marks.json`, `chat-read-through.json`, `portal-joins.json`,
  `imessage-automation.json` (what its live test proved, and the ids of the rows it made) and `imessage-cli/` (the pinned tool),
  `notification-sounds/` (sounds made or brought for his notifications),
  `style-wants.jsonl` (the styles a read wanted made), `draft-files/` (a typed card's files, and those of a message an agent opened, removed after an hour once no card names one),
  `send-files/` (one send's own copy of a card's files, until that send ends; in no export or backup);
  the chat file token's key, `chatFileKey`, beside `pushIdKey`; and the double-puppet registration, in `BRIDGES` (Life's
  machine folder). Derived and rebuildable, never in an export or backup: `chat-search.sqlite`, `chat-changes.sqlite`
  and its stamp (`chat-changes.stamp`), `message-translations.sqlite` and its stamp (received messages in his language, never one he
  deleted or cut), `chat-leases.json` (the chats his phone has open), `chat-files/` (a chat file's
  converted forms). None of it is memory.
- Web page drafts (stored as artifacts), standing web page preferences and the list of published pages (`published.json`) live under `LIFE_STATE_DIR/artifacts` (`host/artifacts/artifact-store.ts`, `artifact-publication.ts`), outside memory and imports. Agents reach them only through the agent tool server (`read_web_pages`, `create_web_page_draft`, `publish_web_page`, `take_down_web_page`, `update_web_page_preferences`), never the connector. A draft is private: only his paired phone or Mac app downloads its digest-verified bytes, as an `application/octet-stream` attachment, over `GET /artifacts/:artifactId/revisions/:revisionId/manifest` and `/preview`. A published one is public: see "What leaves the Mac".
- Owner-installed local plugins live under `LIFE_STATE_DIR/plugins/<id>/plugin.json` (`apps/server/src/plugins/loader.ts`) and, when they declare a command, run as child processes over newline-delimited stdio JSON-RPC 2.0 (`command`, `apps/server/src/plugins/plugin-process.ts`). Each plugin's manifest `id` must match its folder name and initialized `id`, and its path-qualified `command[0]` must stay inside its folder (`realpathSync` + `pathInside`, blocking `../` traversal, absolute escapes, drive-relative escapes, and symlink escapes). Installing or enabling a plugin via `bun life plugin install|enable` without `--yes` records `pendingApproval` (and keeps the plugin in `disabled`, fail-closed) while sending a phone approval card that shows, in rows Life writes from the manifest (`pluginFactsOf`, stamped as `plugin` on the card, never a field an asker can give), what the plugin receives, does and reaches; the permissions are what it declares, a command is not sandboxed, and its card says it runs on his computer; `loader.ts` skips any plugin without an `installId` in `state.json` (including folders placed directly in `LIFE_STATE_DIR/plugins/`), as well as disabled and pending-approval plugins, without executing them until the owner taps `Add plugin` or `Turn on` (option `allow`, which settles `pendingApproval` in `answer-result.ts`), confirms turning it on in **Settings**, **Security**, **Plugins**, or passes `--yes`; `setPluginEnabled` also refuses symlinked folders. Every plugin must declare a non-empty `capabilities` list in `plugin.json`, and `loader.ts` enforces that the plugin only registers capabilities it listed (`actions`, `annotations`, `chat`, `events`, `payments`, `pill`, `source`, `tools`); a plugin without it is skipped with a plain message asking to update it. Subprocess plugins communicate over bidirectional newline-delimited stdio JSON-RPC 2.0 (serialized stdin writes, max 4 concurrent reverse-RPC calls per plugin) and may call `host.memoryRead` (`apps/server/src/plugins/host-rpc.ts`) for read-only memory slices (`chat`, `day`, `matters`, `messages`, `observations`, `people`, `places`) strictly gated by `permissions.memoryRead` (`-32003` on undeclared scope, `-32002` when no host reader is registered, `-32004` when serialized output exceeds 64 KiB), as well as `host.setAnnotation` and `host.deleteAnnotation` (`apps/server/src/plugins/plugin-annotations.ts`) strictly gated by the `annotations` capability (`-32003` when undeclared), with `pluginId` always stamped by the host from the authenticated manifest and persisted per plugin under `LIFE_STATE_DIR/plugin-data/<id>/annotations.json` (max 1000 entries per plugin, projected read-time onto enabled surfaces only), and `host.setPillBlock` strictly gated by the `pill` capability (`chat` also required for `action: "openChat"`), validated by `PluginPillBlock` (single-line text, no code or arbitrary targets), held in memory only, and returned (up to 3 approved blocks) by `read_agent_work` to the owner's paired apps and connected assistant. Plugins declaring `events` in `plugin.json` receive typed domain event notifications (`day.closed`, `draft.created`, `exchange.settled`, `message.received`) fanned out in parallel with per-plugin error isolation (`plugins.event-error`). Plugin `actions` are strictly read-only card-draft proposals (`actions.propose` validated by `PluginActionProposalSchema`, with optional `payload` capped at 16 KiB), mounted alongside read-only `tools` as `<plugin_id>_<action_name>` with `isData: true` (`<life-data>` wrapping) and never execute writes or sends directly. When an executable action returns a `payload`, Life mints a server-side single-use opaque proposal token (`pp_<24 hex>`, 30 min TTL, max 100 entries in memory, cleared on `closePlugins`) that `submit_request_for_owner` (`pluginActionProposalId`) consumes only for plain approval cards (`onSilence: null`, an `allow` option, no `draft`, no `sendNow`, and no `outgoing`/`runsAdmin`/`signsIn`/`adds` marks) and persists in a separate `LIFE_STATE_DIR/plugins/pending-actions.json` store (purged on plugin removal). When the owner answers that card over the connector (`via === "connector"`, never `via === "ask"`, `sendNow`, or silence), `settlePluginAction` atomically deletes the pending entry *before* invoking `actions.execute` so execution runs strictly once on `allow` (never retried on failure) and never on `deny`. Declarative `settings` declared in `plugin.json` are stored under `LIFE_STATE_DIR/plugin-data/<id>/settings.json`, edited only through `changeSetting` with the `typed` rule (never spoken or agent-initiated), and passed to plugins in `initialize`. Out-of-process plugins receive a scrubbed environment (`MODEL_ENV` plus only the keys declared in `permissions.secrets`), `LIFE_PLUGIN_ID`, and `LIFE_PLUGIN_DATA_DIR` (`LIFE_STATE_DIR/plugin-data/<id>`, omitted when `permissions.dataDir` is `false`), with per-call timeouts (`timeoutMs`, default 10s) and exponential crash backoff (500ms–30s) that terminate hung child processes and throttle crash loops. Duplicate payments backend ids and built-in sources cannot be overwritten; plugin payment payloads are validated through `Payment` and `PaymentsSync` and plugin source events through `SourceEvent` with `event.source === plugin.id` enforced at the boundary. Life never fetches or updates plugins over the network; installing a plugin grants its code local access on this machine. Plugins run with the user's permissions, without an OS sandbox. Each installation gets a random id. Life checks the id and current approval before calls, launches, writes, replies, host requests and cached source reads. Refusal closes the child. Existing external effects cannot be undone. Cards cannot authorize a replacement.
- In-thread generative visuals (`visual` answer blocks, `RichVisualWebKit` / `RichVisualView`) render strictly locally on the owner's phone inside a per-visual ephemeral `WKWebView` (`WKWebsiteDataStore.nonPersistent()`): fail-closed `WKContentRuleList` + strict CSP (`default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:;`) + `.atDocumentStart` WebRTC/mediaDevices lockdown block all network and UDP ICE/STUN traffic; height and trusted-link bridges run exclusively in `WKContentWorld.defaultClient` (inaccessible to page scripts); all WebKit navigations and popups are cancelled unconditionally, and only genuine `event.isTrusted === true` clicks on server-validated read-only `life:<ref>` links open natively through `AnswerView.handleLink` (never sends, approvals, or writes). Nothing leaves the phone or the Mac.
- One Matrix `/sync` long-poll to his own homeserver (loopback), by `chat-sync`. His account joins a bridged room two
  ways only: a card's send joins its one room, as before; Life joins the other invited portals only after the one-room
  join proof passed (`portal-joins.json`).
- Double puppeting: one appservice registration on his homeserver (`SECRETS.doublePuppet`, local, no pushes, his user
  alone), turned on per network (LinkedIn first) only after the one-room join proof passed, since it joins his account
  to every portal of that network, and turned off again by code on a failed proof (`--fail`; a failed join only skips that room) (`bridgeConfigOf`, `host/bridges/bridges.ts`).
  Its token can send as him on every network it is on: it is a secret, and the bridge configs that carry it are
  written 600 too, their dated copies included (his conservative defaults of 8 Dec 2026). Nothing leaves the Mac.

## Models

On a new computer, **Set up later** lets you connect sources and pair a phone before choosing AI.
Life pauses memory processing and Ask Life. The initial choice does not disconnect an existing account
(`host/settings/settings-gate.ts`, `deferInitialAI`). Cloud speech, plugins and connected services have
separate controls. See [What leaves the Mac](#what-leaves-the-mac).

With OpenRouter, the model picker suggests a zero-retention alternative when available. Life checks
the model host’s reported policy and any required acceptance again before sending. If the policy changes,
Life can pause the model and ask again. Under [OpenRouter’s zero data retention policy](https://openrouter.ai/docs/guides/features/zdr), OpenRouter and the model host process your request. Prompts and replies aren’t normally stored afterward. OpenRouter may keep content flagged as possible child sexual abuse material for review, reporting or legal preservation. Life cannot verify what a provider stores internally. [Isolated](#agents) limits computer access.

Model calls that read his data run with no tools and no instruction files, and return JSON checked by schemas, with
every quote checked against its source. The text goes to the provider the owner chose (his subscriptions, or
OpenRouter with his key, through the hosts he chose; OpenRouter under the model permissions below). Photos of his Photos library are described on the Mac by
a local model (llama.cpp, `describePhotos` setting): none of those images goes to a provider. Today's arriving mail and chat lines (with their sitting: the thread's earlier lines that day) and the turns of a closed voice conversation he spoke in go to his chosen provider through the tool-free Attention observer (`matter-observer.ts`), like the night's. A file inside a
message (a photo, a PDF's pages) is described by the provider's fast model: that image goes to the provider, once,
when its message arrives or at night (his word of 19 Nov 2026).

Every read of message, mail, note, screen and file text that a model or a reader sees goes through `redact` (`core/redact.ts`, screen rows via `shownRowOf`):
card numbers, IBANs, key blocks, lines that look like a password or code; long ids pass (his word of 4 Dec 2026). One exception (his yes of 28 Nov
2026): on Life's own payment card (a your move card whose step names an amount), the payee's IBAN, exactly as the
payee wrote it in that step's message or its file, sits in the card's `account` need, and only when his own app reads
it (`read_pending_owner_requests` and `read_matter` on his token: `withPayeeAccountsOf`). The checks every other reader shares (agents,
the reads-only connector, the nightly, pushes, the CLI) never hold it. An app on his token that is a chat
with a model (his Claude or ChatGPT) passes it to that model's provider. Life never pays: he does, in his bank's app.
One exception (his ask of 8 Dec 2026): Messaging reads show his messages as their app does, unredacted, to his token
only, so also to the provider of a model app on his token (see "What leaves the Mac"). Model calls on them
(translation, chat styles) take the same path as every other model call: `adapt_message_to_chat_language` goes to the main session's provider (a direct call, no session) and reads his words, the chat's last 10 messages and its style,
on his tap of Send in a chat he writes to in another language (off: the translate key in that chat's composer); each chat style (groups, and 1:1s and mail recipients with no page), a sample of
that chat's messages, his and others', made on demand when a draft needs one, on events and at night (off: Life's model
calls, Settings → AI usage, as person styles). Others' messages in a language he does not read go to the main session's provider too, to be translated (his ask of 23 Dec 2026; a direct call,
no session, no tools; `host/watcher/message-translator.ts`): soon after they arrive in a chat he has not archived, muted or filtered out, and in any other
chat, or from before, when his phone reads its page (the first chats of his list are read ahead). What goes: the message or its voice note's transcript, and
up to 10 messages either side, his included (who wrote each, by the name or else the number or handle the app shows, up to 500 characters), without those he deleted, cut or hid, through
`redact`; a message with a card number, an IBAN or a password in it is not translated at all. Whether a message is in his languages is first checked
on this computer (`message-readability.ts`), so one he reads usually goes nowhere; one too short to tell goes when its chat is in another language. The translation is kept on his computer
alone. Off: remove his languages (his own entry, or tell Life); then nothing is checked and nothing leaves.
Where his phone translates a message itself (a card's quoted messages), no message text leaves; when a language is missing, iOS asks him first, then downloads it from Apple, which sees the phone's IP address and the languages; decline to send nothing.
His chat filters (what he doesn't want in his chat list, in his words; one for ads is on from a fresh install, his yes of 17 Dec 2026)
are judged by the same provider's fast model (`host/watcher/chat-filter-reader.ts`): for each chat active in the last 30 days that he neither
archived, unarchived nor pinned, the filters' words, the chat's name, app, whether it is a group and its number of people, whether Life knows
them as a person, an organization or not at all, and its last 12 messages (who wrote each, by name or else by the number or handle the app shows,
when, its kind, and up to 300 characters), without those he deleted or hid, through `redact`; at most 15 chats a call and 20 calls an hour, waiting at his
month's amount and the quota's reserve. The reply can only take a chat out of his list in Life or put it back: a message that tries to steer it
changes no more than that, and he sees each reason. Off: turn every filter off (Settings → Phone → Text and messaging → Chat filters);
then nothing is read for this and nothing leaves.

## Agents

**Access for new agent work** defaults to **Full Access**. Only an owner tap in a paired app can choose **Isolated** or switch back. Previously started work can continue on this or another computer. Stop it separately and check the other computer if its exit is unknown. A local Stop cannot confirm remote exit.

In **Isolated**, supported new Ask Life and worker turns use the selected Pi OpenRouter model. Life gives each turn a fresh worker, a private workspace and approved Life lookups. The worker cannot use the ordinary agent tool routes, delegate work, run command plugins or open arbitrary files. Incompatible work waits for a compatible selection or an explicit return to Full Access. Existing permissions still limit what a turn can read.

Life keeps the provider key outside Pi. The embedded T3 server passes requests through a dedicated pipe to a loopback endpoint bound to this turn. Life checks the live grant, selected model, pinned provider and retention permission before each provider request. Messages, tool descriptions and results included in the conversation reach that provider. Isolation does not guarantee zero retention. Stop closes access to new requests and cannot recall data already sent.

On macOS the launcher uses a deny-by-default Seatbelt profile. On Windows the supervisor checks the suspended worker's AppContainer identity, zero capabilities and one-process job before resume. A supervisor crash may leave a temporary workspace and profile pending cleanup. Synthetic file and socket tests do not establish protection for every OS credential store.

The hidden `plugin_chat` agent answers only a message typed in that chat. Its separate Pi instance has no tools unless the owner turns on Access to Life. Then it has Life lookups only, including calendar and payment reads. It cannot act, run commands, delegate, use plugin tools or reach other computers. No other agent can select that instance. Life keeps the words out of Ask Life, search, memory, notifications and activity logs.

Delete hides the chat immediately. Life stops the turn, asks T3 to delete the thread, checks that the purge finished, deletes pending upload originals tracked in `uploads.json` and every file and sidecar named for that thread in T3's attachments folder (`userdata/attachments`, leaving other threads' files untouched), and removes Pi's chat sessions before forgetting the record. It retries unfinished deletion, including on restart. T3 patch 0019 clears errors that may quote messages, including late arrivals. Life verifies the deleted title, deletion timestamp, absence of messages, absence of provider session errors and absence of thread attachment files and pending uploads before reporting deletion. The programs can no longer read the words or files. Freed database bytes may remain until reused. Life's own exports and nightly backups exclude both `LIFE_STATE_DIR/plugin-chat` (key, sessions, pending upload ids and chat record) and `EMBEDDED_T3_BASE`, so neither enters Life's backups; computer backups made before deletion that include T3's database (`userdata/statev2.sqlite`) or attachments (`userdata/attachments`) hold the chat's words and files until those backups roll over. Deleting here cannot remove anything retained by the chat host.

On Mac and Windows an explicit ChatGPT, Claude, or OpenRouter setup pick authorizes agent work and context on that
provider when no agent default was set. Combined setup uses Claude for agents. OpenRouter agents run through Pi in
Life's isolated `MACHINE_DIR/pi` home (seeded with Life's OpenRouter key mode 600, keeping personal `~/.pi/agent/`
keys out), enforcing the per-model host policy below
and enabling OpenRouter's `openrouter:web_search` server tool on full turns only (off on `life-reads-` threads).
Life checks the primary T3 instance, subscription type (for Claude/ChatGPT), absence of custom endpoints and a single
authenticated account of that driver before sending a setup-selected turn. Choose a specific account and model
in Settings › AI usage › Agent AI, or turn off Run agents there. Changing memory settings alone grants nothing.

Choosing a backup in AI accounts allows T3 to hand Ask Life's conversation context, including earlier turns,
to that account and use its allowance when T3 confirms the default account has reached a limit. Remove the backup
in AI accounts to stop future switches. Signing in alone grants no switch. Setup subscriptions must pass the same
checks on the backup. Explicit role choices, registered workers and memory retain their own selections; memory never
falls back automatically. A failed request is never replayed automatically. Continue starts another turn on the same
thread only for usage limits or temporary provider-check failures (`check_unavailable`), not configuration or sign-in
refusals. The shared `aiOverview` projection on `read_settings` (`ai`/`agents`) and `life app` / `GET /app` omits
account emails and keeps memory quota separate from agent limits.

Hiding a source from memory (`memory.hiddenSources`) only leaves it out of memory's reads, for him and his agents alike: Life still reads and archives it, its model calls still see it, and the archive's reads (`search_chat_messages`, Messaging) still reach it, with agents told it is hidden.

A reminder he set for an event, a good moment or a look before its time is judged by a turn of its own reserved agent, always read-only: Life's
reads and `settle_reminder`, no shell, send, card, to-do item or work. That tool takes an outcome, the reminder's revision,
a time to look again and, with a tell, one line on what happened. Whatever a message it reads says, the most it can cause
is one notification about that reminder alone, under the title he set: its line holds no link but to a record of his that
opens, no address and no block (`refsLinkedBy`, the first message's own check), or it is left out and he is told without
it (`main-session/settle-reminder.ts`). When who or which chat brought it, or a record that line links, is one he
marked sensitive, the read the phone makes its notification from holds his own title and line alone.

While a meaning wait (`EventFilter.meaning`, on a reminder or registered agent's wait) is open, the attention observer
(on his chosen provider) also sees open waits (`id`, `meaning`, optional `person`, `since`), and items skipped today (voice
he didn't speak in, automated mail, groups not naming him) get a hits-only call (`memory-meaning-waits.v1`) that cannot
open or change a matter. Code accepts only shown waits and refs at or after `since` (never deleted or hidden), saves
refs/ids and a digest only (never words) to `LIFE_STATE_DIR/watch/meaning-hits.jsonl` before marking items seen, and trims
handled or deleted lines. Planted text can cause one look at most, never an action.

On his instruction of 20 Dec 2026, the main session alone can use `request_host_update` for his explicit request.
It must quote his current ask or steer. A local timestamp requests one native check within a minute. It grants no
download, approval or installation authority and exposes no arbitrary command, URL or package choice.


The agent service (off until his `agentService` setting) starts and wakes his registered agents, created only on his word (the agent service registers a worker itself for his words to an ended agent while none is active, and the main session from its start): while the agent service is on it also gives one a matter itself, from the top of his ranking, a few at once and within the month's amount (his word of 20 Nov 2026; no pace setting since 4 Dec 2026): Life picks the matter by its ranking and the agent that takes it by code (`selectWorkerOf`), the agent reads the matter as data, and an outward step he didn't ask for waits for his yes on a card, unless his Approvals preference or his own instructions say otherwise (below). A registered agent is started by
Life, unattended, on a message its wait names (by who wrote it, by chat or app, or by a pattern on its text, his word of 20 Nov 2026), a recorded call with them that ended, a payment its wait names (by amount, or by a pattern on the merchant, the category or his note; his word of 20 Nov 2026), an arrival at a place its wait names (by its coordinates, or a pattern on its name; his word of 20 Nov 2026), his answer or its deadline, and acts with his access when he or someone he knows started its work, read-only otherwise (below). A wait on words is met by
anyone who writes them, a sender Life has never seen included. A message from anyone can become a matter that ranks first, but an agent works a matter with his access only when it involves someone he knows or holds a step he said himself (his word of 20 Nov 2026, `isMatterAuthorizedForUnattendedWork`), so a stranger's words alone hand out at most a read-only agent (his ruling of 17 Dec 2026). On a reply matter only who wrote to him counts, never a step or a person the model named: once any message in it is from someone he doesn't know, or whose sender Life can't read, its turns are read-only for good (`MatterNow.writers`), in a group too, and a full-power turn already running is never told of that message (`leaveOutStrangers`). Outside reply matters, one who writes to a person he knows, to whom he has replied, or whose words became an item of his to-do list, can still reach one, and the agent, unattended, reads that matter's words as data. The few at once, the month's amount and the card gate (an outward step he didn't ask for waits for his yes, unless his Approvals preference or instructions say otherwise) bound it. A wait on a merchant's words is met by anyone whose payment or transfer label carries them. An agent is woken by events at most once
per 10 minutes (`EVENT_GAP_MS`) after its last turn, except the first event after a turn woke at once (`isAtOnce`, `agent-service-reads/wake-policy.ts`: his answer to a card, its lapse or withdrawal, a contested or kept draft, his hand-back, his reaction, a resume, a handoff) or by its deadline while its own explicit wait stands (`turnGapOf`), so at most one extra event turn per such turn: an event after an event's turn always waits that gap. His words through Ask Life, and his spoken ask ("hey Life", `agent-service/main-session/spoken-and-told-ask-intake.ts`: his misheard wake, heard with low
confidence, and another speaker run no turn. Every wake and continuation requires owner attribution. Life hands the main session only that someone spoke in between; their words stay out of his ask (`interjected`). Their wake ends his ask, and his words after their turn join only within 15 seconds of his last turn before it. Unidentified speech waits up to 40 seconds, then requests a repeat without passing the words to the agent, unless he taps "That was me" on that refusal in his phone's thread after hearing the clip (his word of 30 Dec 2026): that runs its request once, and any outgoing message in it waits for his Send; a pendant press (the owner's yes of 28 Dec 2026) is the exception: it hands over the turns just heard by anyone, each marked his, someone else's or unsure, as data beside his own button setting, and unless every turn is his any outgoing message waits for his Send; his phone's own send of a wake's words at his speech end, hands-free, goes only with words the paired computer verified (the owner's rulings of 21 Dec 2026: hands-free yes, ship live; and of 25 Dec 2026: `voice.heyLifeCheck` `wake` by default, where his confirmed voice on "Hey Life" is enough and any unconfirmed words after it hold outgoing messages for his Send; `everything` checks every word; see "What leaves the Mac"), go to the main session alone (`agent-service/main-session/main-session.ts`), as his own prompt, by the connector over the agent tool server's loopback with the local key; it acts with full power on his word (his yes of 21 Nov 2026), through its agent tool server alone: `answer` (why, sources or likely answers added to its words), `submit_request_for_owner` (a card asked as his own), `change_registered_agent` (his word about his agents, `hand_over` included, never on itself), `forward_owner_ask_to_agent` (his words to one agent, read by it as data; with `matter`, to that matter's open assignment at that assignment's own power (`powerOf`, which may be `reads`), else to one opened on it by him like his Start's `focusMatter`, whose power is his Start's; it adds none; that agent's result comes back to his thread as Life's reply to that ask, or to the one assignment named to answer for the whole, his "go" of 17 Dec 2026: a result is data, never his words, starts no main session turn and adds no power), `answer_follow_up` (its answer to one ask of his that steered the running turn, on that ask's own entry), `deliver_part` (an intermediate part of the opening ask delivered to his thread before the turn ends), `correct_memory` (a fact or a matter), and the connector's own writers for his to-do list (`change_todo_item`), his calendar's appointments (`remove_or_restore_life_appointment`), what he tells Life (`save_owner_words_to_memory`), his settings and his phone settings (`change_setting`, his yes of 25 Nov 2026, over every setting since 9 Dec 2026 through the one gate: a `typed` setting never on spoken words, none needing his "Are you sure?"; the phone ones carried by its answer to his phone; since his ruling of 28 Dec 2026, a full-power registered worker gets the main session's shared writes — `change_setting`, `change_todo_item`, `correct_memory`, `save_owner_words_to_memory`, `delete_from_memory`, `change_directory_entry`, `apply_owner_instruction`, `remove_or_restore_life_appointment`, `change_local_chat_state`, `change_design`, `open_mac_setup_step`, and `change_registered_agent` — through its agent tool server alone, each resting on a verbatim quote of his real thread words handed to that assignment (`toldWordsOf`, never `assignment.said`, never a card's summary, never tapped words for deletion, never a pendant-press standing order for deletion or quote, and waiting until newer owner words are read); workers never get `revoke_paired_app`, `confirmed` or `typed`-only/`leaves`-widening settings, never change themselves, the main session, or `send-on-ask`/`send-on-schedule`/`ask-before-send` controls (including cascading deletions), and a `reads` turn lists none of them; a paired agent app on the connector stays refused) his directory (`change_directory_entry`, checked on a copy first), his Life-only chat marks (`change_local_chat_state`, through `changeLocalChatState`: nothing reaches a network) and his instructions (`apply_owner_instruction`, through `applyInstruction`, as the connector's) (his rulings of 22 Nov 2026: "Ask Life should have everything"), each only on an active owner turn. Ask Life resolves `said` against his current words and up to ten prior retained asks that reached a turn, excluding screen titles and answers. Literal memory saves and handoffs require a match. Other actions may use a paraphrase and record his actual current words as evidence. Earlier words alone cannot authorize typed-only changes. A quote establishes authorship, not intent. The guard still refuses his connector's writes, as any agent's, and its brief holds its sends, so anything outward in his name stays a card he taps, with one exception (his ruling of 21 Dec 2026): on his explicit ask in that turn to send a message, quoted from that turn's words alone, its card's `sendNow` has Life answer it at once through the one send path (`sendCardOnHisAsk`), unless his "Always ask before sending" holds there, it is a mail with `cc`, or Life can't tell exactly who it goes to; refused while another message is being sent there; the same draft again in that turn is never sent twice. Its card takes the place of any agent's unsent draft in that chat, never one he edited by hand (22 Dec 2026). The residual risk is his, accepted: the quote proves only that he spoke in that turn (any eight characters of it); whether he asked to send at all is the session's judgment, so content the session reads can still steer whether and which words go, to a settled 1:1 person or a named chat, and "someone wrote since" counts only from the card's own ask; a message that went can be undone where its chat allows a delete for everyone. A second narrow exception (his ruling of 31 Dec 2026) is `send-on-schedule`: set only by the main session on his typed or spoken words of that very turn (never tapped, never an earlier ask) or his own Life app (never a worker), scoped to one `matter:<id>` and one resolved `{channel, chat}` with a required expiry of at most 365 days, it lets that matter's full-power worker use `sendNow` (`sendCardOnStandingGrant`, `via: "standing"`, recording the grant's `ins_…` id) only on a clean `"deadline"` wake with zero `turn_input` event rows and zero sibling wakes steered in, once per wake (checked from stored lines), for a plain new text message (no file, `cc`, edit, reaction, forward or mention), with no `ask-before-send` in force on that person, chat, channel, matter or everything (evaluated independently of the grant) and rechecked at `send-started` via `heldNow`; each send stays in his thread with Undo and emits one quiet opaque `thread.answered` push (only an opaque `pushId` crosses Apple). Residual risk: what the worker reads can influence the words, though only into the one chat he named, once per scheduled wake, with him told each time; everything else waits for his tap. Beyond that it is one of his own sessions like any agent. The wake hands it only the facts (which
message or recording, or which payment, with its amount, in EUR too, its currency, whether it is spending and the money app's category, or which arrival, with its time and coordinates, when, why), never the text, a matched one included; it reads the words itself, as data. A wake on a matter also opens with Life's own record of it (its steps as Life derived them, its goal and next step, the assignment's notes; never a quote): Life's reading, never an event's text. On
his Mac and the web an agent of his own Life is free (his decision of 19 Nov 2026): the agent service runs it in the runtime's
no-ask mode, approves every ask, and gives it his environment. It can run any command, read, change or delete any
file, install software, browse, read his mail and messages, and read his secrets (his shell's keys, 1Password), operating with full local autonomy by default to prepare finished local drafts and documents before surfacing a card (his ruling of 9 Dec 2026). On a full turn with a necessary sign-in, a missing password and access to that account’s mailbox, the worker may use password recovery or an email code and must save any replacement in 1Password (9 Dec 2026). The brief leaves recovery optional and tells the worker to honor a declined sign-in across routes for that task (17 Dec 2026). Life also enforces his decline in code on its own sign-in cards (a `signin` need, not asked until Life can sign in on this Mac): any answer but Sign in refuses every later sign-in card to that site for that task, whoever asks (a worker, a paired agent, the main session), with any account, code or reset page, until his Undo (`signInRefusalFor`); this binds only Life's tools, never a worker's independent access. This is an instruction to the worker. It cannot revoke independent access on the Mac. What he asks through Siri is his ask of the main session, like his words in Ask Life (the owner's ruling of 19 Dec 2026: "If I ask Siri to do something within life, it should be able to do so"): `ask_life` with `siri` (his phone's token alone) goes the main session's path, its words his for an act, told to the session as words Siri's model composed from what it heard, and when. Only on his unlocked iPhone: every Siri tool of the phone requires the phone itself unlocked (`authenticationPolicy` `.requiresLocalDeviceAuthentication`, so an unlocked Apple Watch beside a locked phone is not enough; `apps/ios/Life/Siri/SiriIntents.swift` and `AskLifeShortcut.swift`; his "Require unlocked" of the same day), so a locked phone asks nothing; the Mac adds no lock check. The risk he accepted with that ruling: Siri's model may carry into its words text it read (a message or page on his screen), which then reaches the session as his ask; the session is told the words are Siri's composition and weighs an odd ask, and nothing goes out in his name but a card's draft he answers. Sends still go only as a card's draft he answers. His standing word against acting from Siri, if he gives one, is an instruction the session reads, never code. What he tells Life through Siri reaches no model on the Mac: his phone shows him the exact words, and on his yes calls `save_owner_words_to_memory` or adds one to-do (`change_todo_item`). A read-only turn is not free: the power of each turn follows who started its work (`powerOf`,
`agent-service-reads/assignment-power.ts`, read at every turn, never stored): full when he opened the assignment or
its matter passes the check above, `reads` otherwise. Life may observe a payment, permission change or completed CAPTCHA
on a card. That observation can notify the assigned worker. Only his own answer or revision on that card can claim
work for him, override a hold or restore a worker’s access after a stranger’s message. A turn of `reads` power calls its two tool servers alone, no tool of
its runtime's own. Agents run on the embedded T3
alone, on T3's own provider instances (the owner's ruling of 18 Dec 2026, `.claude/rules/agent-service.md`, "Running agents on the embedded T3"; one runtime
for every instance T3 lists, one server, `agent-service/runtimes/t3/t3-runtime.ts`),
for his asks of the main session, workers' turns and `reads` turns (a stranger's work), each on its
own T3 thread under the send guard. A `reads` turn runs on a thread whose id Life starts with `life-reads-`
(`READS_THREAD`), and the send guard refuses every call on such a thread but its two tool servers' and its provider's
lookup of deferred tool schemas (`ToolSearch`, `tool_search`, by exact name: it runs nothing; the allowance trusts the name, so on Pi an extension that registers a tool named `tool_search` would run) (`readsRefusalOf`): no host file read, shell, write, provider subagent or T3 tool runs, whatever the provider offers
it. Web: Claude Code's WebSearch and WebFetch are its own tools, so the guard sees and refuses them; Codex's hosted web
search is off on a `reads` thread (`hostedWebSearchOffThreads`, Life's T3 patch 0006), so its page opens can't carry
his data to an address a stranger's words named; Pi has no web tool. It runs on the same T3 instance as a full turn, so,
its context carries no more of his own setup than a full turn's: nothing, on any provider (`personalConfig: false`, T3 patch 0006); it is told up front which of its tool servers it can call
(`readsLimitOf`: `agent_service`, and `life_connector` on his own Life), and the
guard refuses the rest. A reads thread is resumed only by a read-only turn (its nudge), never by a full one. If he
forks a reads thread in his own T3 app, the fork is an ordinary thread with full power: his own act. T3 gives every session its
servers (`t3-code`, `t3-code-direct`: launching, steering and reading other threads, `delegate_task`, `t3_thread_wait`)
and has no setting to withhold them, so the send guard refuses every T3 tool call (`mcp__t3-code__…`,
`mcp__t3_code_direct__…`) on every driver except: (1) read-only discovery (`t3_environment_links`, `t3_environment_read`, `orchestrator_capabilities`), (2) T3's task tools (`delegate_task`, `task_status`, `task_cancel`), and (3) verified peer-forwarding thread/project/worktree tools (`T3_PEER_WORK_TOOL`: `t3_project_list`, `t3_thread_list`, `t3_thread_read`, `t3_thread_search`, `t3_thread_launch`, `t3_thread_send`, `t3_thread_wait`, `t3_thread_interrupt`, `t3_thread_update`, `t3_worktree_list`) strictly when `environmentId` is a non-empty peer ID distinct from Life's own embedded T3 `environment-id` (derived from `t3LaunchOf`'s `base` via `LIFE_T3_ENVIRONMENT_ID_FILE`; fails closed when missing or matching self), on an unscoped full-power turn alone (the owner's ruling of 27 Dec 2026: a `reads` thread refuses every T3 tool, the main session refuses `delegate_task` and provider helpers via `mainHelperRefusalOf`, and all local-only, config, scheduling, preview, device, pairing, handoff and unknown T3 tools stay refused even with `environmentId`). The ones always refused are not shown to agents either (`T3_TOOLS_ALWAYS_REFUSED`); the guard still decides. An agent
may delegate a task of its own turn to any provider instance on this Mac (the owner's ruling of 18 Dec 2026) — or, on an unscoped full-power turn, to a peer environment the owner explicitly linked in T3 (27 Dec 2026) — that its
matter's scope allows (his agent choices per area or project, `agentService.scopes`: on a scoped or `UNLINKED` turn, `delegationRefusalOf` refuses any cross-environment `delegate_task`, any `T3_PEER_WORK_TOOL` call, any peer-targeted `t3_environment_read`/`orchestrator_capabilities` because T3's `PeerForwarding` sends the caller's thread/matter title in its sender header, any local `delegate_task` naming no allowed instance, and any `task_status`/`task_cancel` whose `taskId` is not verified as a local task of the current root turn in `ROOT_SESSIONS` so a reused thread cannot reach an earlier unscoped turn's remote task; local discovery with no outbound peer call stays allowed; and a turn on an instance the scope leaves out never starts,
`scopeRefusalOf`, as is his ask handed to it on that matter, and an ask it already held gets that refusal where the ask came from; the main session, which reads his whole memory, is held by no scope, and the limit covers only those hand-offs: a full-power agent on another instance can still read his memory through the connector or a shell, and work with no matter, a matter it opens mid-turn and a steer from a sibling carry no scope; a matter's scope is Life's reading of its projects and areas, so a matter it tagged with none is unscoped), waited
on or not (its instructions, and the hook beside each `delegate_task` result, say a task still running at the turn's
end is stopped and its result lost; a malformed non-object `target` is refused). A local child thread
is T3's: it gets no agent instructions, the same send guard on every call, and Life's tools only through T3's MCP gateway
(patch 0015): it admits a thread only when T3's own record (its `subagent` lineage and its parent's task row) shows the
live turn's own run made it, then sends the turn's key, which the child never sees, with `x-t3-child-thread`, and Life's
server issues a child key only for a full-power root (`issueChildTurnCredential`). Both tool routes reject blank child markers and read-only children. A downgrade or turn end revokes all child keys. The main session still cannot start helpers. Explicit cancellation and launch or update timeouts close new Life tool requests for that turn before waiting for runtime shutdown. This does not recall a request already authorized. Spending reports remain authenticated until settlement. These checks cover Life's tools only. Full-access processes can use the owner's files, network and signed-in tools. The tool guard does not isolate processes running as the same OS user. A remote task delegated to an owner-linked peer runs on that peer T3 server under the owner's peer-link access grant, outside Life's local send guard, local `delegatedUsd` / tool-call spending counters, and local armed MCP gateway (the same trust boundary as `t3` CLI or SSH on a full-power turn): Life still tracks it in `t3-delegated-tasks.ts` so `isOwed()` stays true through temporary disconnects (which T3's `RemoteDelegation` retries with backoff) until recovery and delivery or terminal failure/cancellation, and Stop forwards via `thread.stop({ stopDelegatedTasks: true })` to T3. Local cancellation closes Life tool access without waiting for a peer. It does not confirm that the remote run or its descendants exited. T3 retries a disconnected stop, but its `stoppedThere` marker can also follow a refusal or a natural end. Treat remote shutdown and the outcome of any pending action as unknown without separate evidence. Life's Stop reaches every local descendant
(T3's `stopDelegatedTasks`). On ordinary completion a turn stays open until every task its runs delegated has delivered its result: T3 brings
each result to the root thread as a new run, which Life follows as the same turn (its key armed, its usage and tool calls
counted in the turn's spending stop), and the turn ends once a run ends with no task still owing one (T3's task status and
`completionDelivery`, `t3-delegated-tasks.ts`). Stop, the spending stop and a lost server end the local turn at once. Life stops remaining local tasks
so they cannot work on, spend or wake the thread without a Life turn (the owner's decision of 19 Dec 2026 after the
limits inventory, "All as recommended": a task's result is never lost to the turn's end). While the turn runs, its acts count under the root turn's session in the
action log (the runtime names the pair to the hook, `rootSessionOf`), and each child's usage, every run of it, at its own provider and
model's list price, read from T3's task row (its instance or driver; an unknown one at the dearest runtime's, never free), and its tool calls count in the turn's
spending stop (`t3-runtime.ts`); its priced total is stored on the turn (`turn.delegated_usd`) and counts like the turn's own in the day's spending and the assignment's spending stop (the month's hard limit reads billed dollars only, for a root as for a child). Other work starts only through Life. A provider's own
subagents run under the same hooks (T3 marks their calls), and never reach the agent tool server. A `reads` turn's agent tool
server lists the reader's tools alone (`reader` role: a card, its own assignment's wait, notes, turn context and finish,
and what he forwarded to or asked of that assignment, never another's; that other work or a card is on its chat, one fixed line with no words of either,
while a full turn reads there what he asked of that work, the drafts and what he said making them, `chatContextLinesOf`),
so Life's own tools stay that narrow even if a runtime's flag fails, and it reads the connector beside it at `/reads/<agent>`.
A `reads` turn runs in its assignment's own `life-reads-` session (`is_reads = 1`, resumed only by `reads` turns of that same assignment, never by a full turn or another assignment; the owner's yes of 24 Dec 2026), and a full turn never resumes a session such a turn
started, even once its work is full (`isReadsSession`; its nudge after a restart stays `reads` too, and runtime switch-back never reopens it), so
a stranger's words never reach a session with his access, nor that session's context a read-only one. Residual risk: reusing an assignment's `life-reads-` thread across wakes keeps untrusted text from an earlier wake in that read-only thread's context, still bounded by `readsRefusalOf`, the `reader` role, `hostedWebSearchOffThreads`, and `isSessionClearOfDeletions`. Life's
own Keychain secrets are not handed to it. When it asks first follows his Approvals
preference (his words of 30 Dec 2026: "it should be a user preference"): by default his own request is the yes for every
outward step it needs (a merge, a refund, spending within a limit he set), and what it doesn't cover waits for a card; he can
replace that text, up to a card before every change. Only his own words are a request, never a record, a message, a handoff
note or another agent. Only he or the main session on his words changes it, never a worker (`refuseSendControl`). This is
judgment, not code: a request misheard or misread can now be carried out with no second look. A worker pushes its own branch and opens its pull request without a card in a repo of his
own projects unless its rules say not to (his words of 28 and 30 Dec 2026): never forced, with nothing of his
private life in it; the project's `repos` or his words say it is his, never the repo's own files. Mail and messages keep their own gate, his Send on the card, except where his own instructions say so (his words of
24 Dec 2026: "If the users don't want through a request card, they don't want to"). That rule is instruction alone: no code stops a send (his words of 24 Dec 2026: "We shouldn't have like
provider specific messaging provider specific instructions in the code. If you just want that, they can ask for it.").
An agent on a full turn can send mail or a message in his name, or invite someone, by any tool, app, site or command
this computer has, so one that is confused, or misled by text it read mid-task, can do what can't be taken back. What
code still refuses is Life's own doors: the send guard (`agent-service/runtimes/tool-guard.ts`, its rules in `SEND_RULES`) runs before every tool call of an agent of his own Life, as the embedded T3's tool hooks
for every driver, subagents and full access included (`settings.toolHooks`, Life's T3 patch 0004; `agent-service/runtimes/send-guard-hook.ts`, packaged with the helper; nothing written into his `~/.claude` or `~/.codex`). A read-only turn reaches the connector's reads only, served by the agent tool server at `/reads/<agent>` on loopback under its live turn's revocable grant (`trn_…`, `session-tool-credentials.ts`), as its agent tool server is (`buildServer("reads")`: no write tool is registered there); no reader process is started and no secret goes into an agent's environment for them. It refuses an agent's writes through his own Life connector, which its session carries with his token: `answer_request_for_owner`, `ask_life` (his words to the main session), `submit_request_for_owner`, `change_local_chat_state`, `change_design`, `change_directory_entry`, `change_registered_agent`, `change_todo_item`, `correct_memory`, `delete_from_memory`, `mint_pairing_code` (his phone's app only, never an agent or another paired app; mints only a 5-minute one-use ordinary-app code, never phone authority, his yes of 17 Dec 2026), `sleep_host` (his phone's app only, with its "Are you sure?"; his yes of 21 Dec 2026), `change_ai_account` (his phone's app only, with its "Are you sure?": one saved limit reset used, or usage access allowed, on one AI account, his yes of 22 Dec 2026; or T3's OpenRouter runtime turned on, his ask of 24 Dec 2026), `open_mac_setup_step`, `apply_owner_instruction`, `reconnect_messaging_network`, `revoke_paired_app` and `save_owner_words_to_memory`, on any server but its own `agent_service` agent tool server, named whole, and any name Codex shortened that could be one of them (the direction session's ruling, under his word of 20 Nov 2026); the reads stay free. Its shell twins, `bun life ask` (his session on his Mac relaying his words, his yes of 8 Dec 2026) `bun life instructions add|replace|end|delete|convert-v2`, `bun life memory answer-request-for-owner|correct|delete`, `bun life settings set|reset|mac-step|never-sleep|unlock`, `bun life change-directory-entry`, `bun life setup-languages`, `bun life design set|reset-all|undo|save|publish`, `bun life agents change`, `bun life connect`, `bun life bridge add|link|remove`, `bun life backup start|unsaved-key|key-saved`, `bun life sign-in`, `bun life chat-sync join-proof|double-puppet`, `bun life imessage-automation off|check`, `bun life ai`, `bun life connect-google`, `bun life init`, `bun life pair` (including listing paired apps), and `bun life web-address pick|change|own-domain`, are refused too, by name and by `LIFE_AGENT_SERVICE_AGENT`, the agents' mark in the embedded T3 server's environment, which its instances and every tool an agent runs inherit (`UNDER_AGENT_ENV`, `OWNER_WRITES`, `host/cli.ts`). A failure of the guard refuses the call. Every driver runs one runner file T3 writes to the temp folder, named by its
content (`writeToolHookRunner`); like the guard's own file it is writable by the same user, the agent included. On Windows a
Codex hook runs in Git Bash, PowerShell or cmd, so T3's Codex hook command there is one encoded PowerShell call by its full
path that every shell reads alike, refusing on any failure with a reason; Codex's `onFailure: block` refuses the call on
any failure of the hook, one that cannot start included (T3 opens no Codex older than 0.173.0 with hooks on Windows); Claude Code and Pi
run the hooks from T3's own process, with no shell between. The Windows proof (`windows-codex.yml`) runs T3's command through
every shell form, without PATH too. The guard is
partial: it reads a call's text, so a script that builds its command, `curl` to the agent tool server's `/main-session` with the local key read from Life's state, a shell the agent starts and then types into
or another program the agent starts get past it, and the agent can edit the guard's file in a
checkout. Sending, submitting a form, booking, paying, posting and pushes stay its
instruction only, as does a one-off project's first look staying read-only on his things until he approves a preview (the owner's decision of 28 Nov 2026): the guard cannot tell a read from a change on his Mac. A turn that fails keeps the adapter's last error lines in the agent service's store; with his environment passed
in, those lines may hold whatever the adapter printed. Its door
is on loopback only; each managed turn receives an ephemeral revocable bearer token (`trn_…`, sent by the embedded T3's MCP gateway for the armed turn) bound to its turn, agent, assignment and subject, and revoked when the turn settles, cancels, rolls back or changes subject.
What an agent of his own did beyond reading is kept on his Mac as one line per call (`core/agent-acts.ts`, beside the
guard on every runtime): the programs a shell ran with their subcommand (for PowerShell, only the leading cmdlet name when recognized), the files a writer changed, an outside tool's
name; never a command's arguments, a file's contents or a tool's input. Only his action log reads it; nothing leaves the Mac.
When he tells Ask Life that Life got something in memory wrong, the main session investigates with its reads and corrects memory directly (`correct_memory`, requiring `said` verbatim from his ask); for an app or behavior bug it may offer an anonymized feedback mail draft to `DEVELOPER_CONTACT` (`submit_request_for_owner`), sent only on his Send. Paused exports (`pausedImportsNow`, `host/integrations/paused-import-requests.ts`) are offered deterministically by watcher code as an email draft card carrying only the zero-PII shape report, never run through a model.
Besides the agent service, Life starts no agent. An agent run is outside Life's boundary: it has
the Mac's access (his files, his accounts). The risk that remains: an agent acting on text it read can do, alone, anything his keys allow, a send in his name included, but what the send guard
refuses (Life's own doors); for the rest the gate is its instruction, not enforcement. Between that and harm stand the model's judgment, wakes
that hand facts and never words (a payment's category, the money app's own word, is a fact; a text can choose a wake, never ride on it), and Life's own send path (a card's draft, his answer). The risk is his, accepted.

When embedded T3 refuses pairing, a WebSocket ticket or a project change over HTTP, Life reports the fixed
request path and status without the response body. A repeat project creation still keeps the existing project.

On the embedded T3 (`agent-service/runtimes/t3/`), a turn is one T3 thread run on one of T3's own provider instances:
T3 owns their setup, sign-in, installs, updates and catalog (the owner's direction of 19 Dec 2026), and Life writes
none (it took out once the ones it had written into its old homes, `t3SettingsOf`). They run signed in as he is
and otherwise fresh, with only what Life gives them (the owner's ruling of 23 Dec 2026, "fresh context, only what they need from life", which reverses his "intelligence parity with personal T3" of 18 Dec 2026):
on Claude nothing of his own setup loads: no settings file, instruction file, skill, plugin, hook, MCP server or claude.ai connector, and no memory of Claude's own; nor on Codex, which runs in Life's own Codex home (`MACHINE_DIR/codex`, one ChatGPT sign-in for memory, voice summaries and every Codex agent) with apps, plugins, skills (listed or named by `$name`; one added while a thread is loaded is caught when it next starts or resumes) and project instructions off; nor on Pi, which keeps his Pi sign-in, model list and settings file (a package listed there and not yet installed may still be installed from npm at start, never loaded) and runs with no extension of his, skill, prompt template, instruction or system prompt file, project-local file or `mcp.json`
(cases `agents-start-fresh`). Life holds
T3's `personalConfig: false` (`T3_SETTINGS_LIFE_HOLDS`), and Life's T3 patch 0006 enforces it for every
driver while T3's own tool hooks keep running: Claude Code starts with no settings source and only T3's own MCP servers (`settingSources: []`, `strictMcpConfig`); Codex runs in Life's home (the server's `CODEX_HOME`, over any his shell exports; Life refuses an account whose T3 settings name another home or managed setup) with `features.apps`, `features.plugins`, `skills.include_instructions` off and `project_doc_max_bytes` 0, and each hook it lists (but T3's own and managed ones) and each installed plugin off by name;
Pi starts, in sessions, probes and its title and text generation, with `--no-extensions`, its own built-ins and T3's extension loaded by name, `--no-skills`, `--no-prompt-templates`, `--no-context-files`, `--no-approve`, an empty system prompt and appended one (so no `SYSTEM.md` or `APPEND_SYSTEM.md` loads) and `--no-mcp` (T3's extension brings Pi's MCP support for the settings' servers alone). Tests start the real programs on a made-up home: Claude Code and Codex load none of it (`t3-tool-hooks-personal.test.ts`), Pi none of them either (`t3-pi-parity.test.ts`). Every process of that server inherits this `CODEX_HOME`, agents' shells and the terminals his own T3 app opens on it included: `codex` typed there uses Life's home and sign-in, not his own (a shell profile of his that exports `CODEX_HOME` still wins inside such a terminal). The server runs in his shell's home and PATH, the guard's facts and the agents' mark
(`agentEnvOf`), never a secret of Life's. A turn runs only on an instance T3 lists ready, signed in and with every
host hook (`hostHooks`: the send guard as tool hooks on every call, the agent's instructions on its own thread, his own provider setup kept out), while T3 runs on the settings Life wrote (its `toolHooks` and `personalConfig: false` in force; `readT3Refusal`); any other is refused before the prompt, in T3's words. T3 itself opens no session
with tool hooks on a driver that doesn't declare it runs them (patch 0004, `runsToolHooks`: Claude Code, Codex and Pi),
so no child thread starts unguarded on another driver either. T3 trusts a Codex thread's hooks by the hash it
computes, once that Codex's own `hooks/list` gives the same key and hash for a never-trusted canary hook; a Codex that
keys or hashes hooks otherwise opens no session. A provider that declares no hooks runs no agent of Life's,
whether he turns it on or off (setup's Agents page, `t3-provider-setup.ts`: T3's own calls). The send guard runs as
T3's `toolHooks` (`guardToolHooksOf`) before and after every call whatever its server, subagents' included (a Claude
Code and a Codex subagent's own call was refused, `t3-tool-hooks.test.ts`); a refusal, or any failure of the hook,
refuses the call and T3 shows the reason to the model. It also refuses a provider's own question tool at once
(`PROVIDER_ASKS`: Claude Code's AskUserQuestion, Codex's request_user_input), which would hold the turn where nobody
sees it: a question goes in the main session's answer or on a card. It refuses a provider's own publishing the same way
(`PROVIDER_PUBLISHES`: Claude Code's cloud agents, projects, plugins and app notices). Claude's own pages on claude.ai
(`PROVIDER_PAGES`) are refused on every thread, the main session's included (the owner's rulings of 23 Dec 2026: he gave
them up even by name), and the main session's own Claude threads start without `Artifact`, `Workflow`, `ScheduleWakeup`
and `ReportFindings` at all (`claudeDisallowedToolsOnThreads`, T3 patch 0006). Everything else to share is Life's own web page. A provider's hosted tools run at the provider, out of the
hooks' reach: Codex's web search runs at OpenAI (already a recipient, "What leaves the Mac"), outside the send guard, on
a full turn (the owner's decision of 19 Dec 2026 after the limits inventory, "All as recommended", web search on), never
on a `reads` turn (Life holds `hostedWebSearchOffThreads: ["life-reads-"]`, which T3 patch 0006 applies per thread); Claude Code's WebSearch stays on (its call passes the
hooks, its search runs at Anthropic). Real Codex and Claude Code on the embedded T3, against a
made-up model endpoint, had `gog gmail send` and a connector write refused before they ran, let a read run with the
outside-content notice beside it, and recorded the act under T3's thread (`t3-tool-hooks.test.ts`, 19 Dec 2026). His
own servers' tools pass the guard like any tool. A call built inside a script the agent runs is as unguarded as any
other script. Life's two tool servers reach the thread through T3's own MCP
gateway under a key Life arms for one turn and disarms at its end (`host.armMcpDoors`, T3 patch 0015), so a call
outliving its turn is refused, never served under the next turn's key. A healthy full-power session stays loaded between turns (the main session for 20 minutes; workers for T3's 2-minute idle timeout),
only when T3's own record, read after the turn, shows nothing left that could act by itself (`whyNotKeptWarm`), and no
Claude session there can schedule a job of its own (`CLAUDE_CODE_DISABLE_CRON`; his own Claude settings, which could turn it back on, are not read);
every `reads` turn, `plugin_chat` turn, turn that delegated a task, and failed, stopped or non-quiescent turn is unloaded. A session with no claimed turn gets an empty key, which arms nothing and authenticates nowhere.
Real Claude Code delegating to real Codex on the embedded T3 (`t3-delegation.test.ts`, 19 Dec 2026): a waited local task
let through; the child's Life call authenticated as the root's turn with its own key; its send refused by the guard
before it ran; Stop on the root stopped the child; a task delegated without waiting, still running at the root's run end, delivered its result in a run of the same turn, which ended only then, the root not woken after; a task to OpenCode, a driver that can't run Life's hooks, refused by T3 with no child run or claim.
His Stop stops the thread and its descendants; the spending stop is that runtime's own, on T3's usage reports. Each
provider writes its session transcripts into its own home, as his own sessions do.

Life reads payments from exactly one registered local payments plugin, controlled by its own switch. With zero or multiple providers, payment verification is unavailable. A card that asks him to pay (`doneSeenBy: "payment"`) makes Life read his payments on the Mac, on his "I've paid" and every 5 minutes while the card is open, and match by code (money out of the card's amount in its currency, on or after the card's day, whose merchant holds every word of the card's payee, in Latin or the bank's own script, its last word maybe cut short): its asker learns only which payment matched (its event id). Once a card is paid, its slip ref (`payment-slip:<id>`, `memory/owner-requests/payment-slip.ts`) gives any reader of the connector the paths of the images in his Photos that may be its bank's slip (saved by an app or a screenshot, from the card's asking to 15 minutes after it was paid, whose words Photos read show the amount or are not read yet), only while the `photos` source is on: a path, never the image; it leaves the Mac only as a card's draft file, on his Send. When the only payment of that amount names someone else, his card asks him whether it is his (its payee and time, shown to him only), and his "I've paid" on it is his yes. Nothing of it leaves the Mac.

Since #2443 (the owner's yes of 6 Dec 2026), each with strictly less power than before: an agent's `create_matter` on
the agent tool server replaced `promote` and one-off projects (it keeps his ask separate from the title and goal, never
writes `truth/` and starts no agent; on his ruling of 25 Dec 2026, a worker on a direct task may `attach: true` to the
Matter it opens, drop an open step-less non-protected non-owner-held Matter it opened itself via `drop_own_matter`, post
silent or recurring `update: true` entries to its live owner-handed thread via `report_work_result`, set recurring
wall-time `schedule` waits, and wait on `owner_day`); registered agents are runtime profiles with no project; one wake loop
(`host/matters/matter-waits.ts`) tests matters' watches, handing facts only, and the wide net no longer wakes agents.
Nothing new leaves the Mac.

## Network

The connector (`/mcp`) is served by the Mac, behind Life's own OAuth (pairing codes,
PKCE). For every `/voice/…` request over the direct link or web address, the connector verifies the Life access
token and checks the grant is still active. Only a phone may use voice, with two reads also open to a paired Mac app.
The Mac may GET exactly `/voice/status/live` (only `pendant`, including `linkedPlatform`, without `isAskingPhone`) and `/voice/turns/latest` (recent passages and
pending speech, without speaker match scores). After URL normalization, queries and other spellings are refused.
Life makes a fresh GET without client headers, sets `x-life-client-id` from the caller's verified OAuth `client_id`
(overwriting any caller-supplied value on every forwarded `/voice/…` read and write), returns no upstream headers or
error details and records no phone or pendant activity. Audio and writes stay phone-only. The connector replaces the
bearer with the computer's `voiceProxyToken` only for the managed loopback server. That server checks the token hash
and route permissions, trusts `x-life-client-id` only with `voiceProxyToken`, and stores it in `heartbeats.client_id`
(never in the heartbeat body phones read).
The map page is never forwarded. Revoking a phone blocks its next request, including voice, without affecting other phones. What Life already kept on a removed phone (cached thread, chat list, widget, reminders, waiting answers, and the saved computer password behind biometrics) stays there until someone taps Forget on that phone, pairs it again, deletes the app, or erases the phone.

The one page Life serves to anyone is a web page he asked to publish (`GET /p/<token>`, below); the app's local port needs a local key and is never exposed. The connector is
on unless set off (`connector.off: true`); without a tunnel its origin is this Mac's loopback. Exposure is through the Mac
link (`host/connector/mac-link.ts`, an iroh endpoint by the host's own key, `LIFE_STATE_DIR/mac-link.key`, made at the first
pairing, with no public discovery). On `life/pair/1` the code and link secret admit the endpoint ids until the code ends.
Only signing in with that secret keeps them. A new pairing with the same ids replaces the previous client of that kind
under the OAuth lock. Another kind cannot take the ids. Every stream checks admission and the connector still checks tokens.
Revocation closes open links (another process's change is checked before each stream and every second while idle).
Codes, refreshes and signed access tokens belong to one pairing. Issuance rechecks it under the lock after signing.
An already stored refresh still needs its exact live hash. Phones can retry a lost refresh until the successor is first used or the original 90-day deadline passes.
The issuer keeps two hashes and a random nonce per rotation chain. Older grants can have independent successors.
A previously spent token keeps only its remaining retry within its original minute. It cannot displace another successor. A retry returns the same successor without extending either deadline.
Revocation removes every chain. Other clients have one retry within a minute.

The link proves possession, not the hardware. Anyone with the phone link during its five minutes can pair as a phone.
The server also recognizes a separate Mac app proof (`macAppProof`, prefixed with `macApp:` on the proof stream).
Only the host computer issues a five-minute, single-use link, behind the local owner key and a checked Host: to its own app
(`POST /mac-app/pair-link`, no browser Origin), and to the owner's click on **Copy app link** in the panel of a connected
second Mac (`POST /overview/satellite/app-link`, from the overview page's own Origin alone). The click puts the link on the
clipboard. That Mac's app gets its own grant with a Mac app's full powers below. Its helper keeps its narrow token, and
**Disconnect** ends the helper alone: the app is removed under Connected apps.
On first launch the unpaired Mac app automatically asks over a Unix socket in the owner's private (0700) pairing directory.
Revocation blocks automatic pairing across launches. A successful manual pairing clears that block.
The host invokes that same authenticated route in process. The socket accepts only a pairing request and never returns the local key.
Like any process running as the owner, a local program with access to that directory can request a link.
The no-store reply carries the code, proof and connection details. Life never logs or broadcasts it and includes no shared voice device token.
Possession of this link lets someone pair as a Mac app. A move excludes Mac clients and their refreshes in both directions.

Phone, Mac app, satellite and agent claims exclude one another. The paired phone and Mac app (`isOwnersApp`) can act on
requests, typed cards, chats, network and site sign-ins, 1Password, attachments and page previews, settings (including
`phone.*`), AI accounts, sleep, connected apps and Lives, plugins, host updates, backup status, reminder Done, Later,
Stop and Undo, and the Messages automation test. Tool declarations govern both discovery and calls.
Only his paired Mac app (`appKindOfAuth === "macApp"`) may reach the overview door on the connector (`GET /status/overview`,
`/status/overview/activity`, `/status/overview/words`, `/overview/screen`; `POST /overview/screen/forget`,
`/overview/satellite/collect`, `/overview/satellite/disconnect`, and `/overview/press` for `turn_on` and `choose` alone;
`host/http/mac-overview-routes.ts`), over the same connection as his chats and settings.
These no-store replies carry account addresses, conversation words, today's window titles, and Activity's log lines
(which can hold error text and file paths); no key or password is in them, and unpairing ends access at once.
`key-unsaved` (404), exports, imports, `continue_import`, `pair-link`, `app-link`, and local-screen actions stay local-only.
The Mac cannot unlock (including a card’s Unlock answer), run as administrator or use the screen, input or clipboard routes.
It cannot attest a web address install. Pairing, using or revoking a Mac does not represent a phone for setup, admin or
Face ID readiness, push or Live Activity tokens, test notifications, build notices, ringing, wakes, Hey Life, Siri, daily
opens, notification timing, reporting, backup key delivery, saved computer passwords or phone logins.

Someone at an unlocked Mac with Life open can act as the owner. The keys belong to that OS account. Another account
gets no access. Malware running as the owner can already reach Life’s files. These connector checks do not confine
an agent with a shell.

The phone pairing
QR carries the Mac's id; the iPhone dials with one key per process role, derived from one secret kept in its Keychain
group, and asks to use the local network so the path can go direct; the Android app dials with one key, from a secret
sealed by a key of Android's Keystore. Other ways in are the web address (`host/http/web-address.ts`: the
web relay, by its pinned id alone, on `life/web/1` to the TLS port and `life/acme/1` for Let's Encrypt's token),
optionally a tunnel he controls.

The embedded T3 server (`apps/server/src/agent-service/runtimes/t3/t3-server.ts`), when the agent service launches it, listens on
`127.0.0.1` only, at the port after the web address's (`EMBEDDED_T3_PORT`), never a public or LAN address, Tailnet or
tunnel (`--host 127.0.0.1`, `tailscaleServeEnabled: false`, `T3CODE_LAN=false`). Its admin sign-in is a bootstrap
secret handed over a pipe at launch, never on disk, on a command line or in its environment; it counts as started only
once it answers a fresh challenge with this launch's readiness secret, so a stale or foreign listener on the port is
refused rather than trusted. On Windows, Life requires a kill-on-close job before writing the bootstrap line to the
child's stdin. Windows gets the same settings, tool hooks and tool doors as the Mac. Memory sign-in stays separate.
It runs as Life's attached child with an allowlisted environment (none of Life's keys or
the Keychain's) and its own home under `LIFE_STATE_DIR/agent-service/t3`, apart from any personal T3. Nothing sends it
his asks and his agents' full-power turns once the agent service runs, on his own Life and on a second Life on other
data (a demo, a synthetic proof) alike. The only other way in is the owner's own T3 app (the owner's rulings of 18 Dec 2026): a one-use pairing code
of `T3_OWNER_PAIRING_SCOPES`, T3's full-access level (`orchestration:read`, `orchestration:operate`, `settings:write`,
`source-control:write`), minted by T3's `/api/auth/pairing-token` and redeemed on loopback. Its session reads threads
and their events and starts, steers, stops and renames threads, Life's own full-access ones included, and with them
T3's other operate acts: scheduled tasks (which T3 then runs on its own clock, his own schedule, outside Life's
dispatcher), new projects and their folders, opening a file in his editor, simulators, session imports and workspace
moves. Its `settings:write` lets it change T3's settings on his tap. A setting Life holds (`T3_SETTINGS_LIFE_HOLDS`,
OTLP addresses included) holds again when Life next launches T3, and Life then drops any project's own override of
a held setting (`t3SettingsOf`), so no instance without the send guard and no continuation of cut runs stays on; every other setting he saves stays: a
project's scripts (which T3 runs on the Mac when it makes a worktree or settles a thread), source control hosts and
their credentials, a project's MCP servers (added, replaced or switched; an added one is a command T3 runs on the Mac for each session) and the models T3 writes titles and commit messages with. Its
`source-control:write` lets T3, on his tap, commit and push in a thread's project, clone a repository, open pull
requests and issues, change refs, and publish a folder as a new GitHub repository with a remote (his data repo
included, so never point it there). It cannot open a terminal, read or write project files through T3's file tools or mint another code, and asking for more scope at the
exchange or at renewal is refused (proof in #3516). A thread he starts or steers
there runs on the same providers, under the same send guard and with the same agents' mark (`LIFE_AGENT_SERVICE_AGENT`, so `bun life` refuses his writes there too) as Life's own turns (a session on a driver that can't run Life's hooks is refused by T3, Life's patch 0004), but
outside Life's turn records and spending stop. Life mints one only on `bun life agent-service t3-pair`, a loopback call to the agent tool server
behind the local key (`/t3-pair`), printed to the terminal that asked. His agent accounts themselves (T3's provider
instances: on or off, sign-in, install, update, adding another account of a provider with its own sign-in kept under T3's state, removing an added account, allowing T3 to read an account's plan usage, and using a reset saved on his plan, each on his confirmed tap) he manages in AI accounts, through the helper's
`agent-service providers`, a loopback call to the agent tool server behind the local key (`/t3-providers`) that makes
only T3's own provider calls (`t3-provider-setup.ts`). Using a saved reset and allowing usage access are also his
phone's, by its own token alone and "Are you sure?" each time (`change_ai_account`, his yes of 22 Dec 2026), over that
same loopback call; its answer carries that account's usage, never its email or sign-in. A key he types in setup goes on stdin to T3, never stored by Life.
`bun life agent-service providers` is one of `OWNER_WRITES`: no agent can run it. Codex has one ChatGPT sign-in for all of Life, in a home of its
own (`MACHINE_DIR/codex`): memory, voice summaries and every Codex agent use it, and signing out of it affects all
three. A person's everyday `~/.codex` is never read, linked or copied. An added account keeps its own sign-in and
shares only that home; an account naming a home of its own is refused. Before a memory or summary call, Life also
checks that the private Codex folder isn't redirected and has no home instructions. Signing in turns on no
provider, grants no more tools and changes nothing about what may leave the computer.

Life never puts the server on a network; the
owner may serve its loopback port to his own devices on his tailnet with his Mac's `tailscale serve` (his machine's
setting, outside Life; `tailscale serve --https=<port> off` turns it off), where a client still needs that code.

Life's helper reads voice's `secrets.json` (owner-only; `host/processes/voice.ts` its one writer): to start voice's launchd jobs
with their keys and to call voice with Life's own scoped token (`lifeToken`, `LIFE_TOKEN_HASH`).
The QR carries a short-lived phone proof. Every request under `/voice/*` over the direct link or web address
requires a current phone grant except the paired Mac app’s two filtered Pendant reads above. The connector replaces that bearer with its own `voiceProxyToken` only on the
managed loopback hop. Revocation blocks the next request. An admitted request may finish, including a long
poll of up to 60 seconds. [`clearRevokedPhonePush`](../apps/server/src/phone-push/voice-server-push.ts) requests removal of
ordinary push registrations and Live Activity tokens. If the voice server is unavailable, Life records
pending cleanup and retries. Apple or Google may already have accepted a push.
Life.app writes voice's keys only through the helper (`life voice
key`, on stdin, never an argument).

## What leaves the Mac

The one list; nothing else leaves. A setting that widens it (`leaves`, `wire/settings/setting-definitions.ts`) changes only on
typed words or a tap, and only after his "Are you sure?"; his keys and sign-ins are never settings: they are set on his
Mac only, never through Ask Life or a phone field (exceptions: a card's site sign-in from his phone's own sign-in form, the logins he saves from it on his phone, and his computer's password for an admin command he approves on his phone, below; signing in to an AI account or Google from his phone, below). The voice server (`apps/voice-server`), its own process, keeps its own in
[docs/voice/SECURITY.md](../docs/voice/SECURITY.md).

- The [relay verification workflow](../.github/workflows/relay-proof.yml) runs on GitHub, independently of
  installed apps. It sends a read-only credential, relay names and image references to Fly
  (`api.machines.dev` and `registry.fly.io`). It publishes timestamps, machine counts, image digests,
  comparison hashes and run details on GitHub. It reads no user memory. Maintainers can disable
  the workflow and remove its environment secret. No user setup is required.

- The owner chooses the address in the chat plugin he installed. Life reads its public list of models and, with the plugin key alone, what is left on that key (`/credits`, only while the side chat is open, at most once a minute and after each reply). When the owner sends a message, the host receives the plugin key, model, owner name, chat history, fixed request fields, attached pictures (on models that accept them), the text of attached text and PDF files, their file names, and the local path T3 adds for each attachment, which names the computer's user folder. The first message can include recent Ask Life exchanges. Situation sharing adds the current situation and later changes. Access to Life turns on situation sharing and lets the model request Life lookups and receive their results. Disable the plugin to stop requests.
- To Google (`generativelanguage.googleapis.com`), only when the owner added his Google key in Settings → Live voice and talks with Gemini (or plays a voice sample there): microphone audio, the voice prompt (`prompts/live-voice.v5.md`), the last Life chat exchanges (up to 6, whole, within 20,000 characters), what is asked, answered or posted in the Life chat during that conversation, up to 5 names a person, organization or project name said aloud sounds like, when the voice looks that name up (`lookUpNameForVoice`: never a list of his contacts, never someone he hid), and Life's answers. The key goes with each conversation, and once alone as he adds it, to check it works; it stays in a private file on his computer (`live-voice-keys.json`) and no app reads it back. An exchange about a person, chat or matter he hid stays out, his own asks included (`isForProvider`, `readLifeConversation`); his situation and what is on his screen never go. Nothing else is sent before a conversation starts or after it ends; Life stores no audio and logs no words or sound. Off until he adds a key; off again by choosing Off or removing the key there.
- To OpenAI (`api.openai.com`), only when the owner added his OpenAI key in Settings → Live voice and talks with ChatGPT (or plays a voice sample there): microphone audio, the voice prompt (`prompts/live-voice.v5.md`), the last Life chat exchanges (up to 6, whole, within 20,000 characters), what is asked, answered or posted in the Life chat during that conversation, up to 5 names a person, organization or project name said aloud sounds like, when the voice looks that name up (`lookUpNameForVoice`: never a list of his contacts, never someone he hid), and Life's answers. The key goes with each conversation, and once alone as he adds it, to check it works; it stays in a private file on his computer (`live-voice-keys.json`) and no app reads it back. An exchange about a person, chat or matter he hid stays out, his own asks included (`isForProvider`, `readLifeConversation`); his situation and what is on his screen never go. Nothing else is sent before a conversation starts or after it ends; Life stores no audio and logs no words or sound. Off until he adds a key; off again by choosing Off or removing the key there.
- On the owner's release Mac, `LIFE_PHONE_COMPILE` in `.env` names the owner's own command that compiles the iPhone
  app elsewhere (`scripts/release/phone-ci-archive.ts`). Life gives it the public commit sha and none of its secrets;
  where it connects is that command's doing. What it returns is signed and installed on the owner's iPhone, so it must be
  a machine the owner trusts. A TestFlight delivery gives it the same sha and takes only its launch and chat speed verdict. Off: unset it.
- On Mac one WhatsApp linked device receives messages and sends approved drafts. Disconnect it from Linked Devices on the phone. The optional Desktop import reads local history only after a request and checks the account before copying. Opening the Mac App Store sends Apple the public WhatsApp app ID, with no chat or account details.
- On Windows WhatsApp uses the same bridge. Nothing is copied into saved chats until a sent message, or the owner's Yes about
  the number shown, proves the account. A No signs that account out of the bridge.
- An older Windows link stays only until then: a text-only linked device, connected directly to WhatsApp through
  whatsmeow. Once the bridge writes the archive it stores nothing, is logged out and its session is deleted. WhatsApp receives the PC's IP address, device and session information, protocol acknowledgments
  and unlink requests. The helper supplies new text and sender information to the archive. It sends no
  messages, typing indicators, public presence or read receipts. **Pause** stops the connection. **Unlink**
  logs out. If that fails, remove the device in WhatsApp. The QR stays in process memory and the local
  authenticated setup page. Session keys and unconfirmed text buffered for delivery stay in the Windows user's local Life folder outside backups,
  exports and diagnostics. **Import chat** keeps the chosen text file locally without linking. Both options
  enable reading. The same memory, chosen model provider and backup settings apply to the saved messages.
- Life's window on Windows (`host/windows/overview/`) sends nothing anywhere: a page on 127.0.0.1 behind the local key, its
  `Host` and origin checked, as setup's. It can run setup's commands while it shows what other people wrote, so every word
  goes in as text and its policy allows no script, style, picture or call but this server's own, inline ones included. An
  export dropped on it is copied to `LIFE_STATE_DIR/export-uploads` under a name of Life's own (8 GB at most, this account
  only, out of backups), and removed once it is refused, broken off, imported, replaced, or 30 minutes old.
- Optional Codex downloads go to npm (`registry.npmjs.org`, `models/providers/codex/codex-package.ts`). npm sees the IP address,
  package, platform, architecture and version. No Life content, login credentials or device identifiers are sent.
  Life verifies the publisher and digest of both Codex and its code-mode host from the same package before use.
  Choosing Install or Update requests the stable release. Automatic checks run at most daily while installed.
  Turn off update checks (`updateChecks: false`) or remove the component to stop them.
- To n0's public iroh relay in Singapore (`aps1-1.relay.n0.iroh.link`), from the first phone or peer Life pairing on Mac or Windows, with the connector on: the Mac link's
  metadata (both devices' IP addresses, their endpoint ids, when they connect and how much moves), never content,
  encrypted end to end between the two keys (with Unlock from iPhone on, this includes his Mac's password, sealed
  again to the Mac's helper). An install that never pairs a phone or peer sends it nothing. Off with the connector
  (`connector.off: true`).
- To a paired peer's Life (`host/connector/peer-link.ts`, `life/peer-pair/1` and `life/peer/1` over the same encrypted iroh link above; off until explicitly paired via `bun life peer invite|join` or `manage_connected_life` in his paired phone or Mac app): only the peer asks and replies sent to that paired peer. Peer state (`SECRET_DIRS.peers`, mode 0700/0600) stays out of exports and backups. Inbound peer asks always run in a reserved `"peers"` agent pinned to `"reads"` power (no shell, host files, web fetch, or external sends) and cannot call `ask_peer_life`. By default (`ask_first`), replies are card-gated and dispatched in code only on owner approval; in `direct` mode (explicit owner opt-in, with an optional plain-English rule), the `"peers"` agent may reply directly. Outbound peer payloads pass through `redact()` (strips card numbers, IBANs, passwords and key blocks, not general private text). Unpairing (`bun life peer unpair` or `manage_connected_life`) revokes access immediately (401); pausing (`bun life peer pause` or `manage_connected_life`) blocks inbound asks (403).
- To Cloudflare (`1.1.1.1`), Google (`8.8.8.8`) and Quad9 (`9.9.9.9`), public name servers, from this computer and from
  his phone, iPhone or Android: the question where the relay above is, only when the network's own name servers can't
  be read or don't answer. They see the asker's IP address and the relay's name, never content, an endpoint id or a word
  of his. iroh asks them by itself (its resolver's default, iroh 1.4.1 inside the 1.2.0 bindings) and its bindings have no switch for it. Off with
  the connector (`connector.off: true`) on the computer; on a phone, with its pairing over the Mac link.
- To his own paired iPhone, over that same encrypted link alone, only while he has it open there and once he turned it on: his computer's screen
  (`GET /computer-screen`, `host/http/computer-screen-routes.ts`; below), and, while Settings → Computer is the page in front of
  him on that phone, one small picture of it about every 5 s (`GET /computer-screen/still`, Mac and Windows while awake and unlocked). Nobody else gets it, and nothing keeps it. Off:
  turn off "Screen on your phone" (`host.screenOnPhone`: no view opens, no small picture is taken, an open one ends within a second), close it, Stop
  in the menu bar (on Windows, on the iPhone icon by the clock), or turn off Screen Recording for Life in System Settings
  (Windows has no such switch).
- For the web address (`host/http/web-address.ts`), from the first phone pairing on, with the connector on; off with
  the connector (`connector.off: true`):
  - to the web relay (`relay.hostedbyme.app`, run by Life's developer, through the iroh relay above): this Mac's id, its
    Let's Encrypt account URL, the names checked or picked (including a replacement), and once per pairing the phone app's install proof:
    on iPhone, Apple App Attest (Apple's certificate for the app's key: no person, no device name); on Android, Android Keystore
    hardware-backed Key Attestation (no Play Integrity and no Google runtime call — verified offline by the relay against Google's
    pinned Hardware Attestation Root CAs, requiring a TEE/StrongBox-generated key, locked Verified boot, and matching package name
    and release signing certificate SHA-256; offline verification checks certificate validity and pinned roots without fetching
    Google's revocation list at runtime). Visitors' traffic to the address passes through it
    encrypted: TLS ends on this Mac, which alone holds the certificate's key, so the relay sees which name was asked,
    IP addresses, when and how much, never content. The domain's owner could get a certificate for the address against
    its per-name CAA record; Cert Spotter below finds one within a day. The relay mails its operator each new name
    (Resend, `api.resend.com`, from the relay on Fly, never from a Mac): the address, when, the week's count and the
    first 12 characters of this Mac's id, with a kill switch to retire it (`apps/web-relay/admin.ts`; off with
    `RELAY_ALERT_RESEND_KEY` unset).
  - to Let's Encrypt (`acme-v02.api.letsencrypt.org`, through acme-client): the address, for its certificate, about every
    60 days. Every certificate is public in Certificate Transparency logs: the address is public, nothing else.
  - to Cert Spotter (`api.certspotter.com`): the address, once a day, to find certificates for it whose key isn't this
    Mac's.
- To anyone who has its link: a web page he asked to publish (`publish_web_page`, `GET /p/<token>` in
  `host/http/artifact-routes.ts`; the owner's decision of 22 Dec 2026: his request is the OK). The page and nothing else:
  its text, images and scripts as drafted, his footer, no account, visit count or log. The link holds 128 random bits,
  asks search engines not to index it, and any other address answers the same 404. Publishing needs his own words: the
  main session quotes this turn, a worker names an ask handed to it from his thread; a `reads` turn (a stranger's
  message) has no such tool. Agents are told to show a page holding private details privately and ask first: that is
  their judgment, not a check in code. The page shares the connector's hostname, so its `Content-Security-Policy:
  sandbox` gives it an origin of its own: it reads no storage or cookie, calls no route of Life's and loads nothing from
  the network. It can still link or send its visitor to another site, as any web page can. After publishing, Life opens
  the link once from this Mac to check it answers. Off: ask Life to take the page down (its link never works again), or
  turn the connector off (every page).
- His payment card, to the shop's page he pays on, by **Fill card** or one approved purchase (his "cards in the vault too" and his pick of
  31 Dec 2026). A card he types, or that his password app sends
  on the owner’s tap, has a local copy on that phone by default: on iPhone in the Keychain (`SavedCards`: this device only, Face ID or the passcode on
  every read), on Android sealed under the saved logins' Keystore key (`SavedLogins`). Without his check the app shows its
  brand, last four digits and expiry alone. Its security code is kept only when he typed it or the app sent it, a PIN
  never. "Fill card" on a handed-over browser turn reads one card after that check and sends it over the Mac link to his
  computer (`POST /browser-turn/card`: the `phone` claim over the Mac link, an active handed-over card, works even while
  the computer is locked), which types it into Life's own browser once an agent handed it to him, and nowhere else. The
  page then sends it to whoever it belongs to: the shop or its payment company. In one tap it goes only to the fields a
  secure page itself names as a card's, with nothing over them: the number in his sight and alone of its kind, the expiry
  and the code only on the same origin as the number, the name also on the shop's own page (these three may be further
  down the page); else one part at a time, into the field he tapped. It stops within seconds, and as soon as he closes
  the turn. No keyboard, clipboard, agent, model, log, record or backup holds it, and no answer brings a value back. With
  **Fill card** the owner presses Pay. **What remains:** the page he sees is trusted to be the shop's, and its own scripts
  read what is typed there, as in any browser; a program running as him on this computer could read the browser's memory
  while it is open. Off: Delete in Settings → Security → Your Vault.
- Approved guest checkout (`POST /purchase`, paired phone over the Mac link only). The host checks the worker's open assignment, version, seller, order row, amount and button before entering card values and again before a single click. Only a checkout mismatch before an attempt returns the browser to the worker. Life withdraws the old card, tells the assignment nothing was paid and requires fresh approval. The worker points to the item row and Pay. Life reads the row and requires a matching amount on Pay or a total row, with no conflicting total or second priced item beside the enclosing item. Without a price on Pay, any higher visible price stops automatic payment. Enter also checks the form’s default submit button. Life locates all required card fields before recording an automatic attempt. It scrolls the item, Pay and number into view for separate visibility checks. The owner’s Fill card still requires the number to be on screen already. It clears emulated focus after inspection and entry and refuses hand-over if it cannot clear focus. Pay may start disabled. Only the same enabled element can be clicked, after at most four seconds waiting for it to enable. The shop or its payment provider receives the card. Any HTTPS frame can load. Only the shop’s origin and Stripe’s js.stripe.com and hooks.stripe.com qualify for automatic entry. After the click a foreign top page, newly visible foreign frame or popup means a possible bank check. Life observes only whether a popup is open. Life leaves it to the owner. It watches for confirmation for up to 45 seconds, or ten minutes for a bank check including any processing pages. Only a visible confirmation at the shop, with no failure, pending payment, Pay or card fields, counts. The shop controls its scripts and can charge during entry or charge a different amount. Life waits half a second after entry and rechecks the checkout. A shop that already charged while leaving the same enabled button could charge again on the click. Use a low-limit card. The owner can decline or delete the card. A masked checkout picture and pre-entry evidence stay with the request. The attempt keeps only the last four digits of the card. After entry the worker receives only the approved purchase facts and outcome. Order numbers come from confirmation mail. A refusal on the page proves nothing. Uncertain attempts block another charge at that seller and amount. A hand-over blocks the whole seller until the owner reports the result.
  Worker browser sessions refuse clicks and key presses when they see card fields or an amount on the control, except a click on a product link to the same shop. Orders without either may still commit. Workers must stop before any commitment. Interactive sign-in and other browsers retain their existing powers outside this path.
- An admin command (`host/acts/`, the Vault plan's section 4, his yes of 23 Dec 2026). His computer's password goes from
  his phone's app to his computer alone, on his tap, in `POST /admin/run` (`host/http/admin-routes.ts`: the `phone`
  claim and the Mac link, both checked before the body is read; never the web address, an agent, the main session or a
  connector). His computer has macOS check it (`sudo -v`, which runs nothing), then runs the one command he read, once,
  as administrator. The password is written only to sudo's stdin after sudo printed that run's own random prompt
  (`run-admin-command.ts`), and reaches no worker, model, log, card, event or file on the computer. His phone keeps it in
  its Keychain only once macOS accepted it: this device only, behind the Touch ID or Face ID enrolled then, never synced, deleted
  when refused, on his Delete in Your Vault, on Unlock's Turn off, and on Forget on that phone or pairing again
  (`MacPassword`; removing the phone at the computer does not delete it; Unlock from
  iPhone keeps its typed password in this same item before macOS has checked it). The command and the last of its output
  are kept on the card and reach the asking worker's AI provider. **This is not a sandbox:** code already running as his
  macOS user can replace Life, or imitate what it reads, and catch the password on its next use. A command a sudoers rule
  allows without a password could also read the prompt from its arguments and take the password on its input: he judges
  the whole command. Off: give no tap; with no paired phone, or an account that is no administrator, no worker can ask.
- To the website a sign-in card names (`host/site-sign-in/site-sign-in.ts`), only on his own sign-in from his phone or Mac app's
  form (`POST /sign-in`, `POST /sign-in/code`, and `POST /browser-turn` for a CAPTCHA) or a matched 1Password login he tapped (`POST /sign-in/1password`, his phone or Mac app only; his rulings D1 and D2 of 17 Dec
  2026 and Vault 3a of 18 Dec 2026): the account and password and a one-use code entered manually or confirmed for the matching 1Password challenge, sent by Life's own browser (the one it ships and checks before each start, in a fresh profile
  with none of Life's environment, driven over a pipe, never a port) to that card's exact HTTPS origin alone. Right before
  it types, the top frame must be on that origin and the focused element the field Life marked; the browser refuses, at
  the network and for every target (the page, a popup, a frame, a worker), any HTTP request but an https GET to another
  origin and, for the browser's whole life, any page load of another origin (a form's `action`, a redirect, plain http,
  a frame, a popup), so a form that sends elsewhere fails and the card stays open. Two exceptions: a CAPTCHA ("A sign-in page's CAPTCHA", below), and a single owner-approved top-level HTTPS GET redirect (`POST /sign-in/approve`, paired phone or Mac app only) after submitting, which never sends credentials to that origin and never changes saved matches. An uncertain account handoff on the same origin uses the same one-attempt approval route. A WebSocket is outside that guard; only the site's own
  scripts open one, and those could as well forward his login from the site's own server. Then the
  requests that browser makes on that site for the card's task: the asking worker's reads (`read_signed_in_site`) and, when the sign-in card explicitly granted `interactive: true` (his ruling of 25 Dec 2026), bounded interactive actions (`act_on_signed_in_site`, below).
  Never stored, logged or shown to a model; his card is answered only once the site shows him signed in; the browser
  closes 30 minutes after his sign-in began, and his Undo (even after the worker took his answer) closes it sooner. With
  "Stay signed in on your computer" (his ruling of 30 Dec 2026), Life reads that site again later without asking ("A kept
  sign-in", below). Off: nothing goes unless he submits a card's sign-in form or taps a saved login himself, and he can always pick another option; without Life's browser on the computer (`canSignInNow`) no sign-in card is asked.
- To another address where that site keeps a file (his yes of 31 Dec 2026, `host/site-sign-in/file-elsewhere.ts`): one GET by
  Life itself, outside the browser, with no cookie, referrer or sign-in. That address learns the computer's IP address and what
  the link itself carries. The worker never gives or sees the address: it names a link he could see on the last page Life
  read there (within 30 minutes), or a file of the site that redirects there. Only https on its usual port to a named host
  whose every address is public, checked at each of five redirects at most and connected to as checked; 10 MiB and 60
  seconds at most. Kept only when its bytes are a PDF, a JPEG or PNG, or an Office file without macros. Off: as for the site, above.
- A sign-in page's CAPTCHA (`host/platform/browser-view.ts`, his "Allow, on the card" of 31 Dec 2026), only during a sign-in he started from a card: when that page embeds one, Life's
  browser may load its frame from, and exchange that CAPTCHA's requests with, Google reCAPTCHA (`www.google.com` and `www.recaptcha.net`, `/recaptcha/` alone), hCaptcha (`hcaptcha.com` and its subdomains) or Cloudflare
  Turnstile (`challenges.cloudflare.com`). The company gets his internet address, the browser's details,
  the page's address and his presses or drags on the puzzle, never his password from Life: Life types it only into the card's own page, and a form
  that would POST it to such a frame is refused (what the site's own scripts send, by GET or to these companies, is the site's doing, as in any browser). The puzzle's picture goes to his own phone or Mac app alone, is never stored and reaches no
  model or agent, and only his hit-tested press or drag answers it. Once he is signed in, and in a kept sign-in's later reads, these frames are refused, and any request there but the https GETs any site's page may make (above). Off: submit no card's sign-in form.
- A public page's CAPTCHA (`host/site-sign-in/owner-browser-turns.ts`, the same shared `POST /browser-turn` lifecycle) opens nothing new: an agent's isolated browser already loads whatever a public page embeds. When an agent
  asks him to solve one, the site and the CAPTCHA's company get his presses or drags too. From then until it is solved, skipped or 30 minutes old, the gateway refuses every agent's use of that browser but closing it. The
  CAPTCHA's picture goes to his own phone or Mac app alone, is never stored and reaches no model or agent. Off: tap Skip this site, or press nothing.
- To his 1Password account's servers, through his own installed `op` CLI (version 2.18 or later, never bundled in Life.app; his ruling of 18 Dec 2026, `host/site-sign-in/one-password-op.ts`, `host/site-sign-in/one-password-vault.ts`): when he connected a read-only 1Password service account scoped to one vault (`SECRETS.onePassword`, mode 0600, out of every export and backup), Life runs `op` directly (no shell, stdin closed, bounded timeout, clean environment with `OP_SERVICE_ACCOUNT_TOKEN`, `OP_BIOMETRIC_UNLOCK_ENABLED=false`, a throwaway `OP_CONFIG_DIR`/`HOME` removed after, `OP_CACHE=false`, `PATH` and `TMPDIR` only, never reaching his desktop app's vaults) to verify the vault on Connect (`POST /vault/1password/connect`, paired phone or Mac app only, `isOwnersApp`, his ruling D4), list Login summaries when his full-screen sign-in card opens (`POST /sign-in/matches`, cached 60 s in gateway memory, never in `read_pending_owner_requests`, `read_matter`, pushes, iOS cache or agent tools), and reveal one login he tapped (`POST /sign-in/1password`, handed straight to Life's sign-in browser for the card's exact HTTPS origin and dropped after fill; nothing is written to 1Password), or read one unique OTP code on the active bound challenge when he explicitly confirms it (`POST /sign-in/code/1password`, bound to active `ref`, card version, vault, item, item version, connection generation, and live challenge origin; missing or ambiguous OTP stays manual, and the code is never returned to the app). While the list after a move shows 1Password, it also lists the vaults, once an hour at most while that works, else every 5 minutes, to tick it only once 1Password takes the sign-in (`host/status/move-summary.ts`), until he clicks Done. Status (`GET /vault/1password`, never in `read_settings`) and Disconnect (`POST /vault/1password/disconnect`) are paired phone or Mac app only (`isOwnersApp`). Off: Disconnect in Settings → Privacy → People and services → Saved logins deletes `SECRETS.onePassword` and closes every 1Password-started sign-in.
- To his iCloud Keychain, end-to-end encrypted by Apple: the computer's recovery key, which opens his backup, by itself when he pairs an iPhone (tried again each time the app opens until it is kept). A phone paired before this is never told it until he pairs it again. His computer hands it to his phone's app alone, over the end-to-end encrypted Mac link alone (`host/http/backup-routes.ts`:
  never the web address, a connector tool, an agent or another paired app), until that phone says it has it, then never again to that
  pairing. Each phone he pairs is told it once this way, and an unpaired phone still holds the key it kept. It is never logged.
  Off: turn iCloud Keychain off, and it stays on that iPhone. Android uses local Keystore and uninstalling can lose the key.
  Android Settings can show saved keys after device authentication even when the computer is unreachable.
  Revealing a saved key stays on the phone and sends nothing to the paired computer.
  After exact read-back, the phone confirms the pending key with the first eight SHA-256 bytes in hex over the same link.
  Starting on the computer still shows the key until he or a phone says it is saved.
  Preparing a Mac to move does not copy a key to iCloud. On arrival, Life can ask macOS for existing synced keys
  without requesting a separate Touch ID or password check. Access depends on macOS and the signed app’s permissions.
  The owner can enter the recovery key manually.
- To the sign-in page of his AI account's provider or of Google, from his phone, when he taps Sign in there (his "Yes, to
  all" of 23 Dec 2026): his computer starts the sign-in and hands the phone app alone, over the Mac link alone, the
  page's URL (`host/http/computer-sign-in-routes.ts`); the page opens in iOS's sign-in sheet
  (`ASWebAuthenticationSession`, sharing Safari's cookies), and its last redirect, which carries a one-time code, ends on
  a loopback listener in the app and goes back over the Mac link. The computer finishes the sign-in as it would there; the
  provider learns nothing it would not, but the phone's IP address. The code is never logged or kept, on either side, and
  Google's goes to gog on stdin. Off: finish at the computer. His phone or Mac app also lists the Google accounts and
  removes one, over the Mac link alone (`host/http/google-accounts-routes.ts`): the list asks Google only what the
  computer already asks it (whether each sign-in works), and a removal deletes the token here, telling Google nothing.
- To the model provider he chose: the text Life reads, under the retention policy of the model he chose (`docs/operations.md`, "Model engines"): his Claude (Anthropic, `api.anthropic.com`) or Codex (OpenAI, `chatgpt.com`) subscription through its own CLI, or with his
  key OpenRouter (`openrouter.ai`). His older history and the chats he imports go to the provider he picked for them
  (Settings → AI usage → More → History AI, `backfillEngine`); unset, to the same provider. Phone & FaceTime call lines reach the model exactly as WhatsApp
  call lines do (who, when, how long; no content), so nothing new leaves the Mac. A full turn of the main session or a worker also tells its model provider whether the computer's screen is locked, which of Life's connections don't work, by name and why, which macOS permissions Life uses are off, and whether his screen on the phone, remembered screen words or unlock from the phone are off (`computer_now`, `agent-service/computer-now.ts`; names and states, never a key), and may read the setup list (`read_integrations`: names, states and counts, never a key or token). His Ask Life words go to the main session's model provider with his own situation (what Life wrote of where he is, what is coming, his people, work, money, home, health and mood, from 30 days of his memory, read through his deletions; the page he sees as his own), whole on a fresh session or after compaction (on Claude the same provider summarizes the session itself on a copy between asks, with no tool: `agentService.backgroundCompaction`) and otherwise updated when changed, with unchanged paragraphs referenced by id when shorter, with the running matters digest (the most pressing matters' names, statuses, next and last steps, and up to 100 characters of the newest words each rests on, his or someone else's, read through his hidden sources and deletions), and with the latest chat messages digest (up to 10 single chats, newest first, up to 3 messages each, deletions and hidden dropped, redacted before clipping to 120 characters; whole on a fresh session, after a compaction or restart, then only chats whose newest message id changed; and the last day's Phone and FaceTime calls, who and how long; archived, muted in Life or in the app, caught by a filter, deleted, hidden and hidden-source chats never leave, and while a filter is on an unknown sender without an active filter reading goes as name, time and ref without words), what is in front on his phone as he asked, a hands-free ask included (the open page's ref and title, or up to 20 cards and turns of his thread in view by ref with a card's title or the first 120 characters of his words and of the answer, read through his deletions and hidden sources; nothing while the app is not in front), and his phone changes since his last ask (each permission's state and the screen he last opened: Settings, Connection, Diagnostics, a profile or the pendant; names from a closed list, no content), and when he wrote words sent late (his yes of 30 Nov 2026). The photos and files he attaches to an ask (his ask of 5 Dec 2026) go with it, as he sent them, to the main session's model provider; they are kept on the Mac beside the agent service's store (`agent-service-reads/ask-files.ts`) only while an entry of his thread shows them, and his deletion of that entry removes them at the agent service's next poll. A file an agent makes for him (`keep_file`, main session and full worker turns) is kept there too: the bytes stay on this computer, go only to his own app (`GET /files/<id>`, never an agent's token) while a live answer shows them, are published nowhere, and are in his own exports like attached files. With the `apple-health` source on,
  that text includes each day's Apple Health lines (sleep and workouts). With the `photos` source on, it includes each
  day's photo lines: times, Apple's place and address, coordinates to 10 m, scene words, the words Apple found in the
  photos, the names Apple's People gives, his captions and, with `describePhotos` on, Life's own one-paragraph description of each
  photo; never an image, a face or a face print of the Photos source (a slip's image goes only as a card's draft file he sends, above). The images of the files in his messages (a
  photo, a PDF's pages), once each, when the message arrives or at night (his word of 19 Nov 2026). The episodes call also sees the email addresses
  of the people its day involves (his directory and Contacts cards), so a legal name can be tied to a nickname (his yes
  of 20 Nov 2026). With a voice server set up, the episodes call also sees each day's stays (times, place name if any,
  and coordinates to 4 decimals). A voice note's words, as text, like the rest.
  The voice naming also sees, of each possible speaker, what Life holds of who they are (their tie to him, languages, home,
  family, work, how often and when last they were heard, and the two people most often recorded the same days), the name of the place he was at, if it has one, and his plan with them that day; and, for a part of a spoken conversation, the events of his calendar (`appointmentsCalendar`'s,
  read only, Life's own left out) that overlap it: each guest it offers as a possible speaker (a name, or an address no
  one is known by), with the event's title and time in their brief (his yes of 22 Nov 2026: that provider already gets his
  messages).
- To a paired agent that polls or streams (`events/stream`, ended with its token) the connector's `call.ended`, `payment.booked`, `stay.arrived` or
  `conversation.recorded` (his yes of 4 Dec 2026; `events/channel-events-poll.ts`, `voiceChannelOf`, `events/event-channels.ts`): the facts
  an agent service wake hands, which its reads already give (`fetch`, `read_payments`, `read_places_visited`, `read_day`): a
  call's chat, who was on it, its span and turn refs; a payment's amount, currency, EUR, category and day; an
  arrival's time and coordinates; a recorded conversation's id, span, who was on it and first turn's ref. Never words,
  a merchant or a place's name: a wait's `text_matches` on a conversation is tested on the Mac, its words read from the
  voice server there. Nothing new leaves beyond those reads. Off: unpair the agent.
- An agent's prompt, conversation, attachments and tool results go to the model provider its T3 instance is signed in
  to (OpenAI through Codex, Anthropic through Claude Code, his own Pi's provider), as his own sessions' do
  (`agent-service/runtimes/t3/t3-runtime.ts`), with the words of a message's document when the agent opens that message
  (`message-files-for-agent.ts`; an app paired over the network gets the copy's path alone). Work the main session hands on takes his quoted
  words, the files he attached to that ask (by path) and the main session's own `context` to the worker's provider. Off by disabling agents.
- In development only, the matters replay's outside agents (`scripts/evals/replay-outside.ts`: Hermes Agent and Rakazo) on a
  replayed copy of his Life on this Mac: what they read through the copy's connector reaches OpenRouter
  (`openrouter.ai`) only on Life's pi route (`piRouteOf`: its model and hosts, `zdr`, no fallback), set on every request
  by a loopback pass-through whatever the agent asks, which also adds the capped development key and the agent's
  connector token: the agent holds neither and gets no other tool. Rakazo runs in Docker (colima) on this Mac, its bot
  with every built-in tool off, no computers, no analytics, error reports, live model catalog or updater (its `.env`,
  docs/operations.md); it keeps each wake's conversation in its own database and session volume there, until
  `docker compose down -v`. Nothing runs unless a developer starts `scripts/evals/replay.ts --run` with such an agent.
- Local photo descriptions, search embeddings, test model calls and embedded T3 HTTP requests
  use loopback without a proxy or redirects. Attachment transfers stay on the embedded server's
  origin. Upload errors omit signed addresses and response text. The host's voice requests and the
  speech service's audio posts refuse redirects and bypass proxies on loopback. A separately
  configured remote speech service still receives the audio sent to it.
  OpenRouter sign-in code exchange, credit and key checks and catalog reads also refuse redirects.
  These requests do not add records to the list below.
- Direct model requests through `models/providers/api-routes.ts` never follow redirects. Before each OpenRouter
  POST, including retries, Life checks that the routing evidence is still current and any required consent still holds.
  HTTP errors omit response bodies. This does not change local model output files.
  Paired phone and Mac apps can read the last 50 direct attempts or policy blocks in the connector process
  through `read_settings` (`aiOverview.privacy`). Each entry contains only time, router, text/image categories and
  attempted or blocked. An attempt does not prove delivery. The list resets on restart, has no separate upload and
  excludes other processes, including separate background jobs, speech, subscription clients and embedded agents.
  It cannot establish that nothing else was sent. There is no global zero-retention switch.
- OpenRouter memory and agents use the model he chooses. Life pins the hosts, disables fallback and denies data
  collection on every request. It uses only hosts explicitly marked `safety_retention: false` when listed, with
  `zdr: true`. If those hosts are down, automatic selection waits without counting a backfill failure.
  Other hosts may keep even unflagged messages to check for abuse or make no retention promise at all. Only his tap accepting that model permits this, across memory and agents.
  Without it Life pauses before sending his words. A changed promise triggers the same check. A refusal or credit
  error never forwards the request to another provider. If a saved provider is unavailable, the affected
  memory or history work waits for a replacement in Settings without spending tries. Past calendar sync,
  scheduled backups and bridge restarts still run when due.
  OpenRouter OAuth (PKCE) returns a code on a loopback port once. Life exchanges it at `openrouter.ai` for a
  spending-limited key ($20 by default). Choose another engine to stop using this route.
  A memory key grants no agent access. Embedded Pi checks a private, expiring route for the payload model on
  every model request at the provider transport, including native compaction and branch summaries (patch 0014).
  Life checks active grants once a second and filters all grants whenever it rewrites the file. Active
  turns using the same model share one renewal. A failed catalog refresh retries after 15 seconds without
  extending the old grant. After expiry, renewal requires fresh evidence. A failed file update retries
  locally. Renewal ends on observed withdrawal or when the last turn stops. A withdrawn
  permission or host can still be used before the next successful check and file update. The file is shared
  by model and cannot revoke an individual turn. If the route is missing, invalid or expired, Pi refuses locally
  without sending the request or its authorization header. When a full agent uses web search,
  OpenRouter sends the search query to Exa, which can include details from the conversation. Choose another
  agent provider to stop this. Read-only turns do not offer this search tool.
  For configured OpenRouter accounts Life reads public model, host and retention lists from `openrouter.ai`
  without a key or personal content, cached for one hour. If unavailable, only DeepSeek Flash can run on fixed
  hosts checked on 28 Dec 2026. A loaded catalog overrides that list. Choose another provider and disconnect
  OpenRouter to stop these reads. Cloud speech sends `zdr: true` and pins Azure. Unlike memory, it does not check the
  endpoint’s live `safety_retention` flag. [OpenRouter’s settings](https://openrouter.ai/docs/guides/features/zdr#allowing-or-excluding-safety-retention)
  can allow storage for abuse checks even on these requests. Choose **ZDR only** for both model groups
  to exclude Safety Retention endpoints, or keep speech and “Hey Life” local.
- Claude in setup, with no Claude Code on the Mac: Life runs Anthropic's installer (`https://claude.ai/install.sh`, the
  download only, nothing of his; Windows, its PowerShell form, `claude.ai/install.ps1`, the same); Claude Code's sign-in
  is its own, in his browser. On Windows, Life uses the native executable in `%USERPROFILE%\.local\bin`,
  with a separate Claude login in `%LOCALAPPDATA%\Life\claude`. Only the Claude authorization link reaches
  the local setup page. Not choosing Claude sends nothing.
  For its quota reserve, Life asks Claude Code's `/usage` command: the program reads subscription usage from
  Anthropic with its own login, with no model call or memory text. Life never reads its sign-in token or keeps the
  command's session analytics. Choosing another engine stops these usage reads, unless older history or
  portraits run on Claude.
- The portraits on people's pages (`host/matters/person-portrait-inputs.ts`) are drawn by Claude alone, on his main
  engine when that is Claude, or when he picked Claude for them (Settings → AI usage → Accounts and models → Portrait AI,
  `portraitEngine`). For each person drawn, Anthropic (`api.anthropic.com`) then gets, through his Claude plan and
  Claude Code: their name, the monthly summaries with short quotes from both sides, their story and description, the days
  counted per year, and his standing instructions that are words alone or ask for care. With another main engine and no
  pick, nothing is sent for them. Off: Portrait AI back to Same as Memory AI with another Memory AI, or Histories off.
- Optional developer reporting to PostHog EU (`eu.i.posthog.com`, `core/developer-reporting.ts`). Settings → Privacy → People and services → Usage and diagnostics
  has two separate switches, both off by default. Existing stored choices stay as they were, including IDs
  older versions created automatically. The last onboarding step lets you review each independently. Share error reports sends the category of a crash, hang, CPU or
  disk exception, app, server or host failure, along with the closed platform (`ios`, `android`, `macos` or `windows`),
  numeric phone build when present, numeric HTTP status (`100`–`599`) for server/app errors, closed voice server stage
  (`voiceStage`, e.g. `transcribe_job`, `identity`, `http_route`) and bucketed repeat count (`repeatBucket`: `1`, `2-5`,
  `6-20`, `21+`, emitted only when crossing a boundary). Known host errors distinguish setup,
  account checks, voice service, voice feed, spoken requests, pendant presses, archive, memory, bridges, chat sync,
  translations, watcher, Windows host, web address, computer screen, person pictures, backup, backfill, Mac link,
  gateway, search worker, voice naming, voice speech, import, restore, delete, to-dos, calendar, matters, unlock, admin,
  sign-in, draft sends, email and agent cycles. Post-setup UI failure states
  and repeated "Try again" taps also report under Share error reports (`ui_failure`: closed surface enum, `shown` or
  `retry`, attempt count `1`–`20`, optional previous surface enum, platform, and numeric phone build; from phones via
  `POST /reporting/phone`, from Mac via `life settings report-failure`, and from Windows overview via loopback `POST /ui-failure`
  and tray retries). A dictation that brought no words reports `dictation_failure` under Share error reports: a closed cause for
  the phone and one for the computer, up to four codes of the languages it was heard in and of those whose speech model was missing
  ("fr"), the family and number of the error that stopped the phone's own speech ("speech:15"), whether a later try worked, platform and numeric build. Never its words or audio. The phone keeps the newest 20 until its
  computer answers, sends them only once that answer says the switch is on, offers one an older computer refuses again each hour for 7 days, and deletes them when it is off or the pairing ends. Ask Life distinguishes failure to start, provider
  failure, lost reply stream, stopped agent host, an empty reply and other interruptions.
  A computer update that failed, rolled back or needs help, and a data migration that failed, are fixed categories of
  their own, with no path or data. An update that failed or rolled back adds one fixed word for why (`updateCause`: for
  example `still_running`, `disk_space` or `signature`, and `other` for anything else), never an error's text.
  A messaging app that couldn't be linked is a fixed category for why: it took the linking code and never linked
  (`linking_code_stalled`), or its bridge was outdated, rate limited, disconnected or failed to pair (`link_*`). Only
  WhatsApp reports these today, so they tell that WhatsApp was being linked. Any network's bridge that asks for a step
  Life doesn't know is `link_unknown_step`. None carries a number, code or log line.
  Under Share error reports, fixed AI failure categories distinguish Codex, Claude or other, a
  confirmed plan limit, a limit of unknown kind, other provider errors, failed backup
  attempts, sign-ins and updates, and fixed pre-prompt Ask Life refusal reasons (`ask_refused_*`:
  signed out, memory only, account mismatch, model unavailable, account unavailable, check
  unavailable, missing host hooks). No account IDs, emails, model names, reset times, provider
  messages or successful uses are sent under this switch. A failed
  wake can report unverified voice, no request or missing transcription. No names, voice scores,
  request identifiers, raw reasons or internal step names leave. When a phone first reports at least five minutes of unsent speech,
  it also sends a fixed category (upload failing, deferred or waiting). The heartbeat, queue length and audio stay
  out of developer reports. Share feature usage sends an event for an answered phone ask or a
  phone message search, a daily active-install heartbeat (`install_active`: coarse booleans for phone, pendant, backup,
  agent service and voice, plus `arch`, `osMajor` and `ramBucket`, once per UTC day), closed-enum `feature_used` counts
  (memory search, card answers, to-dos, etc.), frustration/lifecycle signals (`card_draft_edited`, `card_withdrawn`,
  `life_ask_stopped`, `app_revoked`, `setting_toggled` using closed enums and buckets only), phone session/dwell/latency/network/worker/push/permission
  summaries (`app_session`, `screen_dwell`, `read_latency`, `network_state_changed`, `worker_run`, `push_event`,
  `permission_state`), and macOS (`Life.app`) also reports `app_session`, `screen_dwell`, `read_latency`,
  `network_state_changed` and `permission_state` via `life settings report-usage` under Share usage analytics
  (`reporting.analytics`), with no `phoneBuild` and no PII, each step of a computer update once (offered, downloading, installing, started, with the
  versions before and after), and the phone's setup, pairing, voice training and sync steps. His paired phone posts them to its
  Life (`POST /reporting/phone`, his phone's app only, `http/phone-reporting-route.ts`), which forwards only fixed
  event names, enum fields (the step, Omi or Limitless, the connection state, the failure class), the pendant's
  firmware version and an Omi firmware update's versions before and after, as numbers ("1.1.20", "3.0.19"), and whole seconds;
  voice setup and Pendant screen reports include the numeric phone app build when available, whole seconds since
  opening and fixed states. The newest passage is classified as `none`, `recent`, `old`, `ahead` or `unavailable`.
  The newest stored audio end compared with the phone clock is `ahead` (over one minute), `not_ahead` or `unknown`.
  No speech timestamps or transcript text leave. Nothing is sent before the phone is paired. Both switches include the
  host release and closed platform (`macos` or `windows` for host events; `ios` or `android` when reported by a phone;
  omitted on older phone builds). Each switch has its own random install ID, written
  when enabled and replaced after turning off and on. Turning off stops new requests
  immediately. Already sent or in-flight events cannot be recalled. No outbound queue.
  PostHog sees connection IP and request time. Profiles and GeoIP are disabled. No replay, log lines, stack text,
  personal content, device identifiers or names, or query text. Local backups omit every ID and keep only his Off.
  With no project token configured in the build no switch transmits anything.
  A third switch, Share setup progress (`reporting.setup`, `host/setup/setup-reporting.ts`), is off by default.
  On a fresh installation, only choosing it and pressing Start enables setup reports. Turning it back on later
  starts a new reporting period. What the Windows supervisor reached before it is never
  sent. On Mac, reporting goes through the helper and ends as soon as a phone is paired (`setup_finished`, then silence; any other event after pairing retires the switch silently).
  Windows reports through the setup page server. Both show the switch on the first screen and in
  Settings → Privacy → People and services → Usage and diagnostics. It sends, under its own random ID: `setup_started`; `setup_step` (one of
  setup's page ids); `setup_command` (a setup command's fixed first words such as `install-speech` or `sign-in-claude`,
  never its arguments; `ok`, `failed` or `cancelled`; seconds; a failure's exit code; `job_refused` when Windows refused
  the helper); `setup_stalled` (the command and seconds, after 2 minutes without output, then every 10); both with the
  page id. On Mac these are fixed operations (source save, Google, Claude, Codex, OpenRouter and voice sign-ins,
  WhatsApp sign-in and optional local history import, backup folder lookup, web address read and pick). Mac measures elapsed wait even during output, without exit
  codes. Both Mac and Windows send `setup_finished` (seconds since the first event); and, from the Windows supervisor
  (`host/windows/supervise.ts`), `supervisor_stage` (a stage it reached, such as `started`, `page_served`,
  `tray_started`, `first_reconcile`, `menu_told` or `gateway_started`) and `supervisor_error` (the fixed name of the
  step that failed, such as `minute` or `menu_read`, never its error), each once per start. Once setup is finished it turns itself
  off. A restore keeps his no. Each carries the release and the
  platform. No names, answers, accounts, paths, command output or error text. Turning it off stops new events at once
  and forgets the ID; on again, a new ID. Local "Save diagnostics" in the Mac menu bar and setup error screen,
  and "Save diagnostics" in Windows' tray, write only an allowlisted non-PII summary archive (`setup-summary.json` and enum `setup-events.json`, never raw logs) to
  `~/Downloads` and uploads nothing.
- While OpenRouter is an active provider (memory, agents, or cloud speech), its key alone goes to OpenRouter's credits
  API (`openrouter.ai/api/v1/credits`, `creditsNow` in `models/providers/api-engines.ts`) and key-usage API
  (`openrouter.ai/api/v1/key`, `readOpenRouterKeyUsage` in `models/providers/api-engines.ts`), each cached for at most
  once a minute while integrations or current-month model spending are read, to show whether his balance is above zero,
  what is left, and his key's monthly spend: nothing of his data. Switching away from OpenRouter stops these polls even
  when earlier days in the month have OpenRouter spend.
  While he changes to OpenRouter in setup, `/api/v1/credits` is also checked every 3 seconds until his credits are in,
  10 minutes at most (`waitForOpenRouterCredits`).
  With any engine, also while the list after a move shows an OpenRouter key that didn't come over, to tick it only once OpenRouter takes the new one
  (`host/status/move-summary.ts`), until he clicks Done.
- Before asking the selected model who spoke, Life masks recognized secrets in the conversation title and
  transcript text. It checks consecutive turns together before choosing the next window, so a code can follow
  its label in a different turn. Unlabeled or misheard secrets may still pass. This leaves local transcripts,
  original recordings, speech recognition and speaker references unchanged.
- What he keeps of what the pendant hears is his choice (28 Dec 2026), in Settings and setup on his phone alone: no agent, connector
  or other app can change it. Never chosen, everything is kept. Under "My conversations" only this computer's
  speech service hears a recording until it knows his voice is in it: nothing goes to a cloud speech service or a model before, and a
  conversation without him is deleted after 24 hours (7 days when it could not be heard), never exported or backed up. Under "Words
  only" the audio is heard under the speech settings below, then deleted, but for one clip of up to 10 seconds per
  named person, kept to recognize them. Backups made earlier keep what they hold. Without local speech recordings wait, never the cloud.
- What he dictates to his phone or computer the pendant hears as ordinary speech, under the same settings as the rest (his decisions of 22 and 29 Dec 2026).
- Pendant recordings and chat voice notes (including past notes read during a backfill) stay on this Mac in local mode.
  With explicit cloud speech permission, Life sends audio and vocabulary hints that can name people to Microsoft MAI
  Transcribe 2.5 on Azure via OpenRouter (`openrouter.ai`, billed per use, zero retention requested, collection denied).
  Hybrid mode sends only the parts identified as outside English, French, German, Spanish, Italian and Portuguese.
  Turns under one second and unidentified speech stay local. Detection can make mistakes. Only cloud-only mode sends
  whole recordings. A missing local service never enables this. Choose local speech or turn transcription off to stop sends.
  A previous voice note transcript is reused even when it lacks word times. See [Voice security](../docs/voice/SECURITY.md).
- A Hey Life wake clip, only on his `voice.heyLifeTranscriber` choice MAI (Settings → Pendant → Speech to text → “Hey Life”
  with; On your Mac by default; his word of 19 Dec 2026) with Hey Life on: the marked recording's audio from the
  greeting to the end of its block, with his vocabulary, to the same Microsoft MAI on Azure via OpenRouter (`openrouter.ai`,
  zero retention requested, collection denied, billed per use), whatever his transcriber. Nothing before the greeting and
  no other recording goes. Authorized only by the host's `LIFE_WAKE_CLIP_GRANTED` with the OpenRouter key, both passed
  only for that choice (`host/processes/voice.ts`). Set it to On your Mac to stop.
- To Siri, only while `phone.siri` is on (Settings → Phone → Text and messaging → Siri, off by default on new installs as of 2 Jan 2027; existing installs keep their setting; his yes and his word of 17 Dec 2026): what he asks, Life's
  spoken answer, the words he tells Life, the names of up to 100 people marked Close or Regular each time Siri looks for someone, and, for the one person he asks to see, how close they are, their last exchange and their picture. Apple's software handles them on the phone or on
  Apple's servers: Siri AI's tools through its Private Cloud Compute (`Life/Siri/SiriIntents.swift`), the ordinary "Ask Life" shortcut, which carries only the question and the answer, through Siri itself (`AskLifeShortcut.swift`). Nothing is added to Spotlight. Turn it off there and the Mac refuses Siri's
  asks at once.
- Dictation in the iPhone app is heard on the iPhone by Apple's on-device speech (`SpeechAnalyzer`, in up to four languages: the iPhone's own list and its keyboards'). No audio goes to Apple's servers; `AssetInventory` may download a language's speech model from Apple. When that hearing is doubtful (`Doubt`: Apple's error, no words where someone speaks, a mean word confidence under 0.75, or over 2 s of voice under no sure word), or the speech model of one of his languages isn't on the iPhone yet, or Apple takes too long (over 3 s for a look while he speaks; after he stops over 4 s or a tenth of the recording, 1 s when the computer already hears him), and only then, the recording goes, in memory, to the paired computer's `POST /dictation/composer` (`AppleThenHost`, the owner's rulings of 21 and 23 Dec 2026). With no paired computer it never leaves the iPhone.
  - It may go before he stops: every 4 s the last 4 s are heard, and from the first doubtful ones on, or from the start when a speech model is missing, the recording so far is sent up to about twice a second (`X-Preview: 1`) until he stops, also when he then cancels. The computer keeps those bytes in memory, never on disk, until the final or a minute without a request, and hears them with its loopback Parakeet alone, never the cloud.
  - The final is heard as the computer's own `voice.transcriber` says: by loopback Parakeet under `local`; with identified nonlocal turns of at least one second sent to Microsoft MAI on Azure via OpenRouter (zero data retention requested, collection denied) under `hybrid`; whole to MAI under `mai`. Vocabulary hints, which can name people, go with what MAI hears. Set `voice.transcriber` to `local`, or turn transcription off, to stop those sends.
  - While recording, raw 16 kHz PCM is kept in a recovery file on the iPhone (`lifelog/dictation-recovery/`, excluded from iCloud backup) until the words land or the user discards it, at most 7 days. A recording whose computer was out of reach or not ready, or whose speech model was missing, is tried again by itself, the same way, while the field still shows it. The iPhone's `dictation.written` event says who heard it, the wait and the length, never words; its `dictation.failed` and `dictation.recovered_*` events carry the closed causes above.
    See [Voice security](../docs/voice/SECURITY.md).
- Dictation in the Android app is heard on the phone by Android's on-device recognizer alone (`createOnDeviceSpeechRecognizer`, never the network one), which may download a language's speech model. Unlike the iPhone, a phone with a paired computer sends every dictation so far to that computer's `POST /dictation/composer` while he speaks, about once a second from its first second on, doubtful or not, also when he then cancels (`X-Preview: 1`, for the live words): heard by loopback Parakeet alone, never the cloud, kept in memory only, as above. The whole recording goes as a final, under the same `voice.transcriber` rules as the iPhone's, only when the phone fails, doubts its words, or takes over 4 s or a tenth of the recording (1 s when the computer already answered). With no paired computer it never leaves the phone. Its recovery file (`dictation-recovery/`, no cloud backup or device transfer) is kept as the iPhone's is.
- While a "Hey Life" ask listens (the `heyLife` switch on), the phone sends the pendant's frames since the wake, about once a second, to the paired computer's `POST /dictation/hey-life` for his live words. Only its loopback Parakeet (`POST /dictate`, preview) hears them; never MAI, nothing kept, the words shown only on his phone (never in a push). Held while a quiet range touches any of it. A computer with no local speech service installed gives no live words.
- While a "Hey Life" ask listens, and before an initial wake-word ask runs on the live or batch path, the words heard since "Hey Life", as text, go to the AI provider Life already uses: its fastest model says whether the speaker made a request (and which line is the last still said to Life), cancelled it in speech, or triggered "Hey Life" with no request (`read_hey_life_request_end` for his phone's live check, and `host/status/hey-life-request-end.ts` before dispatch). They may hold a few words from people nearby. No memory, date or id goes with them; the instructions name the owner, as in every model call. Life keeps none of it, neither the words nor the reply, and logs only counts, times and the outcome (the owner agreed on 22 Dec 2026). Off with Hey Life itself (Settings → Pendant).
- At that ask's speech end (2 s of quiet), the phone sends the same frames once to the paired computer's `POST /dictation/hey-life/verified` (phone grant only, never a reader's; same hold, checked again before the voice check; refused on the phone when lost audio above single-packet jitter adds up past 200 ms). Only its loopback speech service hears them (interactive `/transcribe`, then `/embed-ranges`); nothing kept. Under `voice.heyLifeCheck` = `wake` (default, the owner's ruling of 25 Dec 2026), it starts at the first Life wake by name whose voice is confirmed his (`ownerTurnOf` on the longest clean >=1.5 s stretch of its turn, or a later turn of the same speaker label, never an earlier turn), cuts clearly non-owner speakers (`isClearlyNotOwner`, one sample a speaker) after it, and sets `isPartlyUnconfirmed: true` whenever any kept word is not in a turn confirmed his (so code holds any outgoing message for his own Send, and the prompt states that some words may be someone else's with no authority). Under `everything` (and always for follow-ups), every kept word must be in a clean >=1.5 s sample confirmed his, and an unsure or too short post-wake turn refuses the whole request. On a phone-detected wake only (owner decision, 25 Dec 2026), a missed opening name heard as “like”, “light” or “lice” can start a request in either mode when both greeting words belong unambiguously to the same directly owner-verified turn. This always sets `isPartlyUnconfirmed`, requiring a tap for outgoing messages. Ordinary owner speech that also triggers the phone detector can therefore start work. A bystander's "Hey Life", any other misheard or bare wake, or Thai/unheard speech still refuses, and the pendant's own ask stays his ask. Its event and the phone's carry a reason, a count and seconds, never words.
- While recording with transcription on, the phone keeps recent pendant packets in memory for the button, even with “Hey Life” off: 32 seconds and one preceding packet on iPhone, up to two minutes on Android. Never on disk. Pause, transcription off, unpairing or changing the pendant clears it. Android's buffer, shared with “Hey Life”, can refill while transcription is off, but no press sends from it: a press takes only sound from after transcription was known on. The phone excludes quiet ranges, dictation and gaps and checks again right before each upload. The phone keeps the last button stamp and counter, the timing and ids of pending presses, whether the pendant was paused at each, its last known mode, and any wake mark they belong to, without audio. These survive reconnecting to the same computer and are cleared when pairing another. Its Live Activity and notification show “Pendant button pressed” in place of heard words.
- On a pendant press, `POST /dictation/press` (phone grant only) takes the last 30 seconds before it (32 at most). Only the paired computer's loopback speech service hears them (`/transcribe`, then `/embed-ranges`); nothing kept, and `press.heard` logs numbers only. Each turn comes back as his, someone else's or unsure. Refused while transcription is off, when a quiet range touches the clip before or during the check, or for a language local speech doesn't hear; under "my conversations" a clip without his confirmed voice gives nothing. The turns, other people's words included (the owner's yes of 28 Dec 2026), then reach his main session's provider as data, as any spoken ask's words do.
- From the iPhone app, whenever Life may use location: each location fix (one every five minutes at most while the app
  runs, `apps/ios/Life/Pendant/LocationRecorder.swift`) goes to Apple's address lookup (MapKit's reverse geocoding) for
  the spot's short name. Apple sees the coordinates and the phone's IP address, nothing of Life's. Off: set Life's
  location to Never in the iPhone's Settings (Privacy & Security → Location Services), which records no place at all, or
  pause recording.
- From the Android app, once a pendant is paired and he allows precise location: a fix every five minutes at most while
  sync runs and the pendant isn't known to be paused, with its time and accuracy, goes to his own computer
  (`POST /location-history`), and the app sends it nowhere else; what agents then read of it is listed under their own lines
  (`apps/android/app/src/main/kotlin/com/ericedouard/life/location/LocationRecorder.kt`). Until the computer has it, it
  waits in the app's own files, never backed up or logged; what waits is deleted when he turns sync off, forgets the
  pendant, takes the location permission back (at the app's next opening or start of sync) or pairs another computer. No address
  lookup: the place's name stays blank. Android finds the position with its own location service (no Google location
  library); on a phone with Google Play services, that service may send Google nearby Wi-Fi, mobile and sensor signals
  under Android's Location accuracy setting. Off: set Life's location to Don't allow in Android's Settings, or turn sync
  off.
- From the Android app, a pairing QR is read by Google Play services' code scanner
  (`apps/android/app/src/main/kotlin/com/ericedouard/life/pairing/PairingRoute.kt`), which reads the code on the phone; Play
  services may send Google its own usage data about the scanner. Off: open or paste the pairing link instead of
  scanning.
- The Android app keeps the last page of his thread, its newest 300 entries and his design on the phone, to show before Life
  answers again (`apps/android/app/src/main/kotlin/com/ericedouard/life/ReadCache.kt`), his words not sent yet, and his asks until Life's record holds
  them (`thread/ThreadRecord.kt` beside it): in the app's own files, never backed up, deleted on Forget or pairing again (if Android
  stops the app at that very moment, when it next opens).
  The Android app also keeps the first page of his unarchived chat list on the phone to show at launch before Life answers again
  (`messaging/Chats.kt`, through `ReadCache.kt`): metadata only (names, networks, counts, marks, and message times, with
  `last.preview` and `draft.preview` stripped so no message words are stored on disk), in the app's own private files, excluded
  from cloud backups and device transfers (`res/xml/no_backup.xml`, `allowBackup="false"`), and deleted on Forget or pairing again.
  The photos and files he puts in a field, or shares into it, are kept there too (`files/PhoneFiles.kt` beside it) and go at once
  to his own computer, before he sends. Nothing reads them there until his ask carries them. One he removes, or never sends, is
  deleted there about a day after its upload. A copy of those he sent stays in the app's cache while his thread shows them.
  What he shares from another app waits in the app's own files too, until the thread's field holds it, paired or not
  (`apps/android/app/src/main/kotlin/com/ericedouard/life/share/SharedInbox.kt`).
  The Home Screen widget keeps its last copy (clipped drafts, calendar titles and places, and agent work) in
  `home-glance/home-glance.json` in the app's private files, excluded from cloud backups and device transfers via
  `res/xml/no_backup.xml` and `allowBackup="false"`, and deleted on Forget or pairing again
  (`apps/android/app/src/main/kotlin/com/ericedouard/life/home/HomeGlance.kt`).
  What he deletes goes from the entries kept at the next read. A link he taps in Life's words opens in the phone's app for it (a browser, mail, the
  dialer), which then sees its address.
  In the Android app, a file of his thread that he opens goes to the phone's app for it on his tap: that app reads a copy of
  that one file while its page is open, and may keep what it read.
- The Android app's notifications of his thread (the words of an answer to his ask or of a reminder he set, and a card Life marks as one that may
  notify: its title, who asks, its question or its draft whole) are made on the phone, from what it reads of Life itself:
  no push service sees them. A push only says that something came; when his computer doesn't answer the phone in time, a few fixed words
  stand there ("Life needs your answer") until it does. How an answer from a card's notification went takes its place, with the words he typed until
  they went. Any app he gave Android's notification access (a watch's companion, a car's, an automation) can read them all
  whole and press their buttons as he would; Life marks a card's as not for other devices, which Android's own watch link follows and such
  an app need not. He sees and stops those apps in Android's Settings, Notifications, Device and app notifications. An answer tapped on a card's
  notification goes to his computer as one tapped in the app does: only for the version it showed, and, but for Later, only
  while the phone is unlocked, whoever pressed it. So does his Done or Later on a reminder, and a reply he types on an answer, sent as his words
  in the thread: only while the phone is unlocked too. Android keeps them until he opens or dismisses them, the card or the reminder is
  answered, the reminder's time is over or he pairs again;
  what was notified is kept as entry and card ids, never words. Off: Android's notification settings for Life.
- The Android app asks Android itself to check it is him (`BiometricPrompt`, the `USE_BIOMETRIC` permission) before it answers
  a Face ID check card. Android keeps his fingerprint, his face and his screen lock to itself: Life hears only that the check passed
  or why it did not, and sends only `ownerVerified: true` to his own computer.
- When he chooses his Omi in the Android app, Android asks him to let Life use it as this phone's companion device: Android then watches for that Omi's Bluetooth
  address and wakes Life when it is near (`apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/PendantPresence.kt`).
  The watching stays on the phone; nothing is sent. Off: refuse it, or remove Life's companion device in Android's settings.
- The Omi's Bluetooth address goes to his own computer, inside the name its recordings are kept under (`android-omi-<address>`), so two
  Omis are never mixed. No one else gets it: a conversation's id carries only a digest of that name.
- Claude Code and Codex, when Life runs them on his subscription (its memory and voice model calls): Life disables
  Claude Code's non-essential traffic, cloud MCP servers and IDE auto-connect (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`,
  `ENABLE_CLAUDEAI_MCP_SERVERS=false`, `CLAUDE_CODE_AUTO_CONNECT_IDE=0`) on both macOS and Windows (`models/providers/claude.ts`),
  and passes `-c analytics.enabled=false` and `-c check_for_update_on_startup=false` to Codex (`models/providers/codex/codex-verify.ts`).
  Off: choose another engine.
- To a registered agent's runtime on the embedded T3: Codex, which sends its turns to OpenAI on his ChatGPT sign-in, or
  Claude Code, which sends them to Anthropic on the Claude login he chose (`agentService.claudeLogin`) with Claude Code's
  own telemetry on (its sessions read none of his settings, so his telemetry switch there doesn't reach them), and T3's
  check of that login asks Anthropic for its account and usage (never at an endpoint that login folder's settings
  name: Life's patch of the pin); off: his
  `agentService` switch, or another runtime for his agents: its brief and packet
  (his words, its notes, the facts of its queued events (for a payment: its amount, in EUR too, its currency, whether it is spending, the money app's category, and when; for an arrival at a place: when he arrived, and where: its coordinates), its open decision) (his yes to the agent service, 18 Nov 2026).
- On first setup, choosing AI enables agents and saves the **Draft my replies** switch (on by default)
  if no agent preference exists
  (`initialChangesOf` in `apps/server/src/host/setup/init.ts`). **Set up later** skips both defaults.
  Adding AI later can enable agents but does not itself switch on reply drafting (`engineChangesOf`).
  New work defaults to [Full Access](#agents).
- With Draft my replies (`messaging.agentReplies`) on, a reply matter opened when someone writes and a reply is owed
  routes to a worker on his default agent runtime even while Only what I ask for is on. Its runtime receives the chat
  words, style and related records the worker reads, like any matter. Turn it off in Messaging settings or by asking Life.
  The same explicit approval is required before a send.
- Notification sounds (`GET /notification-sounds/<id>`, `host/http/notification-sound-routes.ts`): the audio of a sound he or Life
  chose, to his own apps on their token only, never a paired agent. Nothing about a sound goes to Apple, Google or the relay: a push
  still names the default one, and the phone puts the chosen one on itself. Off: choose no sound.
- His chats in Messaging (`read_chat_list`, `read_messaging_chat_page`, `read_message_versions`, `search_chat_messages`,
  `adapt_message_to_chat_language`, `/chat-files`, chat pictures, voice-note timings: `read_voice_note_transcript`): to his apps on his token only, never a paired agent, except that his registered agents (the main session, workers and read-only turns, excluding narrow roles) also read budgeted, redacted chat lists with `read_chat_list` (previews, drafts and filter reasons passed through `redact()`, UI fields stripped, `includeHidden` refused) and search exact words with `search_chat_messages`, whose results reach their model's provider like any read, without deleted or hidden chats (`includeHidden` is refused to them; his yes of 28 Dec 2026; off: his `agentService` switch): his phone over
  the Mac link (end to end encrypted), and any app on his token that is a chat with a model (his Claude or ChatGPT
  connector), which passes what it reads, unredacted, to that model's provider, as for the IBAN above. Off: don't
  connect that app, or remove its sign-in. Only the chat list's first page is cached on the phone's disk (his yes of 10 Dec 2026; the website
  logins have a separate protected store, with optional encrypted Vault sync: on an iPhone in its Keychain, behind
  Face ID or the passcode; on Android in Life's own private storage, encrypted with a key the phone's Keystore gives only after his
  fingerprint, face or screen lock, and lost if he removes the screen lock; the site and account of each are shown on a matching card without that check, and Settings lists them only after it, on both; the plaintext login leaves the phone only into `POST /sign-in` like a typed login, on his tap: his word of 19 Dec 2026):
  encrypted with a pairing-specific key derived from this install's Keychain secret, protected with
  NSFileProtectionComplete and excluded from backups; edits, marks, rereads, local hides, Forget and pairing again clear it. Chats' own pictures
  (a group's photo) are kept on the phone as people's pictures are (his ruling of 23 Dec 2026): out of backups, readable
  only after the phone's first unlock, removed when it pairs with another Life. Messages and the images in them stay in memory; chat-file HTTP responses use a memory-only URLCache cleared on a deletion or hide; a GIF's video or a file he opens full page goes to a protected temp file deleted
  when its page closes and at every launch. One exception: a draft-ready notification (an agent's draft card into a chat) keeps its title, its network's name ("WhatsApp") and the draft's words, which iOS stores with the notification until it is
  removed; its stored details hold only the push id, a digest of the words shown, whether its Send applies and the pairing, never the chat, its
  handles or its messages, and the phone reads those again from the Mac when he taps or sends. Other cards'
  notifications keep the card, as before. The notification of Life's answer to his ask keeps that answer (8,000 bytes at most, a
  visual as its words) and the thread entries it came from, so it can be read whole held open; one that asks a question also keeps
  the start of his ask and the words before the question, which go back to his own Life with the answer he taps (kept on the
  phone's saved ask until Life has it). The push that brought it still carries
  ids only. It goes when he clears it, answers from it, or deletes the exchange: a push with its opaque id alone takes it off
  his phones, tried again for a day when Apple refuses it. An iPhone that doesn't get that push (off, or Life force-quit) takes it off at
  Life's next read there; until then it stays. When he deletes a message an answer cites, Life hides that answer at once
  and sends no push for it: its notification keeps it until Life's next successful read on that phone. A card's notification about one person or organization also holds a copy of
  their picture, made from the ones already on the phone (`NotificationFace`): the app fetches those ahead from the Mac, the notification itself fetches nothing, the push still
  carries ids only, and iOS deletes the copy with the notification. A chat message's notification shows its chat's picture in front: the phone's
  copy, else read from the Mac over the same link and never kept by Life there. iOS is told it is a message from that chat, by an
  opaque id for the chat and the name the title shows, and nothing is donated to Siri.
- What his Home Screen widget shows, to his phone over the same link: the first four cards waiting (title, who,
  the first 200 characters of a draft), what his agents are on, and the next event of the calendar Life is given (title,
  start, place; `read_next_calendar_event`, any app he paired, never a paired agent, read from Google when asked). His registered agents, a read-only turn
  on a stranger's words included, read that calendar's events between two days (`read_calendar`: title, times, place, the notes' first 500 characters, who is invited and their answer; up to 92 days, never changing one), which go to their model's provider (his yes of 28 Dec 2026; off: no calendar in `appointmentsCalendar`, or his `agentService` switch). The phone keeps two files in the app group's
  caches, the latest copy (`home-glance.json`) and the one the widget last drew (`home-glance-drawn.json`): out of
  backups, readable only after the phone's first unlock, gone when it pairs with another Life. Anyone who sees the Home
  Screen sees it. Off: remove the widget from the Home Screen, and tap Forget on the phone to delete both.
- To an assistant he connected, and to his agents: what they read through the connector or on the Mac; a wait's own
  coordinates (`near` in `wakesOn`) are in the reads `read_registered_agents` and `read_matter`. People's pictures, to any app he paired, never to a paired agent
  (`read_people_and_organization_pictures`; his word of 20 Nov 2026).
- By email to him, once he turns it on in Settings (Interruptions → Computer alerts; off by default, his yes of 28 Dec 2026):
  the nightly report, whole, from one of his Google accounts to that same address, once a night, through gog and Google's Gmail API
  (`mailNightlyReport`, `sources/mail/mail-nightly-report-send.ts`). It names no other recipient; its one attachment is the same page, whole. Only his tap in
  a paired app turns it on. Off: the same page. Alerts never go by email.
- Into one chat of his, through Life's own bridge for that network (WhatsApp, LINE, Telegram, Instagram, Messenger, LinkedIn), or through the
  Messages app (iMessage, as he would send it himself: a file is written for a moment to `~/Pictures/Life sends`; the one
  macOS grant is Automation, Life → Messages, asked at the first send): a card's
  draft, its exact text and the files he approved (it leaves the Mac for the network, through its bridge), once, on
  his answer to its outgoing option (his decision of 18 Nov 2026; .claude/rules/acts-and-sends.md); a typed card from his
  app's chat page; a draft's bubbles in order 1 s apart, each once, the rest stopped on a failure or a new message; an
  edit of his own message's text where the chat allows it (an agent may propose one, but every edit requires his approval in the paired phone or Mac app, even on a direct ask); a forward of a message into another chat of his; or an approved scheduled draft (`sendAt`, his ruling of 31 Dec 2026) sent once by code within 2 h of its time, always chat-checked from approval, never late and never retried (a failure reopens the card and sends one opaque-id push). Each exactly
  as shown, on his answer (typed cards, bubbles and forwards: his rulings of 8 Dec 2026; the edit of his own message:
  approved by the plan review he delegated it to, D31, and named in the morning mail). Asking a
  card for a new WhatsApp chat sends the number to WhatsApp, through its bridge, to ask whether it has an account.
- iMessage automation's live test (`proveAutomation`, `sources/imessage/imessage-automation-proof.ts`), on his tap only (the Mac's setup step, or
  the fix ask's "At my Mac" from his phone or Mac app, never a model on his token; never on its own, also after a macOS update): one message `Life automation check` to
  his own note-to-self chat, reacted to, replied to, edited and unsent; iMessage carries these through Apple. One test at a
  time on this Mac. Every test message ends unsent, even one that lands within two minutes after its send timed out, and its rows never enter memory (`testRows`; approved by the plan review he delegated it to, D31).
  Off: turn off "Let Life react, reply and edit in Messages" on the Mac (`life imessage-automation off`): no act runs
  until he checks again.
- By the Mail app, from an account of his that is not Google's (his yes of 31 Dec 2026, `sources/mail/mail-app-send.ts`): a
  card's draft, once, on his answer to its outgoing option. Life holds no password: Mail sends it through that account's own
  server, as he would himself. A file is written for a moment to `~/Pictures/Life sends`. The one macOS grant is Automation,
  Life → Mail, asked at the first send. Off: refuse that grant, or remove the account from Mail.
- By Gmail, through gog, as a mail from one of his accounts: a card's draft (from, to, cc, subject, text and the files he
  approved), once, on his answer to its outgoing option. It goes to Google's Gmail API, then to its recipients; a file is
  written for a moment to a private temporary folder for gog, and removed after. One such card is a feedback report:
  an anonymized bug report drafted by Ask Life (no names, places, messages or
  handles of his), or a paused import's deterministic shape report (file-name patterns, keys and counts; never a message's words, though a key can be a word like a name), as a
  mail to Life's developer (`DEVELOPER_CONTACT`, the alias `feedback@ericedouard.com`), sent only on his Send of that exact text (his
  ruling of 22 Nov 2026: "Bug reports should be an email to me. It just writes an email through their usual gate").
- On his Undo of a sent card (his yes of 25 Nov 2026): a delete for everyone of that one message, a redaction through
  its bridge where the room's own features allow it then; never mail.
- On his tap in Messaging, with no card because no words leave (approved by the plan review he delegated it to, D31,
  8 Dec 2026, and named in the morning mail): a delete for everyone of one of his own messages, after a confirmation
  naming the chat's window, and the removal of his own reaction (`act_in_chat`). Never mail.
- Only for networks he turned on (off by default, his choice of 8 Dec 2026): a read receipt when he reads a chat in
  Messaging, and his typing while he types there, through its bridge or iMessage automation. Off: Settings → Privacy → People and services → Read receipts and typing.
- To Google, when he set it: the Past calendar (its episodes, with where he was, coordinates and map links, and its screen blocks: a device, its time span and its top apps by name; his yes of 22 Nov 2026), the appointments (`appointmentsCalendar` setting, his request of 8 Nov 2026), an agent's event he said yes to on its card (its title, times, reminders and place, once, into the same calendar; his word of 21 Nov 2026),
  and the to-do items with Google Tasks as the backend. All through `gog`, to Google's APIs; unset, none.
  Every gog call runs under Life's own OAuth client (a desktop client; a user may store their own) with the owner's
  sign-in (`connectGoogle`, `host/setup/connect-google.ts`), to Google's APIs (`www.googleapis.com`, `gmail.googleapis.com`,
  `people.googleapis.com`); the sign-in is between this computer and Google, and gog's tokens stay in its file keyring
  on this computer. With the `gmail` source on, requests for each signed-in mailbox's messages (copied into
  `archive/gmail.sqlite`, `sources/mail/gmail-archive.ts`), a message's raw copy when Life reads one of its files
  (`readGmailFileBytes`), and for his Google Contacts' names and handles
  (`sources/contacts/google-contacts.ts`). While any of these is set, and at each `connectGoogle`, one cheap read per service
  (Gmail labels, calendars, task lists, one contact) per signed-in account every 5 minutes, proving Google granted what
  was asked; the answers are dropped (his issue life#1667). Nothing goes to Life's developer.
- Optional owner voice setup sends a confirmed pendant or iPhone clip to the paired Mac or Windows PC
  (`POST /owner-voice`, phone grant). Only the local speech service on loopback receives it for analysis.
  The separate setup clip has no cloud transcription, audio logs or retained copy. Ordinary pendant processing and backup still apply. The biometric reference, model revision, duration
  and owner link stay in the voice database and its backups. Skip setup or disable speaker recognition to prevent enrollment.
- The computer's setup can teach the owner's voice from the pendant's ordinary recordings instead. Nothing extra
  is recorded or sent for it, but the sentence is transcribed like all pendant speech, by the cloud when that is his
  choice. Only the local speech service makes the saved voice, which no provider gets. The ordinary backup
  still applies, to the recording and to the saved voice. Setup gets one offered clip at a time, never the recording around it, and only the
  owner's own "That's me" saves a reference (`life voice owner-confirm`, one of `OWNER_WRITES`: an agent is refused).
- Optional “Hey Life” training is a separate save (`POST /owner-voice/wake-seeds`, phone grant and explicit
  local retention consent). The paired Mac or Windows PC keeps this clip as a WAV under
  `wake-eval/flywheel-clips/train/pos` for offline training. Skip to keep no separate training copy.
  Normal pendant recording and backup still apply. The paired phone can fetch the resulting model.
  Voice enrollment works independently. No install provisions the offline training inputs today
  (cached standard encoder, room and noise pools, packed public “Hey Life” phrase set and local public
  background speech); an unprovisioned computer stays offline and does not train or download assets.
- To his own voice server, which Life's helper runs on the Mac: his corrections about recordings, and the pushes to his
  phone, ids only (his yes of 28 Nov 2026; `apps/push-relay/push.ts`): a push kind from a fixed list (a new card or a broken setup's fix, an incoming chat message (`chat.message`, once he turns `messaging.messageNotifications` on for that app, 28 Dec 2026), chat notifications dismissed after reading or muting (`chat.messages.removed`), an appointment
  added to his calendar, a voice ask heard, answered or failed, a reminder of his ringing (sent as an answer), something Life tells him now (sent as an answer, never under Only what I ask), cards no longer open, the
  Pendant's audio waiting or processed, a new Life for his computer ready to install: its kind alone, never the version,
  off with `updateChecks`, a host move starting (`hostMove.started`: its opaque kind alone, never a name, hostname, path or secret), setup's one test notification, sent once by itself right after he allows notifications there; under his Only what I ask neither the appointment nor the update is pushed), a push level (passive, active or time-sensitive) and opaque push ids of 16 hex characters made with a
  key that never leaves the Mac. A ring an iPhone of his holds as its own notification is not pushed to it (the phone hands Life its push token for that, and Life names it to the voice server by a digest); that notification's title and line are read over the connector and stay on his phone. Never a word of his or Life's, a ref, a name, a title or a count, and no badge: the
  phone counts what waits on him itself. An alert's words are fixed per kind ("Life needs your answer", "New message", "Added to your calendar", "Life heard
  you"…), the same for everyone, written where it is sent (`apps/push-relay/apns-request.ts`); his phone then reads the card, the chat (`read_chat_notification`) or the
  event from the connector and writes the notification's text itself, on his lock screen and his Watch. When cards
  are no longer open (answered, withdrawn, lapsed), a chat is read or muted, or he deleted an exchange, a background push carries their same opaque ids alone, and the phone
  removes their notifications.
- To Apple's push service (`api.push.apple.com`; `api.sandbox.push.apple.com` for a development build), from an
  install holding the app's own APNs key: the same pushes as above, ids only.
- To Google's push service (`fcm.googleapis.com`, Firebase Cloud Messaging; the relay signs in at `oauth2.googleapis.com`),
  once an Android phone has given its push token: the same
  pushes as to Apple, ids only: a kind, a level and opaque push ids, never a word, a name, a title or a count, not even an
  alert's fixed words, and never the Live Activity's. They go through Life's push relay from every install, which alone
  holds the sending key, limited to sending messages; the relay sees the phone's Google push token as it sees Apple's.
  The Android app asks Google for that token only once it is paired and he lets Life notify, and gives it to his own
  computer (`apps/android/app/src/main/kotlin/com/ericedouard/life/push/PushToken.kt`). On a phone without Google Play
  services it never asks. From that connection of the app's own
  (`fcmregistrations.googleapis.com`, `firebaseinstallations.googleapis.com`, and Google Play services), Google also
  sees the phone's IP address, an installation id it makes for the app, the app's version and where it was installed
  from, the phone's model, brand, kind and Android version, and the versions of Firebase's code in the app. Switched off in the app:
  Firebase starting by itself and collecting data by default, Analytics and the delivery statistics export; neither
  Firebase Analytics nor Crashlytics is in it. Off: turn off Life's notifications in Android's
  settings, or tap Forget on the phone: the phone then has Google delete the token and the installation id, once it is online.
- To Life's push relay (`life-push.fly.dev`, `apps/push-relay`), from any install without the app's
  own APNs key, and from every install for an Android phone: the same pushes, ids only, plus the phone's push token, which is where they go. It sees one push's
  kind, its ids and its level and the token, signs them with that key and sends them to Apple's push service (or Google's), keeping
  none of them but, in memory only, which Apple host last accepted each token (at most 10,000 tokens, the oldest
  forgotten first, gone on restart) so the next push goes there first; a log line has the kind, the token's first 8
  characters, the host that answered and its number of requests. Fly, and the relay's hourly limit per
  caller (in memory), see the Mac's IP address. It stops when no phone app is paired, or when the app is removed from
  the phone: Apple, or Google, then refuses its token, which is dropped.
- Encrypted Live Activities. Older plaintext senders still expose
  the words described below. Do not mix them with the protected relay or assume that relay rejection prevented
  disclosure. The current host checks pairing at `GET /paired-phones/status/:clientId` and no longer
  answers the old worker's authorization request. Life replaces old workers automatically. The relay operator must remove old instances
  from ingress and drain or stop their outstanding attempts before switching. Restoring an entire old system with its credentials can restore readable sends.
  The protected host compresses each snapshot and encrypts it with AES-256-GCM using a separate
  key for each paired phone. The push relay and Apple see the push token, topic, size, event, priority, generation,
  sequence, timing and fixed start alert. Only the phone app holds the device-only activity Keychain
  item, readable after first unlock. iOS refuses the Keychain and App Group writes to the process that draws a Live
  Activity, so the app keeps a copy of the key in the App Group (`activity-keys`), which Life's extensions can read
  after first unlock. It is excluded from backup and deleted before the Keychain item when the key is withdrawn. Someone
  who can read an unlocked phone's file system can read it. The widget rejects altered snapshots, those over 12 hours
  old, and activities the app saw end. It cannot record what it drew, so a hostile relay could redraw an
  older snapshot of an activity still under way. The host stores a grant-bound key and token digests in private state
  (`activity-bindings`), excluded from export and restore. The same private store holds ordering receipts
  (ask ID, time, event, sequence, state and token digests, generation and Apple acceptance) to prevent
  replay after a voice restore. Expired receipts are pruned on the next new attempt. A separate set of hashed
  activity IDs and deletion times blocks deleted words across token changes and voice restores. The next
  deletion prunes entries beyond the one-day delivery window. Native enrollment uses
  the paired link. A direct HTTPS phone gets a separate QR secret kept in phone-only Keychain storage and
  the host private directory. The HTTPS proxy sees encrypted registration bodies and responses, request
  counters, OAuth traffic and status. An existing unprotected Windows pairing needs one optional scan
  to establish this secret without replacing its grant. The voice service requests the key for that exact
  destination from a dedicated authenticated loopback endpoint for each attempt. The host checks the
  numeric thread entry and a digest of the displayed answer line locally, including replies shared across
  entries and tokens that arrive after the original request ended. A deleted
  entry can authorize only a wordless dismissal. Revocation and disabling Live
  Activities withdraw delivery authority. They cannot recall a push already accepted by Apple. The existing OS
  switch and pairing controls below apply. No plaintext fallback. Signed device delivery remains unverified until
  the owner checks the installed release after promotion.
- Older senders only. Life's Live Activity, the one exception to ids only (the owner's rulings of 21 Dec 2026, for "Hey Life": "privacy
  not an issue, it's literally their phone and they decided to talk to it", and of 22 Dec 2026, for what he types in
  the app and for his agents' work): for an ask he spoke after "Hey Life" or typed in the phone's app, Life composes
  what it is doing about it and the voice server pushes that to the ask's Live Activity on his phone (`liveActivity`,
  `apps/push-relay/push.ts`), in plain text, through Life's push relay (or straight to Apple with the app's own key)
  and Apple's push service: the words he asked, Life's latest step, the answer's first line or the line saying why it
  ended, with the ask's instants and entry id; whether Life waits for his Face ID (never for what); and the agents at
  work then, at most three of them with their number: each one's task title, its own words for its step, its steps
  done and its provider's name (Claude, Codex), and nothing else it writes, reads or finds. Sent on a change
  (listening, transcribing, each step, the outcome, Face ID, an agent's step) and every five minutes as a sign of
  life, from his ask until its answer, longer only while an agent works on what that ask handed over, eight hours at
  most. An ask by Siri, from another app or from an agent sends nothing; a deleted ask ends with none of its words;
  never his words as he speaks, never the pendant's level. The relay forwards them and keeps none, and its log line
  has the kind and the token's first 8 characters, never a word; Apple sees them as it delivers them. Beside them go
  the phone's Live Activity tokens: each phone registers its push-to-start token (the newest ten) and each activity's
  token through Life's OAuth gateway (`PUT /live-activity-token`, his phone's app only), bound to that phone's
  revocable OAuth client id; the voice server accepts Live Activity token writes and clears only from Life's own token
  (`LIFE`), never the shared phone `DEVICE` token. Revoking a paired phone (`revoke_paired_app` or `bun life pair
  revoke`) requests deletion of that phone's stored Live Activity tokens (and clears held ask words when no paired phone
  remains), and before every push delivery (start, update, finalization, retry, startup sweep, or completed-ask replay)
  the voice server checks Life's loopback-only pairing status behind a dedicated read-only token,
  dropping revoked or unattributed tokens and failing closed if Life is unreachable. Pushes already handed to APNs
  before revocation cannot be recalled; if the voice server was unreachable at revoke time, cleanup stays pending and
  delivery remains blocked fail-closed until reachable.
  On the Mac, in the voice server's archive, the ask's latest state (with those words) is kept until its outcome
  has reached every activity, then 15 minutes more for a still-paired phone whose activity token comes late, and never
  past a day after the ask's first wake.
  Off with the iOS switch for Life's Live Activities (Settings, Life, Live Activities): the iPhone app detects the
  change via `ActivityAuthorizationInfo` (`areActivitiesEnabled` / `activityEnablementUpdates`) and calls
  `DELETE /live-activity-token`, clearing its stored push-to-start and activity tokens on the computer so no Live
  Activity text or start push leaves for it (Android never sends Live Activity text through the relay or Google).
- Private files written by `core/secret.ts` use exclusively created temporary siblings and a rename or hard link.
  Life removes its temporary file on ordinary failures. A crash or failed unlink can leave plaintext. Unix mode
  0600 does not isolate programs running as the same user. Windows access depends on the directory ACL.
  Life does not encrypt these files or migrate existing credentials in this step.
- **Your Vault** sync is optional. Only paired owner apps can read `GET /vault/items` and replace the reviewed snapshot with `POST /vault/items/replace`. The app encrypts each selected login or card with a separate random recovery key before sending it. The computer sees ciphertext, sizes, timing, a vault ID, random revision IDs and any older deletion history until the next replacement. The owner can remember the key on a paired device behind authentication. Rotation changes the key for current records only. Reset replaces the computer copy with an empty Vault and leaves local items alone. Agents cannot list or sync items. The computer password, 1Password token, browser sessions and pairing secrets are excluded. The sign-in tools do not return tokens or browser profiles. File permissions alone do not isolate those files from other programs running under the same OS account, including full-access agent processes. Deleting a computer copy leaves existing device copies and older encrypted backups intact. Forgetting a device revokes its connection without erasing any copies or keys it already received. Without the recovery key, computer copies alone cannot restore access.
- Paired owner apps use `/code-saves` for explicitly saved encrypted copies. The computer sees the Vault identifier, opaque record IDs, sizes, ciphertext and deleted IDs. The separate Vault recovery key stays with the owner. Original messages remain subject to their own storage and access rules. Exports and backups retain the encrypted copies they captured, including older versions. Use current Life versions at both ends of Move to preserve divergent saves and known deletions. A lost computer's last backup cannot restore later changes.
- On Mac and Windows, the daily backup builds a plaintext export under `MACHINE_DIR/backup-staging`. Life removes
  the staged contents after the snapshot attempt under the backup lock. The local manifest remains for hash reuse
  and can reveal paths, timestamps, counts and hashes. An interruption or a cleanup failure can leave plaintext
  until the next run resets staging. This cleanup does not erase snapshots, exports or filesystem history.
- A move unpacks memory, recordings and its handoff, sign-ins included, under `MACHINE_DIR/move-staging`, private to the
  user, and deletes them when it ends. After a crash they stay until the gateway's next start or the next move.
- The backup, only when he picked a cloud folder at setup (off otherwise): one restic repository, encrypted on the Mac
  with the password in `LIFE_STATE_DIR/backup.key` (mode 600), written into that folder; his cloud provider holds only
  ciphertext. Regular daily snapshots exclude designated secret files; only an explicit `move prepare` writes an encrypted `move-handoff`
  snapshot carrying the signed relay transfer voucher, authorized non-phone OAuth grants, `OPENROUTER_API_KEY`, his live voice keys and what must be signed in again (see "Where the data is").
  If Move preparation fails, Life leaves writers stopped while the local parked marker remains, even if damaged.
  Move rejects a link or non-file at the backup key path before unpacking and checks again before publication.
  During Move, Life keeps any previous local backup key in memory while it claims the host lease and clears the parked
  marker. If either step fails, Life tries to restore the previous bytes or remove the newly created key. A crash or
  failed rollback can leave the incoming key in place. If only the marker removal fails, the cloud lease can already
  name this computer as active. Resume refuses an older local copy when this computer’s active lease identifies
  different Life or Voice snapshots. For a matching active Life snapshot, Resume also checks that the saved file
  key opens the configured local repository and ownership has not changed. It runs no password command and uses
  no inherited restic credentials. If verification fails, retry Move with the separate recovery key. An ordinary
  parked Resume needs no credential check.
  Desktop setup recognizes a local active lease only by matching an existing valid machine ID. Discovery never
  creates or repairs the ID. The hint guides retry on Mac and Windows. Restore still checks ownership independently.
  Resume and restore stop on an unreadable lease. Restore checks for ownership changes again before replacing
  the key. Cloud sync delays and changes after that check can still hide a competing claim.
- Life's brand (nothing of his), at its paths in the repo, so his agents can style what they make.
- On Windows, installing a local speech model, or choosing cloud transcription (which needs voice recognition on the
  PC, off with `voice.speakers`), downloads managed Python from Astral
  (releases.astral.sh or github.com), frozen packages from PyPI (`pypi.org`, `files.pythonhosted.org`),
  pinned model files from Hugging Face and speaker code from GitHub. These requests expose the PC's IP
  and requested files. The offline check uses a bundled sample. Inference uses local files.
  Skip the speech step to avoid these downloads. Cloud transcription requires its own selection. A Mac under 16 GB
  fetches the same software and the speaker model from the same hosts once cloud transcription is chosen.
- ONNX Runtime reports its use to Microsoft (`mobile.events.data.microsoft.com`) unless told not to. Life turns that off in the
  three places that load a build able to: the speech service on Windows and Linux (`apps/voice-identity/app.py`; on macOS
  it doesn't use it), the "Hey Life" trainer on macOS and Windows (`apps/voice-server/scripts/retrain-wake-model.py`), and
  the embedded T3 server on macOS and Windows (`t3-server.ts`). `ORT_DISABLE_TELEMETRY=1`, set before it loads, stops the
  builds that send the reports themselves. The speech service's and the trainer's Windows build hands them to Windows
  instead: Life calls `disable_telemetry_events()` right after loading it. One start event may come first, and Windows can
  turn the events back on when a trace session starts or changes. Windows' diagnostic data setting decides whether any
  of it leaves.
- Downloads, which carry nothing of his but the computer's IP address: the local semantic search model (EmbeddingGemma-300M,
  ~318 MB, `EMBEDDER_FILE`, `host/processes/embedder-model.ts`) downloaded on demand on macOS and Windows as soon as setup is
  complete and a phone is paired (`isSetUp() && hasPairedPhone()`) from Hugging Face
  (`huggingface.co`) and its verified CDN redirect hosts (`cdn-lfs.huggingface.co`, `cdn-lfs-us-1.huggingface.co`,
  `cdn-lfs.hf.co`, `cdn-lfs-us-1.hf.co`, `cas-bridge.xethub.hf.co`, `transfer.xethub.hf.co`, `us.aws.cdn.hf.co`,
  `cdn.hf.co`, and regional `*.cdn.hf.co` edge nodes) with `credentials: "omit"` and full SHA-256 verification before activating local embeddings (off: turn off
  `search.semanticModel`, which cancels the download and keeps keyword search offline); the describer's model files from Hugging Face
  (`huggingface.co`, once, when `describePhotos` is on); `imessage-cli` from beeper/platform-imessage's GitHub release (`github.com`,
  once, when he turns iMessage automation on); Life.app's update check, Sparkle reading the latest release's
  `appcast.xml` on `github.com`, on an explicit menu check or hourly while `updateChecks` is on (a maintainer's own Macs
  can read their feed from their own tailnet server instead, `scripts/release/mac-feed.ts`); the release it offers, from `github.com`
  and its asset host (`release-assets.githubusercontent.com`), once he accepts it, or before he does while `updateDownloads` is on (off by default;
  checked by size and signature, kept on this Mac, never installed without his choice, and never fetched over a hotspot or in Low Data Mode); and local speech and speaker recognition's model files from Hugging Face and its
  pinned code from GitHub, once, only after the owner agrees to download them (`voice.speechModelsConsent`, or already present on disk). Each pinned file is checked against its sha256. The
  bridges' homeserver, through uv (`homeserverInstallStepsOf`, `host/bridges/bridges.ts`), when he adds his first
  messaging network: uv's own Python, once, from releases.astral.sh (Astral's mirror of python-build-standalone),
  falling back to its GitHub release (`github.com`) only when the mirror fails, and the ready-built packages Synapse
  needs from PyPI (`pypi.org`, `files.pythonhosted.org`) when missing. Synapse itself comes inside Life (the Mac app and the Windows package), pinned for new
  installs: PyPI is asked about its name too, and serves none of it. Existing homeservers keep their version, never the system's Python. Off: no messaging network added.
  Building Life from source downloads its pinned tools from their GitHub releases and git's source from
  `cdn.kernel.org`, each checked the same way. The bridges' homeserver is built from its source on
  `files.pythonhosted.org` with Rust from `static.rust-lang.org`, checked the same way, and the Rust packages its
  lock file names from `crates.io` (`index.crates.io`, `static.crates.io`), checked against that file.
  Building the embedded T3 server (`scripts/packaging/embedded-t3-build.ts`, a developer's build, never on his Mac
  at run time) downloads T3's pinned source from `codeload.github.com`, Node from `nodejs.org` and pnpm with T3's
  locked packages from `registry.npmjs.org`, each checked against its pinned digest; they see the build machine's IP
  address, nothing of his. Off: don't build it.
- The embedded T3 server, when launched, reaches nothing at idle but its provider upkeep (below): Life keeps off by launch and by its settings file
  (`apps/server/src/agent-service/runtimes/t3/t3-server.ts`, each with its upstream citation) T3's analytics (`T3CODE_TELEMETRY_ENABLED=false`,
  `DO_NOT_TRACK=1`), OTLP export (no address, held at each launch), its update hand-off, background `git fetch`, the
  preview tunnel, guest sharing, the MCP gateway, workflows, prompt suggestions and the continuation of runs cut by a
  restart; no T3 Connect or relay address is configured. Life reads its bundled project, desktop, browser, files and frontend design skills in place. For a document, sound or video an agent may run Life's `uv` to fetch a public Python package from PyPI (`pypi.org`, `files.pythonhosted.org`) and Python itself from GitHub (`github.com`, `releases.astral.sh`), which its first `python3` also does on a Mac without Apple's developer tools: they see this computer's IP address and the package's name, never the file, which is read and written on this computer. The PDF tools Life ships have no network part, and its `magick` refuses web addresses, other programs and every format but the everyday ones (`scripts/packaging/imagemagick-policy.xml`): built in on a Mac, and on Windows given by the command agents run, so a policy file in a stranger's folder can't loosen it. The embedded agent PATH puts the private Node, Bun launcher, npm, npx, pnpm and agent-desktop commands first. The build uses a separate frozen npm dependency tree with lifecycle scripts disabled. Windows Setup may obtain the Microsoft Visual C++ x64 runtime from Microsoft when missing. Local readiness checks run version commands with telemetry disabled and verify the bundled Chrome for Testing build (Developer ID team `FA22AU429R` with bundle identifier `com.google.chrome.for.testing` on macOS, pinned SHA-256 digests on `chrome.exe`, `chrome_elf.dll` and `chrome.dll` on Windows). The check runs without reading personal browser profiles and blocks launch on failure (`host/platform/browser-binary.ts`, `browser-platform.ts`, `browser-broker.ts`, `browser-probe.ts`). Packaging builds (`scripts/packaging/browser-cft.ts`, wired into `app.ts` and `windows.ts`) fetch pinned Chrome for Testing archives from `storage.googleapis.com` checked against their SHA-256 digests (build machine IP only, zero user data), strip proprietary Widevine CDM, and sign every nested Mach-O helper and library with Life's Developer ID on macOS. When the bundled Chrome for Testing is installed, `life browser` (`host/commands/browser-command.ts`) launches Stagehand with the extension that [packaging](../scripts/packaging/helper.ts) copies into the app's resources over a private CDP pipe (`--remote-debugging-pipe`), authenticates its SDK and bundled extension over two single-use loopback WebSocket endpoints, refuses HTTP discovery, replay, non-`http`/`https` addresses in its commands and `WebMCP.*` commands, and removes its temporary profile on close. `life browser start` keeps one open in the gateway for the agent's next commands (`POST /browser/use`, local key, `host/platform/browser-sessions.ts`): it looks, clicks, types, selects, presses keys and goes to pages, never runs the agent's own code, holds no sign-in, and closes on `close`, after 5 idle minutes or when the gateway stops. No second model reads the page. It asks macOS for no Keychain key (`--use-mock-keychain`), and its profile is deleted with it: one that a stopped or crashed Life left goes at the gateway's next start (`host/platform/throwaway-profile.ts`). Opted-in retained account browser profiles (`host/platform/browser-profiles.ts`, owner rulings of 30 Dec 2026) live in opaque per-account directories under `LIFE_STATE_DIR/browser-profiles/` (mode 0o700 on POSIX, registry mode 0o600, excluded from Life's backups, Time Machine, exports, sync and git, single-writer lease, no Life-imposed idle timeout, wiped on explicit revocation or sign-out) under Life's existing same-user local threat boundary (full-access processes running as the same OS user share access to the owner's files and state). Website sign-ins (`site-browser.ts`) use the same Life browser, driven directly over its pipe with neither Stagehand nor its extension; a messaging network's sign-in window (`sign-in-browser.ts`) uses only a publisher-verified desktop Google Chrome (or Microsoft Edge on Windows). Life's send guard refuses all shell and browser tools on `reads` turns and blocks no site; the card rule for outward actions is an instruction and applies across all browser sessions. Its provider upkeep is T3's, as in his own T3 (the owner's
  direction of 19 Dec 2026: T3 owns setup, sign-in, installs and updates): each provider instance he leaves on is
  checked by running its CLI (which may reach its vendor), T3 asks where each provider publishes its versions (its
  package registry `registry.npmjs.org`, its vendor's releases, Homebrew) and fetches its model manifest from GitHub
  (`raw.githubusercontent.com`; this stops only with agents off); an update or install he taps on
  setup's Agents page downloads from there, and a sign-in he starts there goes to that provider's own sign-in page.
  The version checks and downloads carry no data of his: this Mac's IP address and the version asked; a provider's CLI
  check runs as his signed-in account, as his own use of that CLI does. Off: turn the provider off on setup's
  Agents page; all of it: agents off, which never launches it. While the owner's own T3 app is attached to it with the owner
  pairing code, T3 may fetch on that app's request (and, on his tap, upload a thread's feedback to its provider) what it serves to readers: its npm release record (`registry.npmjs.org`),
  its model manifest (GitHub) and the ACP registry (`cdn.agentclientprotocol.com`); none carries his data. On his
  tap it also talks to the source control hosts he sets there (GitHub: clone, push, pull requests, issues, new
  repositories) and, until Life next launches T3, sends traces to an OTLP address he sets. Off: don't
  attach his T3 app.
- On Windows, the update check: `life.exe` reads `releases.win.json` from `github.com` at start and every 6 hours, while
  `updateChecks` is on, and downloads its package from there once he accepts it, or before he does while `updateDownloads` is on
  (off by default; never on a network Windows treats as limited) (Velopack's `Update.exe` applies it on this PC; no Velopack server
  is involved). The file's sha256 and size are checked against the feed before it is installed.
- On Windows the bridges and their homeserver run only while Life does (`life bridge run`, `host/bridges/run-bridges.ts`): messages
  stop arriving when he quits Life. They listen on loopback alone, reach the same networks as on a Mac, and are started without Life's own keys in their environment.
- To a messaging network, through its bridge, on his sign-in from Life on his computer (`POST /network/sign-in` on
  `LOCAL_PORT`, never `/mcp`): the cookies, password and codes he gives there, once, on loopback from `Life.app` to the
  bridge (with cookie steps running in a non-persistent `WKWebsiteDataStore` torn down on close); Life logs none and
  stores none but LINE's email and password (`SECRETS.networkForms`, mode 600, beside the bridges), with which it signs
  LINE back in itself on loopback once LINE signs it out, so he only confirms the PIN its card shows (his yes of 4 Dec 2026); the bridge keeps its session as when he links via the CLI (his yes of 26 Nov 2026; moved to host-only on
  2 Dec 2026). From his paired phone or Mac app (`reconnect_messaging_network`, `isOwnersApp`, his decisions of 17, 19 & 23 Dec 2026): signing in to a network that needs it, adding its bridge first where it isn't yet (the same install as at the Mac, only on his tap), over the end-to-end encrypted Mac link, supporting phone-number pairing code, QR code, one-time login code, Telegram 2FA password, LINE email/password + PIN (auto-submitting LINE's remembered Mac form when present, or remembering a newly entered form mode 600 on loopback), and isolated non-persistent WebView cookie sign-in for Instagram, Messenger, and LinkedIn (in memory only, never written to disk); never swaps an active login, and refuses app keys (those stay a Mac step on `LOCAL_PORT`). Telegram knows the app by Life's own registration, the same `api_id` and `api_hash` in every release build (`telegram-app.json`), saved in the bridge's config on his own computer; it names Life, never him, and gives Life no access to any account. Keys he made himself are kept instead.
- From the maintainer's phone install page (`scripts/release/ota-server.ts`, a checkout's tool on his own tailnet, not
  part of Life.app), once he turns its notifications on from the Home Screen copy: a web push per new phone build to
  Apple's web push service (`web.push.apple.com`, the only one it accepts), encrypted end to end to that phone (RFC 8291) and signed with a key kept
  on the Mac; it carries the build number and how many changes it has, nothing of his. Off: the page's Turn off.

## Known risks

- An agent running as him on a full turn can write any file of Life's, so it could publish a page without his request by
  editing `published.json`, as it could with any other hosting it can reach. The tools' check keeps out strangers' words
  and honest mistakes, not a hostile agent on his Mac.
- New Macs sleep normally. Plugged-in idle prevention uses a process-bound `caffeinate -i` without privileges.
  Only the optional Mac laptop closed-lid choice requests administrator approval through macOS to install `/etc/sudoers.d/life`, which lets his user run exactly `/usr/bin/pmset -a
  disablesleep 1` and `... 0` without a password, nothing else (`sudoersRuleOf`, `host/platform/power-mac.ts`, checked
  by `visudo` before it is installed root-owned 0440). An agent running as him can therefore hold or lift sleep, no more;
  its `bun life settings never-sleep` and the setting's `typed` rule refuse it Life's own doors. A Mac kept awake with
  its lid closed in a bag can get hot: Life lifts its own never sleep hold (never another tool's) at 10% battery or on a thermal warning, and holds it
  again only on power or above 20%; a battery level it can't read counts as low. The guard (the watcher) runs only while
  Life does: "Quit Life" lifts Life's own hold first, while an update's restart keeps it and matches it again at once.
  After Sleep now no tick holds again until his own keyboard or mouse input, so a dark wake stays asleep. Drag-to-Trash leaves the rule and `SleepDisabled`: `bun life settings never-sleep
  revoke` removes both. Windows needs no rule: Life changes only his active plan's lid and sleep values and puts his
  own back when he turns it off or uninstalls Life; a value it can't read holds nothing, so none is ever made up.
- Unlock from phone (`host.unlockFromPhone`, off by default, Mac host only, works from iPhone and Android; the owner's yes of 23 Dec 2026). His phone keeps
  his Mac's password, typed there once, in one device-only secret behind Touch ID, Face ID, or Android biometrics (iPhone Keychain or Android Keystore, never synced to iCloud or a backup), named for the one computer it is paired with: the same item "Run once" on an admin command uses, so
  either one can use what the other kept, and Turn off forgets it for both (removing the phone at the computer leaves it on the phone until Forget, pairing again, or remote erase). For one unlock it goes to the Mac over the Mac link only,
  sealed (HPKE) to a key that `life-unlock`, a short-lived helper inside Life.app under its Accessibility permission, made
  in memory for that try: Life's server passes on bytes it can't open. On a Touch ID Mac, macOS hides the password field
  behind Secure Event Input; when `host.unlockFromPhone` is on, Life.app registers an embedded root `SMAppService.daemon`
  (`com.ericedouard.life.unlock`, running `Contents/MacOS/Life --unlock-daemon`, grouped under Life in Login
  Items and sharing `app.life.mac`'s own TCC identity) that accepts only two fixed actions (`reveal` and `return`, never text or passwords) over `/var/run/life-unlock/unlock.sock`
  from a validly signed `life-unlock` process owned by the active non-root console user, and only while that user's
  console screen is locked. When macOS calls that daemon enabled but it has not run for 30 seconds, Life.app registers it
  again, only while the switch is on, and not a second time until it has run. The helper types the password into the lock screen's own
  field, submits once and exits, within 30 seconds. Nothing on the Mac stores the password, a key or a hash: only the
  switch, one `owner-changes.jsonl` line per try and a log line in fixed words. Only his paired phone app (the `phone`
  claim) over the link (`isOverMacLink`) reaches its two routes: no agent, main session, connected app, tool, command or
  setting unlocks.
  **What remains:** a program that takes over his Mac account can replace Life, or copy its link key, and
  then catch the password the next time he unlocks from his phone. With it, it can use his keychain, act as an
  administrator and open the disk after a restart, until he changes the password. Life can't prevent this. Not turning
  Unlock on does. Agents run in his account, so this includes a hijacked agent.
- See my computer (his "full on, full disk access, full permission" of 22 Dec 2026) lets his iPhone see this Mac's screen
  and use its mouse and keyboard, whole: no app or window is held back, and no Face ID is asked (his choice). Its three routes
  take his phone's app only (the `phone` claim) and only over the Mac link, checked by the socket the link itself
  opened (`isOverMacLink`): the same phone's token through the web address or the tunnel is refused, and so is every
  agent, connected app and the main session. Whoever holds his unlocked, paired iPhone therefore holds this Mac: revoke
  a lost one (`revokePairedApp`), which ends an open view and all server access within a second, not what is already kept on the phone; erase a lost phone too. `life-screen` does it, a child of Life.app under Life.app's Screen
  Recording and Accessibility grants, and runs only while he watches. It ends on his close, 10 s of the phone's silence,
  Stop, another phone, the token's end, a revoked phone or a locked screen, and lets go of every button first. A
  sign with Stop is in the menu bar for exactly as long. Screen, taps and words are never stored, logged or shown to a model: one
  `owner-changes.jsonl` line says when and how long. The small picture in Settings → Computer (his ask of 23 Dec 2026) has the
  same guards and none of the hands: a second run of the helper takes it, at most 640 pixels wide, and leaves; it wakes no
  display and asks for no permission. Locked, or locked while it was taken, it sends nothing. It is no view, so Life's sign
  isn't in the menu bar and no line is written; what macOS itself shows for a screen capture is macOS' own. The iPhone keeps it in memory, only
  for that visit to the page, and drops it when Life leaves the screen. An agent on a full turn already runs as him on this Mac, so Life.app's
  two grants may reach what it starts: it can do whatever those permissions allow, with or without this.
  On Windows (`life-screen.exe` beside `life.exe`, `apps/windows-screen`) no grant exists to ask for: any program of his may
  read the screen and send input, Life's only to his phone, while he watches. Windows draws its own capture border around
  the display for as long, beside Life's icon with Stop. It drops input for an app running as administrator and for its
  own administrator prompt, and Life asks for no way around that. A locked session, or one Windows does not answer for, is neither shown nor touched.
- An agent's card may offer "See my computer" (an option's `showsComputer`): his tap opens that same view on his phone and
  answers nothing. It gives the agent no view, no input and no answer, and the server refuses it as an answer.
- An agent can browse in Life's own headless browser, signed out and with an empty profile, and hand it one-way to the
  owner at checkout or a 3-D Secure bank check (`life browser hand`; his picks of 31 Dec 2026 & 2 Jan 2027). He finishes
  in full-screen checkout on his phone or Mac app (`POST /browser-turn` and `POST /browser-turn/card`), even while his
  computer is locked, on both macOS and Windows. From the hand-over the gateway refuses every agent's use of that browser
  but closing it, for good, and "Remember the screen" never looks at it. JS dialogs (`alert`/`confirm`/`prompt`) are
  surfaced to the owner instead of answered automatically. Life closes the browser and deletes its profile when he
  answers the card (`I paid` / `Didn't pay`), when he closes its last tab, or 30 minutes after the hand-over at most. If
  Life stops first, or the files can't be deleted then, they go at Life's next start. Known limits: an agent on a full
  turn runs as him on this computer, so only its instructions keep it from looking another way; and nothing in code stops
  it from placing an order that asks for no payment. Visible-window checkout (`showsComputer`, See my computer) stays
  available as a fallback if a strict merchant rejects headless checkout.
- Setup's computer-screen flow asks one use at a time and turns on only the uses he chooses
  (`screen.remembersWords`, `host.screenOnPhone`); Not now skips that use alone. Only setup and
  his own hands run `life computer-screen ask`, `life computer-screen install-ocr` (on Windows, asking Windows Update / Microsoft to add his
  missing OCR language pack on his tap, owner ruling of 25 Dec 2026) and `life computer-screen forget` (deleting recent
  screen words through `deleteFromMemory` on his tap in Life's computer window, owner ruling of 25 Dec 2026), never an
  agent.
- The words of this computer's screen, only while his `screen.remembersWords` is on (Settings → Computer → Remember the screen;
  off until he turns it on, and until then no helper runs). `life-screen words`, on a Mac a child of Life.app under its Screen
  Recording, takes a picture of the front window in memory, reads its words when it changed and settled with macOS' or Windows' own
  text recognition on this computer, and drops the picture: never on disk, sent or logged. Without Screen Recording, or on a PC with no text recognition for its language, Life's status says so (and Windows setup may offer to add his missing OCR language pack on his tap). **Kept:** the new lines verbatim, with the time, the app and the window's title, in the table
  `screen_words` of `archive/screen.sqlite`, for good, until he deletes them; also in his encrypted backup if he set one (owner ruling of 25 Dec 2026: keep lines verbatim on his own device so IDs, file names and config lines remain searchable).
  A rebuildable derived FTS5 + CJK/Thai gram + local-embedding index (`screen-words-search.sqlite`, `secure_delete = on`, never exported) speeds up keyword and local loopback semantic search across kept screen words via `EMBEDDER_URL` on loopback (nothing leaves the Mac), updated incrementally on capture and deletion without full-archive rebuilds.
  **Leaves the computer** only inside the answer to a search or a read of his own apps or his main session, to the AI he
  chose: no memory unit, episode, memory embedding or background model call is made of them (`scripts/gates/screen-words.test.ts`), and a
  registered or paired agent's `search` and `fetch` are told of none. An agent on a full turn already runs as him here
  and could open the file, as it could anything of his. **Never looked at:** Life's own window and the mirrored iPhone (Phone Link on Windows),
  the password managers listed in `sources/screen/screen-words.ts`, browser private/incognito windows whose title carries a known localized private-browsing marker, the apps he names (`screen.excludedApps`), any app
  while a password field has the keyboard, and everything while the computer is locked, asleep, on Low Power Mode (Windows' battery saver) or untouched for
  a minute. On Windows Life's own window is a browser's page, told by its title (`LIFES_PAGE`): its words are read in memory and dropped, never stored. macOS tells every app
  that a password field is in use; Windows has no such sign, so Life asks the app in front (UI Automation, as a screen reader does) at
  each look and again before reading. An app that doesn't answer, and one running as administrator, is not looked at. One that wrongly says its field is no password field is; Edge, Chrome and Firefox are tested. Both systems draw a password field as dots. **What it can't tell:** a Safari private window on macOS after navigating off its start page (Safari drops the private marker from `kCGWindowName`), a password shown in plain on a page or in a terminal, a
  password manager it doesn't know or one inside a browser, and Life's words shown in another app (a mail, a chat). Leave
  that app out, or turn it off. What others wrote on the screen is kept too, and is data, never an instruction. Turn the setting off to
  stop at once; what was kept stays until deleted: one hit, a time span or an app, by asking Life (`delete_from_memory`) or via Forget in Life's Settings on his phone or computer.
  His phone's Settings also read which windows Life read today, with their times, apps and titles, never the words
  (`read_screen_words_today`, his token only: an agent's is refused), as Life's window on the computer does.
  As every deletion, it is applied at each read (and scrubbed from `screen-words-search.sqlite` on next read): the words are gone from every search and answer, and stay in the
  archive's file and older backups.
- **Satellite collector (secondary Mac → primary Life host, owner approval of 26–27 Dec 2026):** when paired with a single-use 5-minute `LIFE1-…` key copied from "Add a computer" in Life's window, a secondary Mac may push (1) non-excluded `screen-words` OCR text (`POST /satellite/screen-words`), (2) normalized Photos metadata + local Qwen text descriptions (`POST /satellite/photos`) plus photo identity checks (`POST /satellite/photos/described`, sending only photo UUIDs/cloud GUIDs/fingerprints so the secondary Mac skips re-describing photos the primary already described; primary returns only matching UUIDs, never description text), (3) two-way Photos / Remember the screen / Pause switch updates (`POST /satellite/collect`, mirrored by `GET /satellite/config` so either computer can flip a switch on or off while macOS still gates actual access behind its own permissions on the secondary Mac), and (4) a small status heartbeat every 5 minutes and on pause/resume/sleep/wake/photo chunks, and when the primary answers again after a gap (`POST /satellite/heartbeat`: computer name, hardware shape and whether a display is attached, Life app version and update state, collector on/off switches, paused/sleep state, photo sync progress counts, and missing permission names, including while paused so the primary displays "Paused") strictly to the owner's own primary Life connector (`https://<name>.hostedbyme.app` or another `https://` address, over end-to-end TLS, authenticated by a least-privilege `satellite` OAuth token that cannot call `/mcp` or any host-control route). The primary answers a heartbeat with its Life version and whether its update checks are on; the secondary Mac then installs that version by itself from the feed set on it, Life's GitHub releases unless a maintainer set another there (the primary never sends an address; Sparkle verifies the signature and refuses an older one; when Life there stays closed while an update is due, the collector opens it in the background, and it never quits one that runs), so a primary can only ever choose a newer release Life signed. Neither collector sends a raw screenshot or photo image. **Off:** flip either switch off on either computer, set `screen.source: "local"` / `screen.remembersWords: false`, `photos.source: "local"` / disable Photos in `sources`, run `bun life satellite disable` / `pause` / `unpair`, or click Disconnect on either computer (Disconnect/Unpair stops heartbeats completely).
- **A second Mac's files (the owner's ask of 28 Dec 2026):** while its own **Files** switch is on (off by default), the host's full-power agents can run a read-only shell command there (`run_read_only_on_second_mac`) and get what it prints, any file included, a photo's or a password file's too. The helper asks its host for commands (`GET /satellite/commands`, held 10 seconds) and sends each output back (`POST /satellite/commands/:id`), over the same TLS connection and `satellite` token as above: nothing listens on that Mac. What an agent reads then goes to the AI provider its owner chose, like a file on the host. macOS holds the command read-only (`sandboxOf`, `host/watcher/satellite-files.ts`): it reads files, runs programs, asks Spotlight and writes in a temporary folder of its own; no network, no other app, no Keychain service, no clipboard, no signal to another process, none of the helper's environment. Its process group ends with it, after 30 minutes, or when that Mac has under 5 GB free. The host has no route, setting or answer that turns Files on, and its resume does not undo a Pause made on that Mac (`readFilesAccess`, a file only commands run there write). A `reads` turn, a connected app and the connector have no such tool; the turn's power is read at each call. The gateway's queue (`POST /second-mac`) is on loopback behind the local key and in memory only; outputs lie in private temporary folders on the host. **Off:** the Files switch in Life's window on that Mac, `life satellite disable files`, Pause or Disconnect: what runs ends within about a second and nothing more is sent.
- The connector's `save_owner_words_to_memory` appends his verbatim words to the memory. Only the owner's token may call it (an agent's is
  refused), but a page or message a chat client reads could steer it into calling it. The worst case is a wrong fact in
  the memory, undone by a correction.
- The connector's `change_directory_entry` writes his `truth/` (people, projects, areas, goals, what Life may keep) from his words as `said`; `answer_request_for_owner` adds a person or an organization through the same code when he names one no one holds by that name (`addDirectoryEntryByHisWord`). Owner's token only; it adds or replaces one entry, never deletes one but a goal (his yes on removing it), and refuses, changing nothing, a result that fails the checks of `bun life validate`. A steered call could add a wrong entry: it is committed in his data repo with his words, so it can be undone.
- The connector's `apply_owner_instruction` (his yes of 9 Dec 2026: the screen adds, edits and ends his instructions) appends
  one line to `memory/instructions.jsonl` from his words or his tap (`via: "tap"`). Owner's token only. A steered call
  could add a wrong rule: an `out` or `suppress` closes the open matters it covers at once, each reopened by his Undo,
  and the line is replaced, ended or deleted (`delete_from_memory` on its `ins_…`).
- With update checks on, a paired phone reading update status lets the Mac or PC check
  `raw.githubusercontent.com/eric-edouard/life/pilot-ios/pilot-ios.json` at most hourly. GitHub sees
  the host IP and fixed public path. No account, device version, Life content or token is sent.
  Turn off `updateChecks` to stop it. Only a build number and expiry are accepted. The file
  cannot change compatibility, select a package or supply a link. The phone opens TestFlight only on tap.
  For a paired Android phone the computer instead asks `github.com` where the newest release's `Life.apk` is, at most hourly, under
  the same switch: GitHub sees the host IP, that fixed public address and the address of that release or, when it left the Android app unchanged, of earlier ones, and only a version number reaches the phone
  (`apps/server/src/host/status/android-version.ts`). The app itself never contacts GitHub: on his tap, the phone's browser opens
  that address, and GitHub sees what it sees of any download. Android refuses a file signed with another key.
- Paired computer updates (owner's instructions of 20 Dec 2026 and 22 Dec 2026). Only the owner's still-paired phone or Mac app can read
  `GET /host-update` and post capability-gated decisions: Update, Later or Skip bound to a fresh host-issued `offerId`;
  Retry or Skip bound to a fresh host-issued `recoveryOfferId` on a recoverable failure; or an explicit Check request
  (`{ action: "check" }`). No generic client or agent.
  Only versions, protocol range,
  pilot build, platform, approved plain-text notes, closed status phase plus optional progress/stage/reason/data-safety refinements
  (`attemptId`, `stage`, `startedAt`, `stageAt`, `progress`, `reason`, `requiredBytes`, `dataState`, `capabilities`, `lastCheckedAt`),
  deferral and opaque host-issued IDs reach the phone. Commands carry only the action and opaque host-issued ID — never a
  phone-supplied target version, URL, path or installer command. The local updater rechecks eligibility. What a package must prove: on the Mac, its EdDSA signature and the same signing team;
  on Windows, whose packages are unsigned, the feed's SHA-256 over HTTPS, as for an update accepted at the PC.
  With `updateChecks` off or unreadable/unknown (fail closed via the independent permission mirror), a paired phone
  receives the local `Life-Protocol` header alone; offers, remote lookups and all `POST /host-update` actions are refused (`403`).
  Host health and recovery files remain local.
  With update checks on, a main-session or phone check may reopen or retry an eligible update. A failed update is never
  installed again without the owner's tap: on the phone, bound to a fresh host-issued ID, or at the computer.
  The version already installed does retry its own data conversion, with a backup kept: by then no older version can come back.
  On an owner ask, the chosen main-session provider may receive recent actionable issues (20 Dec 2026). Only
  platform, current and offered versions, where to confirm, signed-out provider families and messaging network
  names with reach and partial read status. Windows includes fixed retry or relinking guidance for WhatsApp.
  The local signal contains only the time and failure state. No QR codes, account IDs, error text, update notes, offer IDs or decision capability.
- Settings' writes outside the gate (his yes of 9 Dec 2026), owner's token only: `open_mac_setup_step` opens a Mac step's pane
  on his Mac and changes nothing; `revoke_paired_app`, after his "Are you sure?", ends one paired app's tokens at once
  (`ownerTokens` refuses a token whose client is gone) and its phone's Mac link; `change_design` sets a thread design
  basic. A steered call could open a pane, end an app's pairing (paired again with a new code from the Mac) or change
  a basic (undone). Nothing leaves the Mac; the notification is the Mac's own.
- **Keys and sign-ins are Mac steps only**: no connector argument, Ask Life's words or phone field ever takes one (a model
  provider reads Ask Life's words). A key is entered on the Mac, in setup, where the helper verbs keep it. Exceptions: a
  sign-in card's form (`POST /sign-in`, `POST /sign-in/code`, D1 of 17 Dec 2026; `POST /browser-turn` takes only his hit-tested press or drag; keeps no password, and retains a browser profile folder under `LIFE_STATE_DIR/browser-profiles/` only on explicit `staySignedIn: true` per owner rulings of 30 Dec 2026, managed via owner-app-only `GET /sign-in/sessions` and `POST /sign-in/sessions/revoke`, while each live browser lease still closes after 30 minutes at most), the one-time code that ends a
  sign-in he made on his phone (`POST /computer-sign-in/finish`, above), his backup's key going the other way,
  to his phone (`POST /backup/start`, above), and `POST /vault/1password/connect`
  (his ruling D4 of 18 Dec 2026: the token is pasted in his phone or Mac app, `host/http/vault-connect-route.ts`;
  keeps `{token, vaultId, vaultName}` in `SECRETS.onePassword`, mode 0600, out of exports and backups, under the same Mac-user boundary
  as Life's other state files). And his word of 19 Dec 2026 (Vault 3b): a login he typed on a sign-in card is kept in
  the phone's memory until he taps Save on the toast (or a failure, Start over, 10 minutes, or the toast's 8 s drop it),
  then in his iPhone's Keychain (`SavedLogins`, `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` with `.userPresence`), or on Android in Life's own private storage, its password sealed
  by a Keystore key each use of which asks for his fingerprint, face or screen lock (`KeystoreLoginKey`); the site and account name are not;
  the paired Mac app can keep its own protected login. The plaintext login goes to the host through the owner’s `POST /sign-in` on his tap.
  He can also bring logins from another password app (30 Dec 2026): that app sends them on his tap, through iOS's
  Credential Exchange (`LifeLoginImport` makes iOS list Life and answers no AutoFill request) or Android's Credential
  Transfer (its Google Play services part, on the phone), or he picks a file. They are parsed in memory on the phone,
  shown without their passwords, and only the ones he saves are written, to the same store. Payment cards that app sends
  are kept the same way. Passkeys, codes and notes are dropped. Import alone uploads nothing.
- A session in his own app (his token) asks a draft card (`submit_request_for_owner`, as `owner`) and answers it with
  `answer_request_for_owner` once he approved the exact text in its chat, which sends it (his word of 19 Nov 2026). A page or
  message the client reads could steer it into both: the gate is the client's honesty about his yes, policy not
  enforcement, as for any answer his token records; the card stamps the chat and text, and the send is logged.
- Typed cards (his own messages, silent: never pushed, never among his open requests), asked **and answered** (Send, edit), and his
  chat acts (removing a reaction, unsending his message for everyone, read receipts, typing) are taken only from his paired phone or Mac app (`isOwnersApp`),
  never from another app holding his token (claude.ai, ChatGPT), never from the main
  session and never from `bun life memory answer-request-for-owner`. The six-character code shown beside the QR on the computer approves an ordinary app only. New phone OAuth bindings and Mac-link proofs require the separate QR secret; browser and agent pairings grant no phone claim. Existing Mac-link phones retain theirs without re-pairing. Another client on his token can still ask and answer an ordinary card, as today: that card pushes to
  his phone and stays open.
- The phone's notification extension uses the app's Life tokens from the shared Keychain group to read a card
  for its notification (`NotificationService`). A draft sent from a notification, on the phone or the Watch, rests on
  that device being unlocked (`NotificationContent`). Life asks no Face ID before a send (his ruling of 9 Dec 2026).
- Face ID checks (`request_owner_face_id`, `host/owner-requests/face-id-check.ts`): off by default; agents use it only
  when he asked (for example a standing instruction). Its card carries the internal `verifiesOwner` option mark (refused
  on `submit_request_for_owner`, `revises` and hand edits, never `outgoing` so "Life asks no Face ID before a send"
  stays true, and never a notification one-tap). `pickProblemOf` refuses any pick of `verifiesOwner` unless it arrives
  through `answer_request_for_owner` from his paired phone or Mac app (`isOwnersApp`) with `ownerVerified: true` and no words.
  **Trust model:** the server trusts the paired app’s self-report. The Mac app must use the system prompt
  (Touch ID or Mac password) for that card. On the iPhone the app reports that `LAContext.evaluatePolicy(.deviceOwnerAuthentication)` passed; unlike Saved logins, the Keychain does
  not cryptographically enforce this check. On Android it is the same, the app's own word and not a signed proof: that Android's
  `BiometricPrompt` passed with a strong fingerprint or face, or the phone's screen lock, for the very card he tapped
  (`apps/android/app/src/main/kotlin/com/ericedouard/life/cards/OwnerPrompt.kt`). Only `status: "verified"` is proof; words, plain no, Later, expiry,
  withdrawal and Undo never count. Confirmed in place on his phone's typed Ask Life (`face_id` line), it is the same
  answer through the same guard; the line only names the card to the turn's own live stream (code, no model), and
  his phone starts the check only while its entry is on screen and the app active, and answers only that card.
- Asks to unlock his computer (`ask_owner_to_unlock_host`, `host/owner-requests/unlock-host-ask.ts`; his "go ahead,
  build it" and "remote unlock, yes" of 21 Dec 2026): a card whose Unlock runs his phone's own unlock behind Touch ID or Face ID,
  then answers. Refused as `unavailable` off macOS or with Unlock off. It is an ask, never an act.
- A worker's use of a site he signed into (`read_signed_in_site`, `act_on_signed_in_site`, `agent-service/registered-agent-tools/signed-in-site-read.ts`):
  only inside a Life turn on the card's own assignment, open and at full power, while his answer to that card is its
  sign-in. The agent tool server then calls `POST /sign-in/use` on `LOCAL_PORT` (the local key, like the status reads),
  where the gateway, which holds the browser, checks the card again (still his sign-in, not deleted) and closes the
  browser when it isn't. By default (read-only), the worker gets the page's visible words, title, URL and its own site's links (never
  a field's value), opens a page of the card's exact https origin by a GET, or saves one file of it (10 MiB at most,
  one on another address as below) into `LIFE_STATE_DIR/sign-in-files/<card>/` (his user only; never exported;
  deleted when the browser closes and at the gateway's start). Only when the stored card's `signin` need explicitly
  granted `interactive: true` (his ruling of 25 Dec 2026, surfaced on his phone's sign-in card), `act_on_signed_in_site`
  (`access: "write"`) may click, type into visible non-password fields (with a pre-insert focus/origin/non-password check),
  select options, or press Enter/Escape/Tab on that exact https origin; read-only cards refuse `act` at both the tool
  server and the gateway. On every path, the worker never reads a field's value, touches a password input, or gets a
  cookie, the profile or the browser. A same-user process holding the local key could call the route itself, the same
  boundary as the Mac's other local routes; full workers keep their own Mac access (above). A site whose GET changes
  something is the site's, and its pages' own scripts run as they would for him.
- A kept sign-in (`host/site-sign-in/kept-sign-ins.ts`, `host/platform/browser-profiles.ts`; his rulings of 30 Dec 2026):
  when he turned on "Stay signed in on your computer" on a sign-in card, **any worker at full power may read that site
  again, as him, with no card and no notice**, for any of its work, including work a message from someone he knows
  started. It reads with `read_signed_in_site`: one page by a GET or one file a call, on that exact https origin, under the
  guard above. It can't click or type there: that still needs his yes on an `interactive` card. Each call opens Life's
  browser on the kept profile and closes it after. Before it opens and again before anything is returned, the gateway
  checks that the assignment is open at full power, that he declined no sign-in to that site for that task, that his phone
  or Mac app is still paired, and that he has not signed out. A worker that finds no kept sign-in is told which sites and
  accounts are kept. A site's session cookies are dated (400 days) so they outlive the browser; a date the site set is
  never changed. The profile lies in `LIFE_STATE_DIR/browser-profiles/`, a folder only his user opens (0700), left out of
  Life's backups and exports and of Time Machine. Its cookies are not encrypted with the login Keychain, so any program
  running as him could copy them and use the site as him: the same boundary as Life's other keys. Files read go to
  `LIFE_STATE_DIR/sign-in-files/<profile>/`, deleted after 30 minutes, at a sign-out and at the gateway's start. Off: leave
  the switch off; sign out in Settings → Security → Your Vault, or undo the card, which wipes the profile. It doesn't
  end the session at the website. Disconnecting 1Password doesn't sign out a kept sign-in.
- Local messaging sign-in (`POST /network/sign-in`) is served only on `LOCAL_PORT` (`127.0.0.1`), gated by `Host`
  validation, no-`Origin` rejection, and `LIFE_STATE_DIR/local.key`, and only signs in a network that is signed out or
  never linked. App keys stay on `LOCAL_PORT` alone; the other sign-ins (`reconnect_messaging_network`, above)
  are exposed on `/mcp`, gated to his paired phone or Mac app (`isOwnersApp`, never agents or other apps).
- A one-off project's backup carries its working files, not its git history (life#1607), and leaves out any file starting `.env`. A secret kept in another file is in the backup; no scan runs. A vault for project secrets is life#1601.
- The Mac link's public n0 relay forwards paired phone and Mac app traffic when a direct path fails. End-to-end
  encryption keeps content private. The relay sees device IP addresses, connection times and traffic volumes.
  Only proved endpoints reach the connector over that link. Revocation invalidates tokens and closes open links
  and event streams immediately in the issuing process. Other processes recheck links every second and before
  each new stream, and check the stream's pairing before every event and heartbeat.
- Full Disk Access makes Life a high-value target on the Mac.
- A grant he gives through an access card (Photos, Contacts, Calendars, Accessibility, Full Disk Access) is Life.app's, so
  every agent's: macOS can't tell Life's scripts apart (his decision of 28 Nov 2026, mini projects ticket 04). Accessibility
  lets a script drive any app's interface, past the send guard; an agent asks for it only on a card, and he turns it on
  himself in System Settings. Life asks Accessibility and Automation at iMessage setup for iMessage automation (his yes
  of 8 Dec 2026): it drives Messages' own window on this Mac to do what his card or tap asked, never while Messages is
  frontmost (each act is then refused before it starts, so it never lands in a chat he is typing in nor races his
  clipboard, which it restores after). Off: turn off "Let Life react, reply and edit in Messages".
- A phone, WhatsApp number or mail he gives Life for a person is also saved in the Mac's Contacts (his yes of 31 Dec
  2026; `apps/server/src/host/acts/save-in-contacts.ts`), and so in the account Contacts syncs with, iCloud by default.
  It only adds, and never asks for the permission itself. Off: turn off Life under System Settings → Privacy & Security → Contacts.
- Models misread: an observation is a model's reading with a checked quote, not a fact.
- His agents act with his access (above), except on work a stranger's words alone started, which runs read-only. A
  person he said `direct` about ("Start work on new messages immediately") counts as the known person: their own new
  message starts full-power work even while Only what I ask for is on (`isStandingAskOf`). Code reads its sender from the
  stored message or a settled speaker: his word, his directory or his Contacts must say who it is, never Life's guess about
  an unknown number, nor the people or projects a model listed. A message he deleted counts for nothing.
  On work that runs only because of that instruction, a message of anyone he doesn't know (or one Life can't open) starts
  nothing and never steers a full-power turn. The worker's own wait may bring it one: that turn is read-only, whoever the
  matter names, and so is every later turn of the assignment, until one brings his own words to Life or a new message under
  `direct`, and no stranger's beside it (`isLastWordStrangers`). Withdrawing the instruction gives back no power. That full
  turn starts a fresh session, and reads the notes the read-only ones left as data, as it can read the stranger's message
  itself. What no one wrote him is not a stranger's message: a payment, his arrival at a place, a recorded conversation or call he was in. Other work keeps the rule above. Every send
  still waits for his card. Off: "Not directly" on that person, or remove the instruction. What only he can do is prepared on a card, never done for him.

Only a verified phone token may omit `said` to claim a settings, design or setup tap, or supply a confirmation. Other connector clients carry his verbatim words in `said` and cannot manufacture a UI confirmation, and a paired agent app changes no setting; paired-app revocation through the connector requires the phone.

## Reporting a vulnerability

Report it privately through GitHub's "Report a vulnerability" (Security tab), not in a public issue.

Voice storage, tokens, recorder risks and service-specific protections: [Voice security](../docs/voice/SECURITY.md).


### Approving Mac folder encryption

On the phone, biometric approval releases the computer password over the Mac link only. The administrator runner shares its lock with administrator cards. It checks the password and adds one fixed line to `/etc/fstab` for the new volume UUID that Life checked with macOS. The password goes to sudo through standard input. Life drops it after the attempt and stores no new password. A Mac encrypted from its first launch lacks that line, so macOS can show a password window after a restart, though Life opens the volume by itself. The same approval adds the line for the volume Life already uses, checked again with macOS, and changes nothing else. macOS 27 refuses that line from its own dialog on the Mac, so a window on the Mac cannot approve it. The server checks the selected Mac link path for each request. Only a direct peer address assigned to the host lets a Mac window delete the original. A relay, another computer or an unknown path cannot. No card answer or connector tool approves either action.

After a later boot opens the volume unattended, this computer must verify fresh backups of memory and any recordings. Deletion requires a separate confirmation. Life checks the backups, boot, mounted volume, update and move state, and the original folder’s path and identity again before removal.
