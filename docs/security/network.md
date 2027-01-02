# Security: Network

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
requests, typed cards, chats, network and site sign-ins, 1Password (including the opt-in, off-by-default "Sign in without asking" switch on `POST /vault/1password/auto-sign-in`, which lets Life automatically answer a worker's new read-only `signin` card with `via: "auto"` on an exact-origin unique 1Password login during an owner-initiated full-power turn, bounded to one attempt, one-time session, and a visible thread record with Undo; switching it off aborts in-progress automatic sign-ins without closing owner-tapped ones; a malicious page read during an owner-started task could still prompt the worker to ask for another site in the connected vault, so logins he wants kept out stay out of that vault), attachments and page previews, settings (including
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
poll of up to 60 seconds. [`clearRevokedPhonePush`](../../apps/server/src/phone-push/voice-server-push.ts) requests removal of
ordinary push registrations and Live Activity tokens. If the voice server is unavailable, Life records
pending cleanup and retries. Apple or Google may already have accepted a push.
Life.app writes voice's keys only through the helper (`life voice
key`, on stdin, never an argument).
