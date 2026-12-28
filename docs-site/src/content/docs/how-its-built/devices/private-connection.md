---
title: Private connection
description: How does a phone reach the host from any network, and who can see the traffic?
---

The phone calls the host by its public key, not by an address. The host checks two things in order: is this device paired, and does this request carry a valid token.

<!-- visual: private-connection -->

## Pairing

The QR code carries the connector's address, a 6-character code and a secret of 32 random bytes. For a connection through iroh, it also carries the host's public key and the relay's address. The code lasts 5 minutes and stops after 5 wrong tries.

1. The phone opens `life/pair/1` and sends the code, the secret and its ids. The host answers `ok` or `refused`, and lets those ids in for the sign-in.
2. The phone signs in with the same code and secret. This spends the code and pairs the ids.

An id is the public half of a device's key. iroh proves that the caller holds the other half. An iPhone has two ids, one for the app and one for its notifications. Android has one.

The code alone can approve an ordinary app. Only the secret gives the rights of the owner's phone. Keep the QR code private while the code is valid.

## What the relay sees

| It sees | It cannot see |
| --- | --- |
| Both IP addresses and ids | Requests and answers |
| When the devices connect | Tokens |
| How much data moves | Files and recordings |

The relay is n0's public iroh relay in Singapore. Its address is fixed in the code. iroh moves to a direct path when it finds one. Otherwise the relay keeps carrying the traffic.

## Each request

| Check | If it fails |
| --- | --- |
| The caller's id is paired | The connection closes with code 401. No request is read |
| The host can read its list of ids | The connection closes with code 0 |
| The access token is valid | HTTP 401 or 403 |

The phone opens `life/1` and sends each request on its own stream. The host passes the stream to its own local port, where the token is checked.

## Revoking a phone

One write removes the phone's sign-in, renewal token and ids. Its access token is refused at the next request. An open link closes at once, or within about a second if another process made the change. A voice request that the host already accepted can still finish.

## In the code

- `apps/server/src/host/connector/mac-link.ts`: the link and the id check
- `apps/server/src/host/connector/link-admission.ts`: which ids are let in
- `apps/server/src/host/connector/oauth.ts`: the code, the secret and the tokens
- `apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift`: the iPhone's side
- `apps/android/app/src/main/kotlin/com/ericedouard/life/maclink/MacLink.kt`: the Android side

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Pair or remove a device](../../devices-and-connections/pair-or-remove-a-device.md#privacy-and-security).

More detail: [Private connection, step by step](../../reference/how-it-works/private-connection.md).
