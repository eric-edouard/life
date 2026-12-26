# The web relay's wires

What `relay.ts` and `signup.ts` carry between the relay and a Mac, over iroh. A Mac is known by its iroh key alone (the
connection's remote id, `macId`): nothing a Mac says can stand for another. Visitors reach a Mac through the relay on
443 (`life/web/1`, below).

## `life/signup/1`: a Mac asks the relay

A Mac connects to the relay's iroh endpoint on this ALPN. Each request is one bidirectional stream: one JSON object, at
most 16 KB; the relay answers with one JSON object and finishes the stream. A request that is not JSON, or that fails,
is answered `{"error":"refused"}`. The shapes are `wire.ts`'s `MacRequest` and `RelayAnswer`, which the Mac parses too.

A Mac's key is free to make, so the relay counts connections: at most 4 per Mac (a fifth is closed with code 429) and
500 in all, where a new one closes the connection idle longest with no request in flight. A connection lives 30 seconds
(a Mac asks once and closes) and answers 4 requests at a time; a fifth waits. The relay answers at most 60 requests a
minute per Mac, and holds one sign-up or domain change per Mac and 32 in all waiting their turn
(`{"error":"too many requests"}`). Anything not matching a request below is answered `{"error":"malformed request"}`.

| Request | Answer |
| --- | --- |
| `{"op":"challenge"}` | `{"challenge":"<base64>"}`: 8 bytes of the time in ms, then an HMAC over the time and the Mac's id under the relay's own secret. Nothing is stored; it holds 24 hours and only for the Mac it was made for. |
| `{"op":"check","name":"…"}` (name at most 64 characters) | `{"status":"free"}`, `{"status":"taken","suggestions":[up to 3 free near names]}`, `{"status":"retired"}`, `{"status":"blocked","reason":"sign-in"}` (or `company`, `reserved`) or `{"status":"malformed"}` |
| `{"op":"signup","accountUri":"…","attestation":"<base64>","challenge":"…","keyId":"<base64>","name":"…"?}` | `{"address":"<name>.<domain>","name":"<name>"}`, or `{"error":"…"}` |
| `{"op":"signup","accountUri":"https://acme-v02.api.letsencrypt.org/acme/acct/1","kind":"android","chain":["<leaf>","<ca>"],"challenge":"…"}` | `{"address":"<name>.<domain>","name":"<name>"}`, or `{"error":"…"}` |
| `{"op":"alias","original":"abcdef2345","name":"garden"}` | `{"address":"<name>.<domain>","name":"<name>"}`, or `{"error":"…"}` |
| `{"op":"own-domain","domain":"…"}` | `{"domain":"<domain>"}`, or `{"error":"…"}` |
| `{"op":"transfer-cancel"}` | `{"epoch":1}`, or `{"error":"…"}` |
| `{"op":"transfer","fromMacId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"garden","epoch":0,"issuedAt":1700000000000,"nonce":"0123456789abcdef","signature":"AAAA","accountUri":"https://acme-v02.api.letsencrypt.org/acme/acct/1"}` | `{"address":"<name>.<domain>","epoch":1,"name":"<name>"}`, or `{"error":"…"}` |

`signup`: the `accountUri` must be a Let's Encrypt account. A Mac that already holds an address under that account gets
its address back with no proof. Otherwise the challenge must be this Mac's, within its day, and either the iPhone app's
App Attest `attestation` or the Android app's hardware-backed Key Attestation `chain` (`kind: "android"`, chained to
Google's pinned Hardware Attestation Root CAs, TEE/StrongBox generated key, locked Verified boot, matching package name
and release signing certificate SHA-256 over the same `clientDataHash = sha256(challenge ‖ macId ‖ accountUri)`) must
verify. A returning Mac with a new account keeps its name, and its CAA record is moved to the new account. A new Mac takes `name` when it is free (else
`name not free`), or a random one; at most 10 new names a week in all (`too many new addresses, try later`), none while
the kill switch has paused sign-ups (`signups paused`, checked before the proof). The name's CAA record, naming that
Mac's account, is written before the name is stored; each new name is then mailed to the relay's operator (below).
Errors: `not a Let's Encrypt account`, `this Mac's address was retired`, `challenge unknown or expired`,
`attestation refused: …`. Sign-ups and domain changes run one at a time.

`alias` adds one name for the authenticated host of a live original label. The host offers it only for a random
pick. Existing relay rows do not record who picked the name, so the relay checks the original ten-character base32
shape and ownership. The same request returns its allocation even while paused. Both labels share the account, own
domain and retirement. New aliases use the signup limits, DNS checks and operator alert. The aliases table leaves
existing rows untouched. Deploy the relay first. Once aliases exist, do not roll back to an image unaware of them.

