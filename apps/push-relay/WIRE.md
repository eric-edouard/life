# The push relay's wire

What `relay.ts` answers on `life-push.fly.dev`. It holds the app's APNs key and the key that sends through Google's push
service, so no install's own server does; it only
forwards identifiers or a sealed Live Activity. The relay sees the token, length, event, priority,
generation, sequence and timing. It has no activity key. Nothing is kept: the hourly
counters are in memory, and a log line holds the push kind and the token's first 8 characters, never the token whole,
never an id and never a word.

## `POST /push`

The body is JSON, at most 4096 bytes, with exactly two keys:

```json
{
  "token": "0123456789abcdef0123456789abcdef",
  "push": { "kind": "requestForOwner.new", "pushId": "0123456789abcdef" }
}
```

`token` is the phone's push token: Apple's, hex, 16 to 512 characters, or an Android phone's, as Google makes it
(`GOOGLE_TOKEN` in `push.ts`: it always holds a colon, so the token alone says which service the push goes through). `push` is the `RelayPush` schema in `push.ts`: a `kind` from its fixed list, a `level` where the kind has one, and push ids of
16 hex characters; never a word, a ref, a name or a count. `apns-request.ts` writes each kind's alert; the phone reads
the card itself from its connector.

To an Android phone the push goes through Google's push service (Firebase Cloud Messaging) as data alone: `kind`, `level`,
`pushId`, or `removed` (its ids with commas between), never a title or a word, not even an alert's fixed ones; at high
priority only when the phone will show it. `liveActivity` and `voice.ready` are refused for one.

A `liveActivity` carries a sealed state. The phone and host share a dedicated 32-byte key.
The host compresses the composed JSON with raw DEFLATE and uses AES-256-GCM with
UTF-8 authenticated data `2|generation|event|sequence` (substitute decimal numbers and
the event). The base64 box contains a fresh 12-byte nonce, ciphertext and 16-byte tag.
The relay checks that both events agree. Only the host retries an activity after checking
the current binding. The response header `apns-environment` identifies the attempted
Apple host. Only a 400 with reason `BadDeviceToken` permits one freshly sealed retry
with `push.environment` set to the other host (`sandbox` or `production`).
Activity tokens use a parity digit and a dot
followed by base64 of the hex-decoded bytes. Append a zero nibble for an odd
length and set the digit to 1, otherwise use 0. The example uses dummy bytes. `token` is then the Live Activity's push token, or the app's push-to-start token for
`event: "start"`; the relay sends it to Apple with `apns-push-type: liveactivity`,
the push's own `priority` (10 for news, 5 for agents alone or a sign of life), on the topic `<APNS_TOPIC>.push-type.liveactivity`:

```json
{
  "token": "0.ASNFZ4mrze8BI0VniavN7w==",
  "push": {
    "event": "update",
    "kind": "liveActivity",
    "priority": 10,
    "staleAt": 1798000000,
    "state": {
      "v": 2,
      "generation": 7,
      "event": "update",
      "sequence": 2,
      "box": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    }
  }
}
```

Readable activity payloads, including `heyLife.activity`, are refused.

A caller is held by the `fly-client-ip` header Fly's proxy stamps. The relay sends to Apple's production host with its
key and topic (`APNS_TOPIC`), and answers what Apple answered. For an Android phone it answers in the same words: 200, 410
when Google calls the token gone (`UNREGISTERED` alone), else Google's status and reason, which keep the token.

| Status                            | Body                                                 | When                                                                                                                           |
| --------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Apple's status (200, 400, 410, …) | Apple's body; its `apns-id` header, when it gave one | The push was forwarded (Google's answer as said above)                                                                                                         |
| 400                               | `{"reason":"BadRequest"}`                            | A body that is not JSON, not exactly `{token, push}`, a token or push of the wrong shape, or a request with no `fly-client-ip` |
| 413                               | `{"reason":"PayloadTooLarge"}`                       | A body over 4096 bytes                                                                                                         |
| 429                               | `{"reason":"TooManyRequests"}`                       | More than 6000 pushes an hour from one caller (checked first), or more than 1000 an hour to one token                           |
| 502                               | `{"reason":"APNsUnreachable"}`, or `"GoogleUnreachable"` | Apple, or Google, could not be reached                                                                                                     |
| 404                               | `not found`                                          | Any other path, or a method other than `POST` on `/push`                                                                       |

## `GET /health`

`200 ok`, for Fly's check.

## Start

The process refuses to start unless `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APNS_TEAM_ID`, `APNS_TOPIC` and
`FCM_SERVICE_ACCOUNT` (the sending service account's JSON key, in base64) are set. The
topic is the app's bundle id (`fly.toml`); `topic.test.ts` keeps it equal to `PHONE_BUNDLE_ID` in the app's project.yml.
It listens on `PORT` (8080).

## Rules

Each rule's id names its rejection test (`*.test.ts` in this folder; `scripts/gates/relay-wire.test.ts` fails on an id no test
names).

| Rule                                                                           | Id                                      |
| ------------------------------------------------------------------------------ | --------------------------------------- |
| Anything but `GET /health` and `POST /push` is 404                             | `push-relay-not-found`                  |
| Not exactly `{token, push}` of the right shapes is 400; over 4096 bytes is 413 | `push-relay-ids-only`                   |
| A Live Activity or `voice.ready` for an Android phone is 400 | `push-relay-google-ids-only` |
| A request Fly did not stamp is 400                                             | `push-relay-unstamped-caller`           |
| 6000 an hour per caller, 1000 per token                                        | `push-relay-hourly-limits`              |
| Each counter holds 10,000 keys, and a flood of one never resets the other      | `push-relay-token-flood-keeps-ip-limit` |
| Every example here parses under `push.ts`                                      | `push-relay-wire-examples-parse`        |
| Ordinary pushes remain valid and readable activities are refused                       | `push-relay-public-versions`            |
