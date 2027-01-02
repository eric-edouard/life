---
title: "Assistant access"
description: "Exposes Life to approved external assistants (Claude, ChatGPT and others) over a public address with end-to-end TLS."
code:
  - apps/ios/Kit/Sources/LifeTransport/WebAddressProof.swift
  - apps/ios/Life/Connector/LifeStore+WebAddress.swift
  - apps/ios/Life/Settings/Areas/Messaging/ConnectedAppsPage.swift
  - apps/ios/Life/Settings/ConnectorAddress.swift
  - apps/server/src/host/connector/mac-link.ts
  - apps/server/src/host/connector/oauth-store.ts
  - apps/server/src/host/connector/oauth.ts
  - apps/server/src/host/http/auth.ts
  - apps/server/src/host/http/mcp-tool.ts
  - apps/server/src/host/http/mcp.ts
  - apps/server/src/host/http/server.ts
  - apps/server/src/host/http/tools/owner-request-tools.ts
  - apps/server/src/host/http/tools/pairing-tools.ts
  - apps/server/src/host/http/tools/shared-write.ts
  - apps/server/src/host/http/web-address-rules.ts
  - apps/server/src/host/http/web-address.ts
  - apps/server/src/host/status/app-answer.ts
  - apps/web-relay/WIRE.md
  - apps/web-relay/app-attest.ts
  - apps/web-relay/dns.ts
  - apps/web-relay/names.ts
  - apps/web-relay/relay.ts
  - apps/web-relay/signup.ts
  - apps/web-relay/sni.ts
  - apps/web-relay/store.ts
  - docs/use/connect.md
  - apps/server/src/host/http/tools/event-tools.ts
  - apps/server/src/host/http/event-poll.ts
  - apps/server/src/host/http/event-stream.ts
---

The owner can connect Life to external assistants such as Claude or ChatGPT so they can search memory and act in Life on the owner's words. Because these assistants call from their makers' servers, Life gives the host a public address under `hostedbyme.app` routed through a web relay that never decrypts traffic: TLS terminates on the owner's computer, which alone holds the certificate's private key.

A public address grants no access on its own. Each assistant must be approved with a single-use 5-minute pairing code and can be revoked at any time. The address is created once a phone (iPhone or Android) is paired, with new addresses capped at 10 per week across all of Life. The connector is enabled by default, but no assistant is paired until the owner connects one. Anything an assistant reads goes to the company that runs it.

## Address setup, TLS, and pairing

1. **Attest the phone app** (Phone): Gets a hardware attestation from Apple or Android Keystore proving a genuine app requests this computer's address.

   To prevent bulk name grabbing, the web relay issues a one-day challenge bound to one computer. On iPhone, Apple's App Attest signs it with the computer's ID; on Android, Android Keystore signs a hardware key attestation chain with the challenge.

   The proof names no person or device and runs silently after pairing and on app open, at most once a day.

