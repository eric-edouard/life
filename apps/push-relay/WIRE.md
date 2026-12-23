# The push relay's wire

What `relay.ts` answers on `life-push.fly.dev`. It holds the app's APNs key and the key that sends through Google's push
service, so no install's own server does; it only
forwards a push that is ids only, but for one kind: `liveActivity`, the Live Activity's state, which carries what the
owner asked, by voice or typed in the app, Life's step, the answer's first line or the reason it ended, and his agents'
steps, titles and providers (the owner's rulings of 21 Dec 2026, "privacy not an issue, it's literally their phone and
they decided to talk to it", and of 22 Dec 2026 for typed asks and agents). Nothing is kept: the hourly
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
priority only when the phone will show it. `liveActivity`, `heyLife.activity` and `voice.ready` are refused for one.

`liveActivity` is the exception: `{event, kind, priority, state, staleAt?, stays?}`, where `state` is the phone's
`LifeActivityState` as its JSON coding writes it (`RelayPush` in `push.ts`: the ids-only `Push` Life sends never carries
one), each words field at most 300 characters, an agent's at most 80, and `stays` how many seconds an end stays up. `token` is then the Live Activity's push token, or the app's push-to-start token for
`event: "start"`; the relay sends it to Apple with `apns-push-type: liveactivity`,
the push's own `priority` (10 for news, 5 for agents alone or a sign of life), on the topic `<APNS_TOPIC>.push-type.liveactivity`:

```json
{
  "token": "0123456789abcdef0123456789abcdef",
  "push": {
    "event": "update",
    "kind": "liveActivity",
    "priority": 10,
    "staleAt": 1798000000,
    "state": {
      "agentCount": 1,
      "agents": [{ "doing": "Comparing three quotes", "done": 3, "isSilent": false, "provider": "claudeAgent", "title": "Bike repair", "total": 5 }],
      "agentsLead": false,
      "at": 819000012,
      "id": "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f",
      "lead": {
        "asked": { "state": { "asked": "What is on tomorrow", "phase": { "answering": { "entry": 4127 } } } }
      }
    }
  }
}
```

A computer on Life 0.17.0 or older sends `heyLife.activity` instead (`{event, kind, state, staleAt?}`, `state` being the
ask by voice alone). The relay turns it into the state above. Whichever computer sent it, an ask by voice reaches the
phone with the older app's keys beside today's, so either app draws it; when both don't fit, with the keys of the app as
old as the computer.

A caller is held by the `fly-client-ip` header Fly's proxy stamps. The relay sends to Apple's production host with its
key and topic (`APNS_TOPIC`), and answers what Apple answered. For an Android phone it answers in the same words: 200, 410
when Google calls the token gone (`UNREGISTERED`, or another app's `SENDER_ID_MISMATCH`), else Google's status and reason.

| Status                            | Body                                                 | When                                                                                                                           |
| --------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Apple's status (200, 400, 410, …) | Apple's body; its `apns-id` header, when it gave one | The push was forwarded (Google's answer as said above)                                                                                                         |
| 400                               | `{"reason":"BadRequest"}`                            | A body that is not JSON, not exactly `{token, push}`, a token or push of the wrong shape, or a request with no `fly-client-ip` |
| 413                               | `{"reason":"PayloadTooLarge"}`                       | A body over 4096 bytes                                                                                                         |
| 429                               | `{"reason":"TooManyRequests"}`                       | More than 3000 pushes an hour from one caller (checked first), or more than 300 an hour to one token                           |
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
| 3000 an hour per caller, 300 per token                                         | `push-relay-hourly-limits`              |
| Each counter holds 10,000 keys, and a flood of one never resets the other      | `push-relay-token-flood-keeps-ip-limit` |
| Every example here parses under `push.ts`                                      | `push-relay-wire-examples-parse`        |
| Every push a public version of Life still sends is taken                       | `push-relay-public-versions`            |