`own-domain`: the Mac must already hold an address (`no address yet`), the domain must not be one of the relay's own
(`not a domain`), and the TXT record `_hostedbyme.<domain>` must hold this Mac's id; whichever Mac that record names
holds the domain from then on.

`transfer-cancel`: increments `transfer_epoch` on the calling Mac's live row and returns `{"epoch":1}`. Called when a
parked host resumes so any transfer voucher signed for an earlier epoch is cryptographically invalidated.

`transfer`: moves a live name (along with its alias and own domain) from `fromMacId` to the calling Mac's `macId` and
updates its CAA record(s) to `accountUri`, consuming no weekly signup quota and sending no operator new-name alert.
The `accountUri` must be a Let's Encrypt account. An idempotent retry where the calling Mac already holds the live name
under the same `accountUri` returns `{"address":"garden.hostedbyme.app","epoch":1,"name":"garden"}` immediately. Otherwise the
Ed25519 `signature` over `transfer\n<fromMacId>\n<name>\n<epoch>\n<issuedAt>\n<nonce>` must verify against `fromMacId`,
`epoch` must match `transfer_epoch`, `issuedAt` must be within 14 days (and not future-dated beyond 5 minutes), `nonce`
must not have been used, and the name must be active (not retired) both before and after the DNS CAA update. Primary
name re-parenting, alias re-parenting, `transfer_epoch` increment, and replay-nonce insertion commit in one SQLite
transaction, existing tunnels to `fromMacId` are closed immediately, and the answer carries the new `epoch`.

## `life/acme/1`: the relay asks a Mac for a challenge answer

For a plain request on port 80 to `/.well-known/acme-challenge/<token>` (16 to 128 characters of `A-Z a-z 0-9 _ -`) for a
host the relay knows, the relay opens a stream to that Mac on this ALPN and writes `<host>\n<token>`, then finishes it.
The Mac answers with the challenge's key authorization, at most 1024 bytes, which the relay returns as
`application/octet-stream`. An empty answer is `404 unknown`; an unknown host is `404 unknown`; a Mac the relay cannot
reach is `502 Mac offline`; one that hasn't answered within 5 seconds is `504 Mac slow`. At most 8 asks per host and 64
in all are in flight (`503 busy`). Any other request on port 80 is redirected (301) to HTTPS.

## `life/web/1`: a visitor's connection to a Mac

On 443 Fly's proxy first writes a PROXY v1 line with the visitor's address; a connection without one is closed. The
relay then reads the visitor's TLS ClientHello whole (10 seconds at most, one TLS record at most), picks the Mac from its
server name, opens a stream to it on this ALPN and writes the ClientHello, then pipes both ways with TLS unopened. A
name no Mac holds is closed. A connection with nothing moving either way for an hour is closed.

At most 2,000 visitors' connections are open; a new one closes the idlest connection of the address holding the most, so an address only ever pushes out itself. Before it is routed a connection
counts against its address (an IPv6 address by its /64), 64 at most; once routed, against its address and name, 256 at
most, so many installs behind one address never crowd each other out. The relay holds at most 4,096 connections to
Macs.

## The kill switch: the relay's operator

Sign-ups are invite only (the owner's ruling on #3019), so each new name sends one mail through Resend (`admin.ts`):
the address, the time in UTC, the week's count out of 10, the Mac id's first 12 characters, and a kill link. The mail
is never awaited and gives up after 5 seconds; with its settings unset it is off, said once at start.

The link is `https://relay.hostedbyme.app:8443/_admin/kill?token=<token>`, served on its own port behind Fly's TLS, so
it never meets a Mac's name on 443 or an ACME path on 80. A token is `<kind>.<name>.<expiry ms>.<HMAC-SHA256>` under
`RELAY_ADMIN_SECRET`, for 30 days; `kill` allows `revoke` and `revoke-pause`, `resume` allows `resume`.

- `GET` checks the token and shows its buttons, changing nothing (a mail client may open links on its own).
- `POST` (form fields `token`, `action`) does the one pressed: `revoke` retires both names (both routes and the own domain gone,
  never given out again), writes each no-issue CAA record and closes every connection to its Mac; `revoke-pause` also
  pauses all new sign-ups in the store, across restarts, and answers with a signed "Resume sign-ups" button.
- A missing, tampered or expired token, or an action its kind doesn't allow, is a bare `403`.

## Rules

Each rule's id names its rejection test (`*.test.ts` in this folder; `scripts/gates/relay-wire.test.ts` fails on an id no test
names).

