---
title: "Encrypted phone connection"
description: "The phone reaches the owner’s computer from any network over an encrypted link that only a paired phone can open."
code:
  - docs/SECURITY.md
  - apps/android/app/src/main/kotlin/com/ericedouard/life/maclink/Pairing.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/maclink/MacLinkSecret.kt
  - apps/ios/Kit/Sources/LifeReadState/LifeConnection.swift
  - apps/ios/Kit/Sources/LifeTransport/Credentials.swift
  - apps/ios/Kit/Sources/LifeTransport/MCPClient.swift
  - apps/ios/Kit/Sources/MacLink/MacLinkAddress.swift
  - apps/ios/Kit/Sources/MacLink/MacLinkSecret.swift
  - apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift
  - apps/ios/Kit/Sources/MacLink/PairLink.swift
  - apps/ios/Kit/Sources/ServerAPI/MacReach.swift
  - apps/ios/Life/DesignSystem/OutOfReachNotice.swift
  - apps/ios/Life/Pendant/IncidentNotifier.swift
  - apps/ios/Life/Root/RootView.swift
  - apps/ios/Life/Settings/Areas/Computer/ComputerConnectionPage.swift
  - apps/ios/Life/Settings/PairingCard.swift
  - apps/ios/project.yml
  - apps/server/src/core/secret.ts
  - apps/server/src/host/cli.ts
  - apps/server/src/host/connector/mac-link.ts
  - apps/server/src/host/connector/oauth-store.ts
  - apps/server/src/host/connector/oauth.ts
  - apps/server/src/host/http/auth.ts
  - apps/server/src/host/http/server.ts
  - apps/server/src/host/http/tools/pairing-tools.ts
  - apps/server/src/host/http/voice-forward.ts
  - apps/server/src/host/platform/never-sleep.ts
  - apps/server/src/host/platform/phone-link.ts
  - apps/server/src/host/processes/voice.ts
  - apps/mac/Sources/LifeAppCore/SetupAI.swift
  - apps/server/src/host/http/tools/host-tools.ts
---

The phone reaches the owner’s computer from any network over an encrypted link that only a paired phone can open.

After one scan of a QR code, the phone app reaches the host on the owner’s Mac or PC from home, another Wi-Fi network or mobile data. The owner needs no VPN, no Tailscale, no domain name and no open port on the router.

A computer at home usually has no address that a phone can call. Life uses iroh, an open-source networking library: each device has a key, and the phone asks for the computer by its public key. An iroh relay on the internet carries the encrypted bytes until the two devices reach each other directly. The relay cannot read them.

The key gives no access by itself. The computer accepts only the ids of phones that proved the secret in the QR code, and every request still needs an access token that the host checks.

The link is on by default and starts at the first pairing. It depends on a public iroh relay whose address is fixed in the code. The Android app uses the same link.

## Steps

1. **Computer key** (Computer): At the first pairing, the host makes a secret key. Its public half becomes the computer’s id on the link.

   The key is stored in the host’s private state folder and never leaves the computer. The link starts within 5 seconds of the key being made. A computer that has never paired a phone has no key and sends nothing to the iroh relay.

   On Windows, the host first checks that the iroh component loads. If it does not, the QR code carries no key and the phone needs an HTTPS address instead.

2. **Pairing QR code** (Computer): The computer shows a QR code with its public key, the iroh relay address, a short code and a separate secret.

   The code has 6 characters, lasts 5 minutes and allows 5 wrong tries. The secret is 32 random bytes and appears only inside the QR code. The host keeps hashes of both.

   The two are separate on purpose. The short code can be read aloud or typed, and it approves an ordinary app. Only the secret in the QR code gives a device the rights of the owner’s phone.

   Voice uses the phone’s Life grant, so one scan pairs both.

3. **Proof of pairing** (Computer): The phone sends the code, the secret and its ids. If they are right, the host stores the ids as paired.

   This uses its own protocol, before the phone may send any request. The host answers only “ok” or “refused”. One proof may name at most 4 ids, and a second phone cannot reuse a code that another phone has proved.

   The phone then signs in with the same code and receives its access tokens. If the pairing fails, the phone keeps its earlier pairing.

4. **Finding the computer** (Phone): The phone asks the iroh relay from the QR code for the computer’s public key. No public directory lists the computer.

   The phone stores a key and a relay, never the computer’s home address, so a new address at home changes nothing. Public discovery is off on both sides.

   The phone tries for up to 10 seconds, with one second between tries. All requests of the app then share one connection.

