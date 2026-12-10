# The web relay's wires

What `relay.ts` and `signup.ts` carry between the relay and a Mac, over iroh. A Mac is known by its iroh key alone (the
connection's remote id, `macId`): nothing a Mac says can stand for another. Visitors reach a Mac through the relay on
443 (`life/web/1`, below).

## `life/signup/1`: a Mac asks the relay

A Mac connects to the relay's iroh endpoint on this ALPN. Each request is one bidirectional stream: one JSON object, at
most 16 KB; the relay answers with one JSON object and finishes the stream. A request that is not JSON, or that fails,
is answered `{"error":"refused"}`. The relay holds at most 500 Macs at once and 4 connections per Mac (a fifth is closed
with code 429), and answers at most 60 requests a minute per Mac (`{"error":"too many requests"}`). Anything not matching
a request below is answered `{"error":"malformed request"}`.

| Request | Answer |
| --- | --- |
| `{"op":"challenge"}` | `{"challenge":"<base64>"}`: 8 bytes of the time in ms, then an HMAC over the time and the Mac's id under the relay's own secret. Nothing is stored; it holds 24 hours and only for the Mac it was made for. |
| `{"op":"check","name":"…"}` (name at most 64 characters) | `{"status":"free"}`, `{"status":"taken","suggestions":[up to 3 free near names]}`, `{"status":"retired"}`, `{"status":"blocked","reason":"…"}` or `{"status":"malformed"}` |
| `{"op":"signup","accountUri":"…","attestation":"<base64>","challenge":"…","keyId":"<base64>","name":"…"?}` | `{"address":"<name>.<domain>","name":"<name>"}`, or `{"error":"…"}` |
| `{"op":"own-domain","domain":"…"}` | `{"domain":"<domain>"}`, or `{"error":"…"}` |

`signup`: the `accountUri` must be a Let's Encrypt account. A Mac that already holds an address under that account gets
its address back with no proof. Otherwise the challenge must be this Mac's, within its day, and the App Attest
`attestation` (from the iPhone app, over the challenge, the Mac's id and the account) must verify. A returning Mac with a
new account keeps its name, and its CAA record is moved to the new account. A new Mac takes `name` when it is free (else
`name not free`), or a random one; at most 40 new names a week in all (`too many new addresses, try later`). The name's
CAA record, naming that Mac's account, is written before the name is stored. Errors: `not a Let's Encrypt account`,
`this Mac's address was retired`, `challenge unknown or expired`, `attestation refused: …`. Sign-ups and domain changes
run one at a time.

`own-domain`: the Mac must already hold an address (`no address yet`), the domain must not be one of the relay's own
(`not a domain`), and the TXT record `_hostedbyme.<domain>` must hold this Mac's id; whichever Mac that record names
holds the domain from then on.

## `life/acme/1`: the relay asks a Mac for a challenge answer

For a plain request on port 80 to `/.well-known/acme-challenge/<token>` (16 to 128 characters of `A-Z a-z 0-9 _ -`) for a
host the relay knows, the relay opens a stream to that Mac on this ALPN and writes `<host>\n<token>`, then finishes it.
The Mac answers with the challenge's key authorization, at most 1024 bytes, which the relay returns as
`application/octet-stream`. An empty answer is `404 unknown`; an unknown host is `404 unknown`; a Mac the relay cannot
reach is `502 Mac offline`. Any other request on port 80 is redirected (301) to HTTPS.

## `life/web/1`: a visitor's connection to a Mac

On 443 the relay reads a visitor's TLS ClientHello whole (10 seconds at most), picks the Mac from its server name, opens a
stream to it on this ALPN and writes the ClientHello, then pipes both ways with TLS unopened. A name no Mac holds is
closed. A connection with nothing moving either way for an hour is closed.