2. **Reserve the address** (Outside service): Verifies the proof and reserves either a random name or one the owner chose.

   The web relay (run by Life's developer on Fly) rejects names that resemble sign-in pages or other companies. A name stays reserved for its owner (and can move to a new computer during a planned move), with a global cap of 10 new names per week; the operator can retire a name.

   The relay writes a DNS record allowing only this computer's Let's Encrypt account to issue a certificate for the name, and stores the name, computer ID, that account, and dates, never an IP address.

3. **Obtain the host TLS certificate** (Computer): Generates a private key on the host and obtains a Let's Encrypt certificate without the key leaving the computer.

   The web relay forwards Let's Encrypt's one-time challenge to the host, which answers from memory. The host renews the certificate after two-thirds of its lifetime, retrying within minutes on failure.

   Because certificate logs make the hostname public, the host checks Cert Spotter once a day (retrying hourly on failure) for any certificate issued with another key, since the domain owner could in theory obtain one.

4. **Activate the address** (Computer): Uses the new address for assistants unless the owner already configured another address or tunnel.

   Life never overwrites an address or tunnel the owner set. A random name can be replaced once by a chosen name, keeping both valid on the same certificate so the old address still works.

   Changing the address restarts the gateway. Because tokens name the address they were issued for, connected apps must renew their tokens and some may prompt the owner to sign in again.

5. **Register the assistant** (You): Copies the address from the phone or computer into Claude, ChatGPT, or another assistant.

   Using MCP, the assistant discovers the sign-in page automatically. Registering apps may send their sign-in response only to Claude's or ChatGPT's own addresses or to a program on the same computer as the browser; assistants hosted on any other website are refused.

6. **Forward encrypted traffic through the web relay** (Outside service): Reads only the requested hostname and forwards encrypted bytes unopened to that computer.

   At the start of a TLS connection, the web relay reads the requested hostname, opens a stream to that computer over the same iroh network the phone uses, and passes encrypted bytes unopened, closing connections for unknown names.

   The relay can see IP addresses, the requested name, timestamps, and traffic volume. If the computer is off, no copy answers elsewhere. See [Encrypted phone connection](private-connection.md).

7. **Terminate TLS on the host** (Computer): Recognizes the web relay by its fixed ID and decrypts the traffic with its own key.

   The relay can reach only two doors on the computer (this encrypted port and the certificate challenge), never the phone's protocol.

   After decryption, sign-in pages, brand files, and published pages are open to visitors; everything else requires a token. See [Published pages](published-pages.md).

8. **Approve the connection** (Computer): Shows the app name and redirect destination on Life's approval page, where the owner enters the pairing code.

   Sign-in uses OAuth with PKCE so an intercepted response is useless.

   A wrong or expired code reloads the page, which reminds the owner to enter a code only if they started the connection. Unapproved apps remain in memory only.

9. **Issue access and renewal tokens** (Computer): Signs a 1-hour access token and a 90-day renewal token bound to one address and one app.

   Each renewal replaces the renewal token (allowing one grace reuse within a minute if an app lost the response), and the host stores only its hash.

   Life is the sole issuer; each token binds one address and one app, so tokens from another service are refused.

10. **Verify the token on every call** (Computer): Checks the token's signature, expiration, address, and active pairing before reading any memory.

    Invalid tokens receive a refusal pointing to sign-in.

    The host also distinguishes ordinary paired assistants, the owner's phone, and apps paired under an agent's name to decide which tools are allowed. See [Security and privacy](security.md).

## Permissions, pairing codes, and revocation

| Client type | Allowed tools | Restricted or denied |
| --- | --- | --- |
| **Ordinary paired assistant** | Counts as the owner: search memory, chats, and payments; edit to-do items and most settings; correct memory; preview a deletion (confirming sends a 10-minute card to the owner's Life app); propose a draft; start full-access agents; record the owner's answer to an ordinary request | Cannot create pairing codes, act inside a chat, approve or enable plugins, widen plugin chat reads, confirm its own memory deletion, confirm "Are you sure?", show the screen, or unlock a Mac |
| **App paired under an agent's name** | Agent-scoped reads (capped to a fixed size) and non-owner tools | All owner-reserved tools are refused |
| **Owner's phone or Mac app** | Full owner controls, including pairing codes, in-chat acts, plugin approvals, deletion confirmations, and "Are you sure?" | Screen control and Mac unlock are phone-only |

- **Draft approval by a paired assistant** (Computer): Choosing a draft's send option sends it exactly as shown.

  The tool's instructions allow this only after the owner's explicit answer in that chat, so the owner relies on the assistant to follow them. See [Draft approval and sending](approved-send.md).

- **Pairing codes** (Phone): Generates a single-use 6-character code when the owner taps **Connect an app** on the phone or reads a code on the computer.

  Each code lasts 5 minutes, works once, and locks out after 5 wrong tries; a new code replaces the previous one. Only the owner's phone or Mac app can create a code remotely, never an assistant.

  A typed code approves an ordinary app and never grants phone privileges, which require the secret inside the QR code.

- **Waiting for events** (Computer): Lets an assistant ask for new messages, calls, payments, arrivals, or answers to its requests since its last check by polling or over one open connection. See [MCP tools](../mcp-tools.md).

- **Revocation** (You): Revokes an app on the phone so its tokens stop working from the next call.

  The host deletes the app and its renewal tokens together, invalidating even unexpired access tokens on the next call because pairing is checked per call. Re-pairing requires a new code.

  Turning off the connector stops the address for all assistants and disconnects the phone as well. Data an assistant already read stays with the company that runs it.

See also: [Connect ChatGPT or Claude](../../devices-and-connections/connect-chatgpt-or-claude.md#privacy-and-security).