| Rule | Id |
| --- | --- |
| A request that isn't JSON, or fails, is `refused` | `relay-signup-not-json` |
| A request over 16 KB is refused | `relay-signup-request-16kb` |
| A request matching no shape is `malformed request` | `relay-signup-proof` |
| A fifth connection per Mac is closed with 429 | `relay-signup-per-mac-4` |
| At 500 connections the idlest goes for a new one | `relay-signup-total-evicts-idlest` |
| A stream still unread leaves its connection closable | `relay-signup-idle-streams-closable` |
| A connection lives 30 seconds | `relay-signup-lifetime` |
| 4 requests at a time per connection | `relay-signup-streams-capped` |
| 60 requests a minute per Mac | `relay-asks-60-per-minute` |
| The per-Mac counts hold 10,000 Macs, least recently used dropped | `relay-asks-total-keys` |
| A busy Mac's count is never the one dropped | `relay-asks-lru-refresh` |
| One write per Mac and 32 in all waiting | `relay-writes-bounded` |
| A domain's TXT lookup waits outside the sign-ups' turn | `relay-signup-dns-outside-turn` |
| A domain's TXT lookup gives up after 5 seconds | `relay-txt-wait` |
| A challenge holds a day, for its Mac only; the attestation and account must verify | `relay-signup-proof` |
| Attestation rules | `relay-attestation-rules` |
| A malformed attestation never throws past its check | `relay-attestation-garbage` |
| Android Key Attestation rules | `relay-android-attestation-rules` |
| A malformed Android attestation never throws past its check | `relay-android-attestation-garbage` |
| One additional name for the same live host, replayable without another allocation | `relay-alias` |
| Aliases share the weekly limit | `relay-alias-cap` |
| A taken, retired, blocked or malformed name is not free | `relay-signup-name-not-free` |
| Name shape | `relay-name-shape` |
| Blocked names | `relay-name-blocked` |
| A host is a name one label under the domain | `relay-host-one-label` |
| 10 new names a week; an empty name or the apex is never written to DNS (A5) | `relay-empty-name-apex` |
| Only a newly stored name is mailed; paused sign-ups refuse new Macs only | `relay-signup-new-name-alert` |
| The mail: its subject, count, kill link and timeout | `relay-new-name-alert` |
| Kill switch: `GET` never acts; `revoke-pause` retires, closes, pauses across a reopen | `relay-kill-switch` |
| Kill switch: a bad token is a bare 403 | `relay-kill-switch-bad-token` |
| An own domain needs an address, a domain shape and its TXT record | `relay-own-domain` |
| A signed transfer moves name, alias, own domain and CAA, closes the old Mac, and retries idempotently | `relay-transfer-moves` |
| Forged signature, wrong epoch after cancel, expired/future voucher, replayed nonce, retired name, or bad account are rejected | `relay-transfer-rejections` |
| Port 80: only a challenge path is asked of a Mac, anything else redirects | `relay-acme-token-shape` |
| Port 80: an unknown host is 404 | `relay-acme-unknown-host` |
| Port 80: the Mac's answer is read up to 1024 bytes | `relay-acme-answer-1024` |
| Port 80: an unreachable Mac is 502 | `relay-acme-offline` |
| Port 80: a Mac silent for 5 seconds is 504 | `relay-acme-timeout` |
| Port 80: 8 asks per host in flight | `relay-acme-per-host` |
| Port 80: 64 asks in flight in all, never more | `relay-acme-in-flight-cap` |
| Port 80: at 64 the host holding the most loses its oldest ask | `relay-acme-flood-cannot-shut-out` |
| 443: a PROXY line first | `relay-proxy-line-required` |
| 443: a hello within 10 seconds | `relay-hello-wait` |
| 443: a hello of one record at most | `relay-hello-length-before-concat` |
| 443: an unknown name is closed | `relay-tls-unknown-name` |
| 443: an hour with nothing moving closes | `relay-tls-idle` |
| 443: 64 unrouted connections per address | `relay-tls-hello-per-source` |
| 443: 256 routed connections per address and name | `relay-tls-shared-egress-many-names` |
| 443: at 2,000 the idlest goes for a new one | `relay-tls-total-evicts-idlest` |
| 443: at 2,000 the address holding the most loses its own idlest, never another's | `relay-tls-one-source-cannot-evict-others` |
| 4,096 connections to Macs | `relay-dialer-total-cap` |
| `fly.toml` matches what the code reads | `relay-fly-config-matches-code` |
| Every example here parses under `wire.ts` | `relay-wire-examples-parse` |
