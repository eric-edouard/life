# The push relay's wire

What `relay.ts` answers on `life-push.fly.dev`. It holds the app's APNs key, so no install's own server does; it only
forwards a push that is ids only, but for one kind: `heyLife.activity`, the Hey Life Live Activity's state, which
carries the ask's words, its step, the answer's first line or the reason it ended (the owner's ruling of 21 Dec 2026:
"privacy not an issue, it's literally their phone and they decided to talk to it"). Nothing is kept: the hourly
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

`token` is the phone's push token, hex, 16 to 512 characters. `push` is the `RelayPush` schema in `push.ts`: a `kind` from its fixed list, a `level` where the kind has one, and push ids of
16 hex characters; never a word, a ref, a name or a count. `apns-request.ts` writes each kind's alert; the phone reads
the card itself from its connector.

`heyLife.activity` is the exception: `{event, kind, state, staleAt?}`, where `state` is the phone's `HeyLifeState` as
its JSON coding writes it (`RelayPush` in `push.ts`: the ids-only `Push` Life sends never carries one), each words
field at most 300 characters. `token` is then the Live Activity's push token, or the app's push-to-start token for
`event: "start"`; the relay sends it to Apple with `apns-push-type: liveactivity`,
priority 10, on the topic `<APNS_TOPIC>.push-type.liveactivity`:

```json
{
  "token": "0123456789abcdef0123456789abcdef",
  "push": {
    "event": "update",
    "kind": "heyLife.activity",
    "staleAt": 1798000000,
    "state": {
      "asked": "What is on tomorrow",
      "id": "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f",
      "joinsUntil": 819000030,
      "phase": { "answering": { "entry": 4127 } },
      "wakes": [{ "end": 819000010, "start": 819000000 }]
    }
  }
}
```

A caller is held by the `fly-client-ip` header Fly's proxy stamps. The relay sends to Apple's production host with its
key and topic (`APNS_TOPIC`), and answers what Apple answered.

| Status                            | Body                                                 | When                                                                                                                           |
| --------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Apple's status (200, 400, 410, …) | Apple's body; its `apns-id` header, when it gave one | The push was forwarded                                                                                                         |
| 400                               | `{"reason":"BadRequest"}`                            | A body that is not JSON, not exactly `{token, push}`, a token or push of the wrong shape, or a request with no `fly-client-ip` |
| 413                               | `{"reason":"PayloadTooLarge"}`                       | A body over 4096 bytes                                                                                                         |
| 429                               | `{"reason":"TooManyRequests"}`                       | More than 3000 pushes an hour from one caller (checked first), or more than 300 an hour to one token                           |
| 502                               | `{"reason":"APNsUnreachable"}`                       | Apple could not be reached                                                                                                     |
| 404                               | `not found`                                          | Any other path, or a method other than `POST` on `/push`                                                                       |

## `GET /health`

`200 ok`, for Fly's check.

## Start

The process refuses to start unless `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APNS_TEAM_ID` and `APNS_TOPIC` are set. The
topic is the app's bundle id (`fly.toml`); `topic.test.ts` keeps it equal to `PHONE_BUNDLE_ID` in the app's project.yml.
It listens on `PORT` (8080).

## Rules

Each rule's id names its rejection test (`*.test.ts` in this folder; `scripts/gates/relay-wire.test.ts` fails on an id no test
names).

| Rule                                                                           | Id                                      |
| ------------------------------------------------------------------------------ | --------------------------------------- |
| Anything but `GET /health` and `POST /push` is 404                             | `push-relay-not-found`                  |
| Not exactly `{token, push}` of the right shapes is 400; over 4096 bytes is 413 | `push-relay-ids-only`                   |
| A request Fly did not stamp is 400                                             | `push-relay-unstamped-caller`           |
| 3000 an hour per caller, 300 per token                                         | `push-relay-hourly-limits`              |
| Each counter holds 10,000 keys, and a flood of one never resets the other      | `push-relay-token-flood-keeps-ip-limit` |
| Every example here parses under `push.ts`                                      | `push-relay-wire-examples-parse`        |
