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

Exposes Life to approved external assistants (Claude, ChatGPT and others) over a public address with end-to-end TLS.

The owner can connect Life to an assistant such as Claude or ChatGPT. The assistant can then search the owner’s memory and act in Life on the owner’s words.

These assistants call from their makers’ servers, so they need a public web address. Life gives the computer an address under hostedbyme.app. A web relay passes the traffic on without opening it: the encryption ends on the owner’s computer, which alone holds the certificate’s key.

A public address can be found by anyone, so the address gives no access. Each assistant must be approved with a code that lasts 5 minutes and works once, and the owner can revoke it at any time.

The address is created after a phone (iPhone or Android) is paired. New addresses are limited to 10 a week for all of Life. The connector is on by default, but no assistant is paired until the owner does it. What an assistant reads also goes to the company that runs it.

## Steps

1. **Phone app attestation** (Phone): The paired phone gets a hardware attestation from Apple or Android Keystore that a genuine app asks for this computer’s address.

   The web relay first gives a challenge that is valid for one day and for one computer. On iPhone, Apple’s App Attest signs it together with the computer’s id. On Android, Android Keystore signs a hardware key attestation chain with the challenge. The proof names no person and no device.

   Without this, anyone could take names in bulk. The phone does it silently after pairing and when the app opens, at most once a day.

2. **Address reservation** (Outside service): The web relay checks the proof and reserves a name: a random one, or one the owner chose.

   Life’s developer runs the web relay, on Fly. It refuses names that look like a sign-in page or another company. A name stays reserved for its owner, who can move it to a new computer during a planned move. It allows 10 new names a week in total, and its operator can retire one.

   The relay writes a DNS record that lets only this computer’s Let’s Encrypt account obtain a certificate for the name. It stores the name, the computer’s id, that account and dates, never an IP address.

3. **Host TLS certificate** (Computer): The host makes its own key and gets a certificate from Let’s Encrypt. The key never leaves the computer.

   Let’s Encrypt asks the address for a one-time answer. The web relay passes that question to the host, which answers from memory. The host renews the certificate after two thirds of its life and tries again within minutes if the first one fails.

   The name becomes public in the certificate logs. Once a day the host searches those logs through Cert Spotter for a certificate made with another key, because the owner of the domain could in theory obtain one; a failed check retries every hour.

4. **Active address** (Computer): The new address becomes the one assistants use, unless the owner already set another address.

   Life never replaces an address or a tunnel that the owner set. A random name can be replaced once by a chosen one. Both names then stay valid on the same certificate, so the old address still leads to the computer.

   The host restarts its gateway after a change of address. Tokens name the address they were made for, so an app must renew its token, and some apps may ask the owner to sign in again.

5. **Assistant registration** (You): The owner copies the address from the phone or the computer into Claude, ChatGPT or another assistant.

   MCP is the open protocol that these assistants use to call tools. The app finds the sign-in page by itself from the address.

   A registering app may only send its sign-in answer to Claude’s or ChatGPT’s own addresses, or to a program on the same computer as the browser. An assistant hosted on any other website is refused.

6. **Web relay** (Outside service): The relay reads only the name a visitor asks for, then passes the encrypted bytes to that computer.

   The start of an encrypted web connection names the site it wants. The relay looks up that name and opens a stream to the computer over the same iroh network that the phone uses. It passes everything else unopened, and closes connections for unknown names.

   It can see IP addresses, the requested name, times and amounts. If the computer is off, there is no copy elsewhere to answer, so the assistant cannot use Life. See [Encrypted phone connection](private-connection.md).

7. **Host TLS termination** (Computer): The host recognises the web relay by its fixed id, then decrypts the traffic with its own key.

   The relay may use only two doors on the computer: this encrypted port and the certificate question. It cannot use the phone’s protocol.

   After decryption, the gateway handles the request like any other. The sign-in pages, the brand files and published pages are open to visitors. Everything else needs a token. See [Published pages](published-pages.md).

8. **Approval page** (Computer): Life’s own page names the app and where the answer goes. The owner types the code to approve it.

   The sign-in is OAuth with PKCE: the app must later prove that it is the one that started the sign-in, so an intercepted answer is useless.

   A wrong or expired code shows the page again. The page asks the owner to type the code only if the owner started the connection. An app that nobody approves is kept only in memory.

9. **Access tokens** (Computer): The host signs a token for one hour, and gives the app a second one to renew it.

   The renewal token lasts 90 days and is replaced at each use. It works once more within a minute, for an app that lost the answer. The host stores only its hash.

   Life is the only issuer of these tokens. Each token names one address and one app, so a token from another service is refused.

10. **Per-call token check** (Computer): For each call, the host checks the signature, the end time, the address and that the app is still paired.

   A call without a valid token gets a refusal that says where to sign in. No memory is read before this check.

   The host also knows whether the token belongs to an ordinary app, to the owner’s phone, or to an app paired under an agent’s name. That decides which tools it may use. See [Security and privacy](security.md).

## Other paths

- **Pairing code** (Phone): The owner taps “Connect an app” on the phone, or reads one on the computer.

   The code has 6 characters, lasts 5 minutes, works once and stops after 5 wrong tries. A new code replaces the last one. Only the owner’s phone or Mac app can make one remotely, never an assistant.

   A typed code approves an ordinary app. It can never give the rights of the owner’s phone, which need the secret inside the QR code.

- **Assistant tool permissions** (Computer): It can search memory, chats and payments, and carry out the owner’s words. Phone-only actions are refused.

   An ordinary paired assistant counts as the owner. It can change to-do items and most settings, correct memory, preview a deletion (confirming sends a 10-minute card to the owner’s Life app), propose a draft, start agents with full access and record the owner’s answer to an ordinary request. Choosing the send option of a draft sends it exactly as shown. The tool’s instructions allow this only after the owner’s explicit answer in that chat, so the owner relies on the assistant to follow them.

   Only the owner’s phone or Mac app can make pairing codes, act inside a chat, approve a plugin or its action, turn a plugin on, let a plugin read more chats, confirm a connected assistant’s memory deletion, or confirm “Are you sure?”. Only the phone can show the screen or unlock a Mac.

   An app paired under an agent’s name has less: tools reserved for the owner are refused, and its reads are cut to a fixed size. See [Draft approval and sending](approved-send.md).

- **Waiting for events** (Computer): An assistant can ask for new messages, calls, payments, arrivals or answers to its requests since its last check, by asking again or over one open connection. See [MCP tools](../mcp-tools.md).

- **Revocation** (You): The owner revokes one app on the phone. Its tokens stop working from its next call.

   The host removes the app and its renewal tokens together, and records the change. Even a token with time left is refused, because every call checks that the app is still paired. Pairing it again needs a new code.

   Turning off the connector stops the address for all assistants, and disconnects the phone too. What an assistant already read stays with the company that runs it.

Privacy and security: [Connect ChatGPT or Claude](../../devices-and-connections/connect-chatgpt-or-claude.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
