# The push relay's wire

What `relay.ts` answers on `life-push.fly.dev`. It holds the app's APNs key, so no install's own server does; it only
forwards a push that is ids only. Nothing is kept: the hourly counters are in memory, and a log line holds the push
kind and the token's first 8 characters, never the token whole and never an id.

## `POST /push`

The body is JSON, at most 4096 bytes, with exactly two keys:

```json
{ "token": "<the phone's push token, hex, 16 to 512 characters>", "push": { "kind": "decision.new", "pushId": "<16 hex>" } }
```

`push` is the `Push` schema in `push.ts`: a `kind` from its fixed list, a `level` where the kind has one, and push ids of
16 hex characters; never a word, a ref, a name or a count. `apns-request.ts` writes each kind's alert; the phone reads
the card itself from its connector.

A caller is held by the `fly-client-ip` header Fly's proxy stamps. The relay sends to Apple's production host with its
key and topic (`APNS_TOPIC`), and answers what Apple answered.

| Status | Body | When |
| --- | --- | --- |
| Apple's status (200, 400, 410, …) | Apple's body; its `apns-id` header, when it gave one | The push was forwarded |
| 400 | `{"reason":"BadRequest"}` | A body that is not JSON, not exactly `{token, push}`, a token or push of the wrong shape, or a request with no `fly-client-ip` |
| 413 | `{"reason":"PayloadTooLarge"}` | A body over 4096 bytes |
| 429 | `{"reason":"TooManyRequests"}` | More than 3000 pushes an hour from one caller (checked first), or more than 300 an hour to one token |
| 502 | `{"reason":"APNsUnreachable"}` | Apple could not be reached |
| 404 | `not found` | Any other path, or a method other than `POST` on `/push` |

## `GET /health`

`200 ok`, for Fly's check.

## Start

The process refuses to start unless `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APNS_TEAM_ID` and `APNS_TOPIC` are set. The
topic is the app's bundle id (`fly.toml`); `topic.test.ts` keeps it equal to `PHONE_BUNDLE_ID` in the app's project.yml.
It listens on `PORT` (8080).
