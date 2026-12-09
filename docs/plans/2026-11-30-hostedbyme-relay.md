# Giving every install a web address

Plan: every Life install gets its own public HTTPS address, `<name>.hostedbyme.app`, during setup with nothing for the user to do. The owner's own install moves to the same relay without losing a token, a connector or anything in his memory.

The bar: an agent auditing the public repository, asked "can the developer read my data, even through the relay?", answers no. The one limit it must find is stated plainly: the domain owner could get a certificate for a user's address. That would be detected, not prevented.

## Where things stand

- The iPhone app reaches the Mac over the Mac link (`host/http/mac-link.ts:9-14`). Its key is made at the first pairing (`mac-link.ts:57-76`, `core/secret.ts:30`), and it goes through n0's relay (`mac-link.ts:34`).
- Claude.ai and ChatGPT call from their makers' servers, so they need a public origin (`connector.origin`, `core/settings.ts:157-167`, read by `host/http/http.ts:55-58`). Today that origin comes from Tailscale Funnel (`host/http/tailscale.ts:45-63`), which users won't set up.
- The owner's origin is `https://life.ericedouard.com`: a Cloudflare Worker in front of Funnel (`apps/edge/edge.ts`, #137). On 30 Nov 2026 a move to plain Funnel was rolled back because this Mac's Tailscale can't reach its coordination server. Nothing below uses Tailscale.
- Life's sign-in uses `${origin}/auth` as its issuer (`host/http/oauth.ts:290`), and every token is checked against it (`host/http/auth.ts:34-38`). Changing the origin signs out every app.
- The parked relay (#1610, code at `58e430df:apps/relay`) used OpenTunnel. Anyone could create a tunnel (#1545). The relay itself requested certificates over DNS-01 with the Porkbun key.
- hostedbyme.app: DNS at Porkbun, CAA `letsencrypt.org` only, no DNSSEC. The main domain is the Google consent page (GitHub Pages).
- A precedent exists: the push relay is a small Bun service on Fly (`apps/lifelog/apps/server/src/push-relay.ts`). The web relay stays a separate deployment because it holds the Porkbun DNS key, the push relay the APNs key: one key per machine, so one break-in reaches one. Life's own iroh relay (before launch) may share the web relay's machine.

## Three shapes

1. **OpenTunnel with patches.** About 18,000 lines of Rust, eight months old, one main maintainer, with MySQL. It needs a Rust patch for proof of install. The relay holds the DNS key and requests the certificates.
   - Adds about 300 lines in the repo, but leaves a fork to maintain.
   - Main risk: the audit sees certificates requested by the relay, not by the Mac.
2. **A small Bun relay that reaches the Mac over iroh (chosen).** The relay is one more iroh endpoint, pinned in the Mac's code. It dials the Mac by the Mac link's key and passes the visitor's TLS bytes unopened.
   - The Mac makes its own key, gets its own certificate and ends TLS itself.
   - The Mac's identity, the dial-back and reconnects are the Mac link's own, so nothing is built twice.
3. **A small Bun relay with an outgoing WebSocket from the Mac.** It would be a second way to reach the Mac (its own login, reconnects and keepalive) beside the Mac link. That breaks "one way to do each thing".

Shape 2 wins. Shape 1 keeps the certificate power on the relay plus a fork to maintain. Shape 3 builds the Mac link a second time.

## The design

**Web address.** The hostedbyme name the relay assigns an install, `https://<name>.hostedbyme.app`. Once the Mac holds its certificate, it becomes the connector's origin (`connector.origin`); it is never a second word for the origin.
- A name is 10 random base32 characters by default, with nothing to do. At setup the user may pick their own instead (the owner's ruling of 9 Dec 2026; design `docs/design/2026-12-09-web-address`): 3 to 30 of a-z, 0-9 and hyphen, checked live by the relay (free, taken with up to 3 suggestions, retired, blocked with its reason: a sign-in or bank look-alike, another company's name, or one of the relay's own; malformed). Setup warns that every name appears in public certificate logs; it is picked once, since a rename changes the sign-in issuer.
- The relay checks collisions when it assigns a name.
- One name per install.
- A released name is never given out again (it stays retired).

**Web relay.** It routes each visitor by the TLS name (SNI) and never holds a key for a user's address.
- One Fly machine in `sin` with a dedicated IPv4. Records `*` and `relay` point at it. The main domain stays on GitHub Pages.
- Port 443: reads SNI, dials the Mac's iroh id on the ALPN `life/web/1`, and pipes the bytes unopened.
- Port 80: passes only `/.well-known/acme-challenge/*` (HTTP-01), on its own `life/acme/1` protocol, to the Mac, which answers from memory inside `mac-link.ts`: no port of the Mac serves plain HTTP. Everything else redirects to HTTPS. (TLS-ALPN-01 is out: Bun's TLS server negotiates no ALPN, M0.)
- It stores name → Mac id, ACME account URL, created, last seen, own domain, retired. One SQLite file on a volume.
- No IP address is written to disk. Rate limits live in memory only.

**Mac side (all on the Mac).**
- After the first pairing, the Mac makes an ACME account and a TLS key. Both are new entries in `SECRETS`, never sent anywhere.
- It signs up (below), then gets its certificate over HTTP-01 through the relay's `life/acme/1` stream, and renews at two thirds of the certificate's life (about every 60 days), warned within 10 days of its end. A renewal listens `Bun.serve` again on the port with the new certificate (its `reload` keeps the old one, M0); open connections finish on the old one.
- It serves TLS with `Bun.serve` on a new loopback port (`PUBLIC_PORT + 3`; `portOf`'s upper bound moves down by one), with the same handler as the public port.
- `mac-link.ts` lets the pinned relay id in on `life/web/1` only, and only to that TLS port. Paired phones stay the only ids allowed on `life/1`.
- With a web address, `connector.origin` is set to it, as `tailscale.ts:58-61` does today.

**Sign-up and proof of install.** The phone proves the install right after it pairs; the Mac keeps the proof and signs up once setup's web address step picks a name (his own, or the random one shown), or with the random name an hour after the proof when setup never shows the step. Nothing else to tap.
1. The Mac fetches a challenge from the relay over iroh.
2. The phone, over the Mac link, gets the challenge and the Mac's id. It runs App Attest with `clientDataHash = sha256(challenge ‖ macId ‖ accountUri)` and hands the result back. The genuine app does this once per pairing.
3. The Mac sends it to the relay, which checks it:
   - the chain up to Apple's App Attest root (pinned);
   - the app id `TEAMID.<the iPhone app's bundle id>`, either environment (only the developer's team can sign that app id);
   - the nonce;
   - the iroh connection's key equals `macId`;
   - the limit: 40 new names per week in total until the Public Suffix List entry (Let's Encrypt allows 50 new certificates per week per registered domain; renewals don't count against that). No limit per IP address: Macs reach the relay through iroh's relay server, so it never sees their address (found in Bundle A's review, 9 Dec 2026).
4. The relay writes a per-name CAA record: `0 issue "letsencrypt.org; accounturi=<the Mac's account>; validationmethods=http-01"`.

How the options compare:

| Proof | What it proves | Cost | Verdict |
|---|---|---|---|
| iPhone App Attest at pairing | An unmodified Life iPhone app on a real Apple device, paired to this Mac by hand | About 200 lines of checking on the relay, about 40 lines of Swift, the App Attest capability | **Chosen.** Covers Mac and Windows installs, because both pair an iPhone. |
| Mac App Attest (macOS 27) | An unmodified Life.app | Unproven for Developer ID apps; no Windows, no older macOS | Spike only; add if it works |
| Token built into Life.app | Nothing: the repo is public and the binary can be read | 0 | Rejected |
| Mac key plus proof of work and rate limits | That someone spent CPU time | Small | Rate limits are kept as a second layer |
| Email, Apple ID, invite codes | An inbox or a code | A step for the user | Rejected (the owner wants no step) |

The limit: anyone who pairs a genuine iPhone by hand can get a name, once per pairing. Apple's DeviceCheck two bits per device come later, if abuse shows up.

**Abuse.**
- Random names and attested sign-ups.
- `bun relay retire <name>` removes the route and the CAA record, and retires the name. The abuse contact `abuse@hostedbyme.app` already exists.
- Submit to the Public Suffix List now. The reason is cookie and site isolation between users' addresses, and blocklists then act per name. Its guidelines reject entries made only to get around rate limits, and review takes weeks. This differs from #1610, which waited for thousands of users.

**Lifecycle.**
- A name belongs to its Mac id: a Mac back after any time away gets its name, its certificate and every sign-in back. Only abuse or the Mac's own release retires a name (the sign-in issuer comes from the origin, `oauth.ts:290`, so a lost name would sign everything out).
- Moving to a new Mac (`docs/use/move.md`): secrets aren't exported, so the new Mac has a new key and a new name. Its connectors pair again anyway, because the sign-in keys (`SECRETS.oauth`) don't move.
- The Mac can release its own name (a sign-up op added with Bundle B's setup).

**Own domain.**
1. The user adds a CNAME to their name and a TXT record `_hostedbyme.<domain>` holding the Mac id.
2. The relay routes the domain once the TXT matches.
3. The Mac gets the domain's certificate the same way.

This removes the domain-owner caveat.

**Certificate Transparency watch.** Once a day the Mac asks Cert Spotter (`api.certspotter.com`) for its names. It warns about any certificate whose key isn't its own.

## What the relay sees, for the audit

**It sees:**
- visitors' IP addresses and the name in SNI;
- when connections happen and how much moves;
- the Mac's iroh id and IP address;
- the ACME account URL;
- an App Attest result, which holds no user identity.

**It never sees:** content (TLS ends on the Mac) or any private key.

**Caveats stated in SECURITY.md:**
- The domain owner controls DNS and the relay, and the relay holds a Porkbun key to write the per-name CAA record. It could change the CAA record and get a certificate. That would be detected by the CT watch and the user's own logs, not prevented. Only an own domain removes it.
- A relay running other code than the repo can delay or drop traffic, never read it. So the build only needs to be reproducible (image by digest), not attested.

**Hosts added to "What leaves the Mac" (`scripts/what-leaves.test.ts` checks them):**
- `acme-v02.api.letsencrypt.org`
- `api.certspotter.com`
- the web relay (iroh id, `relay.hostedbyme.app`)
- Apple App Attest, from the phone

## Hosting and DNS

- **Fly, sin:** one `shared-cpu-1x` 256 MB machine, always on; a dedicated IPv4 (about $2 a month); a 1 GB volume. About $5 a month, with egress at $0.04 per GB in Asia.
- **Porkbun DNS:**
  - wildcard A/AAAA records for routing;
  - CAA records per name;
  - DNSSEC turned on at Porkbun, plus the DS record at the registry. If Porkbun can't sign the zone, the DNS moves to Cloudflare as DNS only (open question 6).

## The owner's migration (no loss, no downtime)

Nothing in `memory/`, the archive or `truth/` is touched. Before the cutover, `settings.json` and `oauth/state.json` are copied (mode 600) into the state folder.

1. **Prove the relay.** Turn on the relay, then the owner's install signs up for a name of its own.
   - `curl` and `openssl s_client` on `https://<name>.hostedbyme.app/.well-known/oauth-protected-resource/mcp` show the Mac's metadata, under a certificate whose key fingerprint matches the Mac's key.
   - A probe runs every 10 minutes for 7 days. The Worker keeps serving all along.
2. **Cutover as own domain.**
   - With `cf`: add the TXT record `_hostedbyme.life.ericedouard.com`.
   - Remove the Worker's route.
   - Point `life` by CNAME (DNS only) at the owner's name.
   - The Mac gets its certificate (under a minute, at a quiet hour).

   The issuer stays `https://life.ericedouard.com/auth`, so Claude.ai, ChatGPT and the phone keep their tokens. Rollback: put the Worker's route and the proxied record back.
3. **After 7 green days.** Delete `apps/edge` and the Worker (closes #137), and the Funnel code (open question 4).

## Milestones

- [x] **M0 Spikes** (30 Nov 2026, throwaway):
  - `@number0/iroh` 1.2.0 under Bun on linux-x64 (a Fly machine in sin) dialed this Mac and echoed 64 KB in 1.3 s, dial included. Keep a live reference to the endpoint for the process's life: one the engine collected mid-read failed with "endpoint driver future was dropped".
  - TLS on the Mac: `Bun.serve`'s `reload` keeps the old certificate, and its TLS negotiates no ALPN. `node:tls` with an `SNICallback` serves a renewed certificate on the next connection. So HTTP-01 over `life/acme/1`, not TLS-ALPN-01.
  - Let's Encrypt enforces CAA `accounturi` and `validationmethods` (RFC 8657).
  - DNSSEC: hostedbyme.app has no DS record today; Porkbun signs zones on its own nameservers (its "Cloudflare DNSSEC"), so the DNS likely stays at Porkbun. Turned on at Bundle A's deploy, with the owner's OK.
  - App Attest: the iPhone App ID lacks the App Attest capability; added in Bundle C, with the owner's OK, and tried on his phone then. macOS App Attest isn't needed (the iPhone proves the install).

- [x] **Bundle A, `apps/web-relay` (new, run as a strict path; built 9 Dec 2026, not deployed):**
  - SNI routing, and HTTP-01 challenges on `life/acme/1`;
  - iroh dial;
  - sign-up with the App Attest check;
  - CAA writes;
  - SQLite store, limits, `retire`, own domain;
  - Dockerfile and `fly.toml`.

  Proof: tests with a recorded attestation and a ClientHello fixture, then one deployment carrying a scratch name.
- [x] **Bundle B, Mac side** (strict: `host/http/`, `mac-link.ts`, `SECRETS`). Mac only: Windows has no Mac link yet (its issue). The relay's challenge is stateless (an HMAC of the Mac id and time, 24 h), the phone proves through `POST /web-address/proof`, and the origin is written only when none is set:
  - ACME account and key;
  - sign-up after pairing;
  - TLS port, renewal, CT watch;
  - `connector.origin`.

  Docs in the same PR: SECURITY.md, the glossary (web address, web relay, install attestation), `docs/use/connect.md`, `docs/use/move.md`. Proof: a demo Life (`LIFE_PORT`) gets a name end to end with the owner's phone.
- [ ] **Bundle C, iPhone app:** App Attest after the pairing proof, handed to the Mac. Proof: the real phone, once.
- [ ] **Bundle D, migration:** the owner's cutover; delete `apps/edge`, `tailscale.ts` and Funnel's docs; close #137, #1545 and #1610; send the Public Suffix List request.

## The owner's decisions (30 Nov 2026)

1. About $5 a month on Fly for the relay: yes.
2. Proof of install by the iPhone app's App Attest at pairing: yes. No App Store needed: his own builds (`install:phone`) attest in Apple's development environment, TestFlight builds by private invite in production; the relay takes both, signed by his team. The App ID needs the App Attest capability.
3. `life.ericedouard.com` stays his address, served through the relay as his own domain: nothing reconnects.
4. Delete the Tailscale Funnel path once the relay is proven: one public path.
5. Submit hostedbyme.app to the Public Suffix List now.
6. If Porkbun can't sign the zone, move hostedbyme.app's DNS to Cloudflare, DNS only.

## Debt plan

- **Tier:** hard (trust boundary, new hosted service, sign-in, migration of live state).
- **Inventory:** the public origin is decided at:
  - `core/settings.ts:157-167` and `host/http/http.ts:55-58`, its one source of truth;
  - `host/http/tailscale.ts:45-63`, which writes it;
  - `apps/edge/edge.ts`, a second path to the Mac.

  The Mac's identity is `SECRETS.macLinkKey` (`core/secret.ts:30`). The issuer comes from the origin (`oauth.ts:290`, `auth.ts:34-38`). The word "relay" is already the iroh relay (`docs/glossary.md:411`), so the new service is named "web relay".
- **Shape:** reshaped first, `mac-link.ts` takes a second pinned id on its own ALPN. The web address writes `connector.origin` the way Tailscale does now, so there is no second setting. The relay keeps routes, never keys.
- **State:**
  - New secret files: ACME account and TLS key in `SECRETS`.
  - Relay store: name → Mac id, account URL, dates, own domain, retired.
  - No IPs written to disk.
  - Nothing in `memory/` or the archive.
- **Deletes:**
  - `apps/edge/` (Worker, test, wrangler);
  - `host/http/tailscale.ts` and its CLI command;
  - Funnel's steps in `docs/use/connect.md`;
  - Tailscale steps in `docs/use/move.md`;
  - Tailscale and edge text that would outlive it: `docs/architecture.md:193-195`, `docs/tasks.md:262-263`, `docs/use/voice.md:36`, `docs/operations.md:104`, `apps/lifelog/SECURITY.md:65-66`, `apps/lifelog/apps/server/src/config.ts:211-212`, the `connect` command (`host/cli.ts:56,297`), SECURITY.md's Network section (`:113`), the glossary's "relay" line (`docs/glossary.md:411`), and `docs/plans/2026-11-27-private-relay.md:35,45`;
  - open issues #137, #1545, #1610.
- **Net lines:** about +900 (relay about 500, Mac about 350, Swift about 40, tests about 300, minus about 300 deleted). It adds lines because a hosted relay can't be zero. Reusing the Mac link and its key, instead of a new tunnel client, keeps it at this size.
- **Plan review:** reshape, fixed: TLS-ALPN-01 on 443 instead of a port-80 path the Mac had no safe place to land; a name kept by its Mac id for good, never retired for being away; the full list of Tailscale and edge text to delete; "web address" defined as the assigned name, not a synonym for the origin; why the web relay is its own deployment. Also kept in view: the new origin must count as a tunnel for the ElevenLabs webhook (`host/voice.ts:287`); the relay's design goes into `docs/architecture.md`.

## Sources
- [DCAppAttestService.isSupported always returns false on macOS 27](https://developer.apple.com/forums/thread/836329)
- [Are App Attest or DeviceCheck supported on any Macs?](https://developer.apple.com/forums/thread/682488)
- [WWDC 2026 App Attest session](https://developer-rno.apple.com/videos/play/wwdc2026/201)