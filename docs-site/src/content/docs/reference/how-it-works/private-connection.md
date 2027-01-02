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

After scanning a single QR code, the phone app reaches the host on the owner's Mac or Windows PC from home Wi-Fi, another network, or mobile data—with no VPN, Tailscale, domain name, or open router port.

Because a home computer rarely has a directly callable address, Life uses iroh, an open-source networking library: each device holds a key pair, and the phone locates the computer by its public key. A public iroh relay forwards encrypted bytes until the two devices establish a direct path; the relay cannot read the traffic. Knowing the public key alone grants no access—the host accepts only phone IDs that proved the secret in the QR code, and every request still requires a valid access token.

The encrypted link is on by default, starts at the first pairing, and uses the same mechanism on both iPhone and Android. Its relay address is fixed in code.

## Steps

1. **Computer key** (Computer): Generates a secret key on first pairing whose public half becomes the computer's ID on the link.

   The secret key stays in the host's private state folder and never leaves the computer. The link starts within 5 seconds of key generation. A computer that has never paired a phone generates no key and sends no traffic to the iroh relay.

   On Windows, the host first verifies that the iroh component loads; if it does not, the QR code omits the key and the phone pairs over an HTTPS address instead.

2. **Pairing QR code** (Computer): Displays a QR code containing the computer's public key, iroh relay address, a short pairing code, and a separate secret.

   The pairing code is 6 characters, expires after 5 minutes, and allows 5 wrong tries. The secret is 32 random bytes embedded only in the QR code, and the host stores hashes of both.

   Separating the two limits risk: the short code can be spoken or typed to authorize an ordinary app, whereas only the QR-only secret grants full paired-phone privileges. Voice shares the phone's Life grant, so one scan pairs both.

3. **Proof of pairing** (Computer): Verifies the phone's code, secret, and IDs over a dedicated pre-request protocol before recording the phone as paired.

   The host responds only with “ok” or “refused”. Each proof binds at most 4 IDs, and a second phone cannot reuse a code already proven by another phone. The phone then signs in with the same code to receive access tokens; if pairing fails, any previous pairing stays intact.

4. **Finding the computer** (Phone): Queries the iroh relay from the QR code using the computer's public key, with public discovery disabled on both sides.

   Because the phone stores a public key and relay rather than a home IP address, IP changes at home require no reconfiguration. The phone retries for up to 10 seconds at 1-second intervals, and all app requests multiplex over one connection.

5. **iroh relay** (Outside service): Forwards encrypted bytes between the phone and computer without being able to read them.

   Life uses n0's public iroh relay in Singapore (not operated by Life's developer). The relay observes both devices' IP addresses, IDs, connection timestamps, and traffic volume, while payload content stays encrypted end to end between device keys.

   The relay address is hardcoded; switching relays requires a custom build and a fresh pairing. This iroh relay is separate from the web relay used by paired assistants. See [Assistant access](assistant-access.md).

6. **Phone id check** (Computer): Compares the caller's cryptographically verified ID against the paired phone list and closes unknown connections before reading any request.

   iroh verifies that the caller holds the private key behind its ID, so IDs cannot be spoofed. If the host cannot read its paired-phones list, it closes the connection as well. Two narrow exceptions exist—a phone proving a pairing code, and the web relay identified by its fixed ID—neither of which can use the phone protocol. See [Security and privacy](security.md).

7. **Requests over the link** (Computer): Opens an independent stream per request—tools, recordings, files, notification text, and screen control—piped to local host ports.

   Tools and files route through the gateway, which validates an access token on every request. Only paired phones can upload recordings, which the gateway forwards to the voice server using a separate local key. Streams apply backpressure so large uploads do not exhaust memory; uploads have no total time limit, but fail after 60 seconds without progress. See [Computer control](screen-control.md).

8. **Reconnection** (Phone): Drops broken connections and opens a new one automatically on the next request.

   After a network switch or computer sleep, a stale connection can appear open while returning nothing, so ordinary reads time out after 10 seconds and drop the connection. The app also refreshes when the phone regains connectivity.

   While **Never sleep** is enabled (off on fresh installs and offered during phone setup), the host prevents most sleep, pausing on low battery or overheating (via thermal warnings and CPU speed limits on macOS, or non-admin ACPI thermal zone counters where exposed on Windows). From **Settings → Computer**, the owner can tap **Sleep now** to put the computer to sleep until someone wakes it locally. See [Process supervision and recovery](keep-running.md).

## Other paths

- **Phone keys** (Phone): Generates one per-installation secret in protected storage and derives the phone's device keys from it.

  An iPhone derives two keys—one for the main app and one for the notification extension—so both processes can connect simultaneously; Android derives one key. The secret is stored in the iPhone Keychain or sealed by Android Keystore. If the iPhone Keychain is still locked after a reboot, the phone waits rather than connecting under a new identity. See [Notification privacy](notification-privacy.md).

- **Direct path** (Phone): Switches traffic over an open connection from the relay to a direct peer-to-peer path whenever iroh finds one.

  The app requests local network permission so a phone on the same home Wi-Fi connects directly without detours. If a network blocks direct paths, encrypted traffic continues flowing over the relay with added latency only.

- **Unreachable computer** (Phone): Reports whether the phone is offline or the computer is unreachable, and since when.

  Previously loaded pages remain visible while actions requiring the computer are blocked. When the phone has network access but cannot reach the computer for 2 minutes, it sends a notification—and another when the computer returns—subject to when the phone OS lets the app run.

- **HTTPS fallback** (Phone): Keeps older pairings created before the encrypted link working over their paired HTTPS address.

  Scanning a new QR code migrates the phone to the encrypted link and replaces the old pairing. Creating the HTTPS web address itself requires a paired phone. See [Assistant access](assistant-access.md).

- **Revocation and off switch** (Owner): Lets the owner revoke a single phone or turn off the connector to disconnect all phones and assistants.

  Revoking a phone removes its sign-in and IDs from the host, rejecting its tokens immediately and closing any active link or screen view within about 1 second. Turning off the **Connector** switch (on by default) stops the encrypted link, relay traffic, and web address together; toggling it off from the phone disconnects that phone too, so it must be re-enabled at the computer.

## Next steps

- [Pair or remove a device](../../devices-and-connections/pair-or-remove-a-device.md#privacy-and-security): privacy and security details for device pairing
- [How it works](../how-it-works.md): overview of every subsystem in Life