5. **iroh relay** (Outside service): Passes encrypted bytes between the two devices. It cannot read them.

   The relay is n0’s public iroh relay in Singapore. Life’s developer does not run it. It sees both devices’ IP addresses and ids, when they connect and how much data moves. The content is encrypted between the phone’s key and the computer’s key.

   Its address is a constant in the host’s code. There is no setting to choose another relay: that takes a changed build and a new pairing. This is not the web relay, which serves paired assistants. See [Assistant access](assistant-access.md).

6. **Phone id check** (Computer): The host compares the caller’s id with its paired phones. An unknown id is closed before a request is read.

   iroh proves that the caller holds the key behind its id, so an id cannot be copied. If the host cannot read its list of paired phones, it also closes the connection.

   Two exceptions exist: a phone that is proving a pairing code, and the web relay, recognised by its fixed id. Neither can use the phone’s protocol. See [Security and privacy](security.md).

7. **Requests over the link** (Computer): Each request gets its own stream to the host: tools, recordings, files, notification words and the screen.

   The host pipes each stream to its own port on the computer. Tools and files go to the gateway, which checks an access token on every request. Only paired phones can send recordings. The gateway uses a separate key on the computer to forward them to the voice server.

   A stream is read only as fast as the other side takes it, so a large upload does not fill memory. An upload may last as long as needed, but it fails after 60 seconds without movement. See [Computer control](screen-control.md).

8. **Reconnection** (Phone): If a connection fails, the phone drops it, and the next request opens a new one automatically.

   After a network change or computer sleep, an old connection can look open while nothing arrives. Ordinary reads therefore stop after 10 seconds and drop that connection. The app also reads again when the phone regains a network.

   The host prevents most sleep while “Never sleep” is on, pausing it on low battery or overheating (on macOS via thermal warnings and CPU speed limits; on Windows via non-admin ACPI thermal zone counters where exposed by the hardware). A new installation starts with it off, and the phone asks for the choice during its setup steps. From **Settings**, **Computer**, the owner can also put the computer to sleep with **Sleep now**; only someone at the computer can then wake it. See [Process supervision and recovery](keep-running.md).

## Other paths

- **Phone keys** (Phone): The phone makes one secret, keeps it in its protected storage, and derives its keys from it.

   An iPhone has two keys: one for the app, and one for the small extension that fetches a notification’s words. Each process has its own id, so both can be connected at the same time. An Android phone has one key.

   The secret is made once per installation. It is kept in the iPhone’s Keychain, or sealed by a key of Android’s Keystore. If the Keychain is still locked after a restart, the phone waits instead of connecting under a new identity. See [Notification privacy](notification-privacy.md).

- **Direct path** (Phone): When iroh finds a way between the two devices, traffic moves from the relay to that direct path.

   The app asks for permission to use the local network so that a phone at home can connect to the computer without a detour. iroh makes the change under an open connection.

   Some networks allow no direct path. The relay then keeps carrying the traffic, still encrypted, and the only difference is a longer route.

- **Unreachable computer** (Phone): Reports whether the phone is offline or the computer is unreachable, and since when.

   Pages already read stay visible. Actions that need the computer are blocked.

   The phone sends a notification after two minutes without an answer while it has a network, and another when the computer is back. The phone must be the one to say so, because a computer that is off cannot. It can only judge while the phone's operating system lets the app run.

- **HTTPS fallback** (Phone): Phones paired before the link existed reach the computer at a web address instead.

   An older pairing holds no computer key, so its requests go to the address it was paired with. Scanning a new QR code moves the phone to the private link and replaces the old pairing.

   The web address itself needs a paired phone to be created. See [Assistant access](assistant-access.md).

- **Revocation and off switch** (You): The owner can revoke one phone, or turn off the connector, which cuts off every phone and assistant.

   Revoking a phone removes its sign-in and its ids from the host. Its access tokens are refused from the next call, and an open link closes within about a second. An open view of the computer’s screen ends within about a second.

   The Connector switch stops the link, the relay traffic and the web address together. It is on by default. Turning it off from the phone disconnects that phone too, so it can only be turned on again at the computer.

Privacy and security: [Pair or remove a device](../../devices-and-connections/pair-or-remove-a-device.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
