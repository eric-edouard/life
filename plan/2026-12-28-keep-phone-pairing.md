# Keep a phone's pairing through a wrong answer [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/keep-phone-pairing-plan
PRs: none yet (#6353 stops the second Mac from answering; this is the phone's side)

## The answer

1. A phone never forgets its pairing by itself. Only the owner's **Forget**, or pairing again, replaces it.
2. A refusal becomes a state, not an erasure: content, waiting answers and recordings stay, sends stop, and the reads that already run ask again. The next good answer ends it with no tap.
3. The server does not change. A removed phone still loses access on its next call, and its kept token opens nothing.
4. The cost: a removed phone keeps its local copies until someone taps Forget. Today it erases them when it next hears a refusal. This is the one decision below.
5. One PR, iOS (app, extension, Mac app) and Android together. Android already has this state (`UnknownPhone`); iOS gains it.

## Findings

Read from code at dad5b3cf45. Nothing was reproduced. `K/` = `apps/ios/Kit/Sources/`, `L/` = `apps/ios/Life/`, `S/` = `apps/server/src/host/`, `A/` = `apps/android/app/src/main/kotlin/com/ericedouard/life/`.

### The incident may have taken another path

There are **two** ways one answer erases an iPhone's pairing, and the second is the likelier one for a phone on the Mac link:

- **`invalid_grant`:** `K/LifeTransport/LifeSession.swift:93-98` clears the store.
- **Mac link refusal:** a host whose list lacks the phone's endpoint id closes the link with `401 "not paired"` before any request reaches sign-in (`S/connector/mac-link.ts:467-477`). iOS turns that into `.notPaired` (`K/MacLink/MacLinkURLProtocol.swift:415-418`, `apps/ios/LifeWire/Sources/LifeWire/MCPError.swift:90`). Any main read ending so calls `forgetPairing()` (`L/Connector/LifeStore.swift:835, 868`), **even with a good access token and no refresh**.

Fixing only `LifeSession` would leave the second path open. Android already keeps its pairing on a link refusal (`A/connector/LifeOAuth.kt:262-264`).

A third trigger is possible: tokens that cannot be read (before the first unlock after a restart) also throw `.notPaired` (`LifeSession.swift:53-55`), and `forgetPairing()` clears the store before it checks anything (`LifeStore.swift:972-975`). Not observed.

### 1. What clears or replaces a pairing

| Where | Trigger | Lost |
| --- | --- | --- |
| iOS `LifeSession.swift:97` (app and notification extension) | refused refresh, or refused link during one | Endpoint and tokens. The Mac app also loses its link identity and marks itself revoked (`K/LifeTransport/LifeToken.swift:119-127`) |
| iOS `LifeStore.swift:835, 868` | `.notPaired` from any main read, including a second 401 after a good refresh (`K/LifeTransport/MCPClient.swift:233, 559`) | All of the above, the saved Mac password, and `startOver()` (`LifeStore.swift:1019-1059`): cached chats and thread, **queued answers and draft edits, files still uploading**, widget, watch, reminder alarms, "remind me later" choices |
| iOS Forget (`L/Settings/ConnectionPage.swift:152-156`) and pairing again (`LifeStore.swift:1063-1072`) | the owner | The same, on purpose |
| Android `A/connector/MCPClient.kt:414-416` | `invalid_grant` only | Everything in `OF_PAIRING` (`A/pairing/PairingStore.kt:141-148, 175-180`): answer taps, reply drafts, reminders, health cursor, unlock. Then caches and widget (`A/App.kt:657, 836-862`). The Google push token is due for deletion (`A/push/PushToken.kt:67, 74-79`) |
| Android Forget (`PairingStore.kt:139`) and pairing again (`:106`) | the owner | The same, on purpose |

**Not lost:** pendant recordings, upload cursors, the pendant's Bluetooth link, and host settings. iOS keeps the voice address separately (`K/ServerAPI/DeviceToken.swift`); Android tests that captures survive (`PairingStoreTest.kt:105`).

### 2. What the server says

| Case | Answer (`S/connector/oauth.ts`) |
| --- | --- |
| Client unknown, removed by the owner, or no sign-in file (it reads as an empty list, `oauth-store.ts:133-136`) | `400 invalid_grant`, `client_revoked` (`:744-745, 788-792`) |
| Client known, token unknown, spent or expired | `400 invalid_grant`, no description (`:747-758, 795`) |
| Client removed while a token is being signed | `400 invalid_grant`, `client_revoked` (`:602`) |
| Endpoint id unknown, removed, or no sign-in file | link closed `401 "not paired"` (`mac-link.ts:474-477`) |
| Unreadable sign-in file | link closed with code 0; an HTTP call fails. The pairing is kept today |

- **The phone cannot tell "removed" from "unknown".** `client_revoked` is sent for both, and phones ignore the description.
- **Checking the host's identity would not help.** Over the link, the phone already dials the Mac's own key; on the web address, TLS proves the name. An old copy of Life can carry the same link key and signing key, so it passes both checks.

### 3. What the person sees

- **Refresh fails for another reason** (5xx, no answer): the pairing stays. iOS shows "Your computer isn’t answering" or the read's error.
- **Cleared, iOS:** the whole app returns to pairing (`L/Root/RootView.swift:102-105`). **Cleared, Android:** "Pair this phone with Life to see your thread." (`A/thread/ThreadRoute.kt:63-71`).
- **Way back:** open Life on the computer, Pair an app, scan. Queued answers and drafts are gone.

### 4. Voice and push

- **Voice** has no sign-in of its own. Every `/voice` call takes the Life bearer and refreshes the same way (`K/ServerAPI/ServerClient.swift:149-169`, `A/VoiceHttp.kt:22-47`). A cleared pairing stops uploads; audio waits on the phone.
- **Push registration** goes through `/voice` (`K/ServerAPI/PushToken.swift:41-63`). The computer keeps the token after a clear, so an iPhone still receives pushes, but only the generic wording: the extension has no pairing to read with (`apps/ios/NotificationService/NotificationService.swift:49-53`).
- **Existing gap:** removing a phone deletes its Live Activity tokens but not its alert push token, which has no client attached (`apps/voice-server/src/store/push-tokens.ts`). Those pushes carry an id and never a word (`S/owner-requests/owner-request-push.ts:58`). Android's self-clear hid this gap; see Decision.

## Proposal

### Rule

> A refusal changes what the phone shows and sends. It never changes what the phone keeps.

- **iOS:** add `MCPError.unknownPhone`, the twin of Android's. It replaces `.notPaired` for a refused refresh, a refused link and a second 401. `.notPaired` then means only "no pairing here" or "the pairing changed under this call".
  - `LifeSession` drops `store.clear()` and keeps its check for tokens another process saved.
  - `LifeStore` drops both automatic `forgetPairing()` calls. Only Forget calls it.
  - `LifeConnection` counts `unknownPhone` as out of reach. That alone reuses the existing toast, blocked sends, waiting answers and "Back online".
  - `ReadState` needs nothing: an error it does not name keeps the content and marks it stale. `ReminderRinger` likewise keeps its plan.
  - Voice: `SyncStore` maps `unknownPhone` and a refused link to `tokenRefused`, its existing state.
- **Android:** a refused refresh and a second 401 become `UnknownPhone`. `swap` loses its nullable "clear" form. `ThreadModel` and `ComputerReach` stop counting `UnknownPhone` as the computer being back; sends stop as when it is out of reach.

### Retry

No new timer, counter or limit. The existing reads are the retry:

- **In front:** agent work every 10 to 30 s; voice 15 s after a failure; Messaging 5 s after a failure.
- **In the background:** the next push, pendant sync or background run.
- **By hand:** Try again.

The cost is one small refused request per try, as when the computer is out of reach. An explicit refusal is never repeated inside one try; only a lost reply is, as today.

### Refresh rotation

**Retrying cannot revoke a phone.** For a phone client, an unknown or spent token returns a refusal and writes nothing (`oauth.ts:735-748`); there is no "reuse kills the family" rule. A live token retried after a lost reply returns the same successor (`:581-588`), and that never extends its 90 days. The phone keeps sending the one token it holds, under the existing lock shared by app and extension.

The Mac app is not a phone client: a lost reply gives it one retry within a minute. A later refusal is final, but writes nothing either. Unchanged here.

### Words

| Where | Exact words |
| --- | --- |
| Toast title (iOS) | Your computer doesn’t know this phone |
| Toast, opened | Life keeps trying. If this stays, or you removed this phone, pair again. |
| Toast button, opens the existing pairing page | Pair again |
| Connection page, both apps, and Android's thread line | Your computer doesn’t know this phone right now. Life keeps trying. If this stays, or you removed this phone, pair again. |
| Same page, voice line | The same sentence, plus: Recordings wait on this phone. |
| When it ends | Back online (existing) |

The Mac app says its own device word through `DestinationCopy`. The page keeps its existing "Not paired" mark and "Try again" button. No new screen. "Any more" goes: the phone cannot know that.

### Security

- **Access ends on the server, at once.** Removal deletes the client, its refresh tokens and its link ids in one write, closes open links, and every call checks the list (`oauth-store.ts:559-642`, `S/http/auth.ts:58`). None of it relies on the phone.
- **The kept refresh token has no access cost after a real removal:** no list contains it, and pairing again makes a new one. It stays in the Keychain or sealed storage, on this device only. A copied host that still lists the phone would accept it, but it would accept it today too.
- **What does change is local.** Cached chats, the widget's copy, reminder alarms and the saved Mac password (still behind Face ID) stay on a removed phone. Today's erasure is no real protection for a lost phone: airplane mode prevents it. Passcode and the phone maker's remote erase are the protection.
- **What ends it:** Forget, pairing again, or deleting the app (its Keychain item may outlive it on iOS, still useless).
- `SECURITY.md` changes in the same PR: what removal ends, and what stays on the phone. Its lines on the Mac password, the widget and Android's copies say "on unpairing"; they become "on Forget or pairing again".

### What it does not recover

- **A restore from Life's own backup** has no sign-in file and no link key (secrets are excluded). The phone must pair again.
- **A whole-disk restore** older than the phone's last refresh lists the phone but not its current token. The phone must pair again, unless the newer state returns.
- **A copy that knew the phone and rotated its token** leaves the phone with a token the real host never issued. #6353 prevents this. Keeping older tokens as a fallback is not worth it.

In all three the phone keeps its content and says so, instead of emptying itself.

### Not built

Host identity checks, signed refusals, a refusal counter, a grace period, a retry scheduler, new server fields. None would have told the old copy from the real Mac.

## Milestones

- [ ] Keep the pairing on both phones · K01. One PR: the rule, words, `SECURITY.md`, glossary entry and regression cases. Strict (sign-in), so independent review before landing.

Proof for K01, in `LifeConnectorTests` and Android's `ConnectorTest`, `PairingStoreTest` and `ComputerReachTest`:

| Case | Expected |
| --- | --- |
| `invalid_grant`, then a good answer | Same pairing, call succeeds, one new token saved |
| Link closed "not paired", then a good answer | The same, with a fresh and with an expired access token |
| Second 401 after a good refresh | Pairing and content kept, `unknownPhone` |
| Any refusal | Queued answers, draft edits, reminders and waiting captures still there; sends blocked |
| App and extension refresh together, one refused | Both end on the saved newer token; if none was saved, the old one stays |
| Tokens unreadable, then readable | Nothing deleted |
| Refusal of an old pairing while a new one is saved | The new one is untouched (existing test kept) |
| Forget, and pairing again | Everything of the old pairing goes, as today |
| Revoked Mac app relaunched | Does not pair itself again |

Server (`oauth.test.ts`, `mac-link.test.ts`; tests only):

| Case | Expected |
| --- | --- |
| Real removal | Access token, refresh token, voice and open link all refused at once, and still refused after 20 retries |
| Host with an empty list refuses, then the real list returns | The same phone token works |
| Host restored to an older sign-in file | Refused, and the file is byte-identical after 20 retries; the newer file restored, the token works |

Tests that assert the old erasure are rewritten, not kept beside the new ones: `lifeRefusingTheRefreshTokenEndsThePairing`, `aRefusedRefreshEndsThePairing`, `aRefusedPairingThatCannotBeClearedStillReadsNotPaired`, and the refused half of `refusedGrantRepairAndComputerChangeKeepEveryCapture`.

Suites run on hosted CI and the build Mac, never the owner's MacBook.

## Only real devices can prove

- An iPhone and an Android phone on the real Mac link: refused by a test host holding a synthetic copy, then recovering alone when the right host returns.
- The notification extension woken by a push during the refusal, and the app after it.
- A phone restarted and not yet unlocked, with a push arriving.
- Which path the 28 December incident took. The phone's own events may say; this plan holds for either.

## Decision for the owner

**D1. May a phone you removed keep its local copies until someone taps Forget?** Default: **yes**, and K01 ships so.

- **Yes:** simplest. Removal ends all access at once; erasing a lost phone stays the job of its maker's remote erase. On Android a removed phone may also keep receiving pushes that carry no words, as iPhones do today.
- **No:** a second PR. The computer records each removal and says "removed" on the link and at sign-in, naming that pairing, and only that answer erases the phone. It adds a stored record and still does nothing on a phone kept offline.
