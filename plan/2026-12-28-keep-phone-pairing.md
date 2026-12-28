# Keep a phone's pairing through a wrong answer [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/keep-phone-pairing-plan
PRs: none yet (#6353 stops the second Mac from answering; this is the phone's side)

## The answer

1. A phone never forgets its pairing by itself. Only the owner's **Forget**, or pairing again, replaces it.
2. A refusal becomes a state, not an erasure: content, waiting answers and recordings stay, sends stop, and the reads that already run ask again. The next good answer ends it with no tap.
3. The server does not change. A removed phone still loses access on its next call, and its kept token opens nothing.
4. The cost: whoever can open a lost, sold or given-away phone can still read what Life left on it, until someone taps Forget, deletes the app or erases the phone. Today it erases itself when it next hears a refusal. This is the one decision below.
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

**iOS:** add `MCPError.unknownPhone`, the twin of Android's. It replaces `.notPaired` for a refused refresh, a refused link and a second 401. `.notPaired` then means only "no pairing here" or "the pairing changed under this call".

- `LifeSession` drops `store.clear()` and keeps its check for tokens another process saved. `OAuth.refresh` rethrows a link refusal at once, as Android does: its bare `catch {}` asks a second time today (`K/LifeTransport/OAuth.swift:74-79`).
- `LifeStore` drops both automatic `forgetPairing()` calls. Only Forget calls it.
- `LifeConnection` counts `unknownPhone` as out of reach and keeps it as the cause. That reuses the toast, blocked sends, waiting answers and "Back online".
- **Reads count it as `.unreachable`** (`ReadState.apply`, `ReadOutcome.of`), with no new phase. Left unnamed it would become `.failed`, which first reads do not recover from (`ChatListStore.swift:36`, `ChatPageStore.swift:486`, `CardFullScreenView.swift:224`, `LinkUnfold.swift:50`), and the Connection page would tick "It knows this iPhone" above a failure (`ConnectionCheck.swift:36-73`). As `.unreachable`, those paths recover alone.
- **The words come from `LifeConnection`'s cause**, wherever a screen explains `.unreachable`: `LifeStore.outcome` returns `.notPaired` (so the second check line fails), and `OutOfReachNotice`, `PageLoadNotice`, `ReadWait`, `LinkUnfold` and Settings' Connection card say it.
- `ReminderRinger.swift:78` loses its `.notPaired` branch: it clears every alarm, even for an unreadable Keychain. Forget and pairing again both still clear them, through `startOver()` (`LifeStore.swift:978, 1033, 1072`, `LifeThread.swift:845`).
- `SyncStore` maps `unknownPhone` and a refused link to `tokenRefused`, its existing state.
- **Mac Overview answers 503, not 401.** On a 401 the page says "This Mac is no longer paired" (`overview.js:199-205`), which nobody knows. `overviewRequest` throws for a refused refresh (`MCPClient.swift:824`) and for a second 401; `OverviewSchemeHandler.swift:117-128` already answers 503, and the page keeps trying. Its own 401 for no pairing at all stays (`OverviewPane.swift:47-52`).

**Android:** a refused refresh and a second 401 become `UnknownPhone`. `swap` loses its nullable "clear" form.

- `ThreadModel.refresh` treats it as `Unreachable` (out of reach, sends off). `ComputerReach` counts it as `Unknown`, never as the computer being back.
- The connection toast (`shell/News.kt:213`) and `SettingsAlert.inOrder` (`:151`) need the cause: out of reach is checked first there and would hide the "Not connected" card.
- `VoiceHttp.kt:33-37` wraps the cause in a plain `IOException`, which `LifeError.of` reads as `Unreachable`. `LifeError.of` looks through to a `LifeError` cause, so the voice line says the right thing.

### Queued answers and asks

A refusal can land in the middle of a flush. Nothing ran: a "not paired" close comes only at admission (`mac-link.ts:474-477`), and a 401 comes before the tool. A phone removed while a call runs gets an empty close reason (`:485-497`), which already reads as a dropped connection.

- **Android loses the answer today:** `answers/ActionState.kt:206` makes `UnknownPhone` a final `Refused`, and `AnswerQueue.flush` removes the entry. It becomes `Unsent`: kept under the same key, "Not sent", Try again offered. `LifeActions` already keeps an earlier cut-off try as the result, so that one still reads "may have gone".
- **iOS loses it too:** `.notPaired` is final in `ActionFailure` (`ActionState.swift:168`), so `ThreadRequests.flush` drops it, and an earlier cut-off try is forgotten. `unknownPhone` takes the default branch, like `.unreachable`: kept, same key. It reads "May have gone", iOS's cautious wording for every connection failure.
- **Asks to Life** wait as for `Unreachable` instead of ending failed: `ThreadModel.kt:1046`, `LifeThread.swift:2441`.

### Retry

No new timer, counter or limit. The existing reads are the retry:

- **In front:** agent work every 10 to 30 s; voice 15 s after a failure; Messaging 5 s after a failure.
- **In the background:** the next push, pendant sync or background run.
- **By hand:** Try again.

The cost is one small refused request per try. A read or a refresh never repeats a refusal by itself. On Android a tapped answer is tried three times in about four seconds, as every `Unsent` one is.

### Refresh rotation

**Retrying cannot revoke a phone.** For a phone client, an unknown or spent token returns a refusal and writes nothing (`oauth.ts:735-748`); there is no "reuse kills the family" rule. A live token retried after a lost reply returns the same successor (`:581-588`), and that never extends its 90 days. The phone keeps sending the one token it holds, under the existing lock shared by app and extension.

The Mac app is not a phone client: a lost reply gives it one retry within a minute. A later refusal is final, but writes nothing either. Unchanged here.

### Words

**"Life keeps trying" appears only where something is retried:** the connection surfaces. A failed send, reaction or save shows the error's own reason, which is the bare fact.

| Where | Exact words |
| --- | --- |
| The error's own reason, both apps | Your computer doesn’t know this phone right now. |
| Toast title, both apps | Your computer doesn’t know this phone |
| Toast, opened: added above its existing lines | Life keeps trying. |
| Toast button: opens the Connection page | Open Connection |
| Connection page and Settings' Connection card, both apps | Your computer doesn’t know this phone right now. Life keeps trying. If this stays, or you removed this phone, pair again. |
| Same page, voice line | The same, plus: Recordings wait on this phone. |
| A page that could not open (iOS) | Title: Your computer doesn’t know this phone. Under it: It’ll open once your computer knows it again. |
| Before pairing again, when a Life pairing is held | Answers, drafts and files still waiting on this phone will be deleted. |
| Before Forget this computer | The existing sentence, plus the one above |
| When it ends | Back online (existing) |

- **Pairing again is not pushed.** It discards what waits (`LifeStore.swift:1063-1072`, `PairingStore.kt:141-148`), and the fault may pass. So the toast has no "Pair again" or "I see a code" button; on the Connection page "Try again" stays the main button and the existing pairing row stays below it.
- **The leftover "any more" texts go**, since the phone cannot know that: `ConnectionCheck.swift:87`; on Android `ConnectionCheck.kt:80`, `LifeOAuth.kt:264`, `MacLink.kt:34` and `pendant/Uploader.kt:137`. The Mac app says its own device word through `DestinationCopy`.
- No new screen.

### Security

- **Access ends on the server, at once.** Removal deletes the client, its refresh tokens and its link ids in one write, closes open links, and every call checks the list (`oauth-store.ts:559-642`, `S/http/auth.ts:58`). None of it relies on the phone.
- **The kept refresh token has no access cost after a real removal:** no list contains it, and pairing again makes a new one. It stays in the Keychain or sealed storage, on this device only. A copied host that still lists the phone would accept it, but it would accept it today too.
- **What does change is local, and it is a real loss for a phone that changes hands.** See the decision. Today's erasure works only if that phone reaches the computer and Life runs; airplane mode prevents it.
- **What ends it:** Forget, pairing again, deleting the app, or erasing the phone. On iOS a Keychain item can outlive the app: the token stays useless, but the saved Mac password would stay too, behind Face ID.

`SECURITY.md` lines that change in the same PR:

| Line | Promise today | Becomes |
| --- | --- | --- |
| 489 | The saved computer password is deleted "on unpairing" | On Forget on that phone, or pairing again. Removing the phone at the computer does not delete it |
| 711-713 | Android's thread copy, unsent words and asks go "as the pairing ends" | On Forget or pairing again |
| 715-718 | Android's chat list copy goes "as the pairing ends or changes" | The same |
| 724-726 | Android's widget copy goes "on unpair or pairing change" | The same |
| 773-774 | iPhone's chat list copy: "pairing changes clear it" | The same, said as Forget or pairing again |
| 796 | "Unpair the phone to delete both" widget files | Tap Forget on the phone |
| 890-891 | "End the pairing" has Google delete the push token | Tap Forget on the phone |
| 1023-1025 | The Unlock password: only Turn off is named | Adds that removing the phone leaves it there |
| 1045-1046 | "Revoke a lost one" | Adds: this ends access, not what is on the phone. Erase the phone too |
| 298, by phone removal | Says what removal blocks | Adds, once, what stays on a removed phone and how to remove it |

Lines 742, 776 and 795 (gone when the phone pairs again) stay true. The public docs follow: `siri-widgets-and-live-activities.md:47` and `troubleshooting.md:21`.

### What it does not recover

- **A restore from Life's own backup** has no sign-in file and a new link key. A phone on the Mac link dials the old key, so it says "Your computer isn’t answering", not that it is unknown. The phone must pair again.
- **A whole-disk restore** older than the phone's last refresh lists the phone but not its current token. The phone says it is unknown and must pair again, unless the newer state returns.
- **A copy that knew the phone and rotated its token** leaves the phone with a token the real host never issued. It says it is unknown and must pair again. #6353 prevents this. Keeping older tokens as a fallback is not worth it.

In all three the phone keeps its content until then.

### Not built

Host identity checks, signed refusals, a refusal counter, a grace period, a retry scheduler, new server fields. None would have told the old copy from the real Mac.

## Milestones

- [ ] Keep the pairing on both phones · K01. One PR: the rule, words, `SECURITY.md`, glossary entry and regression cases. Strict (sign-in), so independent review before landing.

Proof for K01. **Guard** rows already pass today and must keep passing; every other row fails today on at least one phone.

| Case | Expected | Today |
| --- | --- | --- |
| `invalid_grant`, then a good answer | Same pairing, call succeeds, one new token saved | Fails |
| Link closed "not paired", then a good answer, with a fresh and with an expired access token | The same | Fails on iOS; guard on Android |
| Link refused during a refresh | One request, not two | Fails on iOS; guard on Android |
| Second 401 after a good refresh | Pairing and content kept, `unknownPhone` | Fails |
| **Refusal lands during the flush**, two answers queued | Both stay, same keys, nothing counted as dropped; the next flush sends each once | Fails |
| A try cut off, then a refusal of its repeat | "May have gone", still queued, same key | Fails |
| Removed while a call runs | Reads as a dropped connection, never "Not sent" | Guard |
| An ask to Life refused | It waits, then goes once | Fails |
| **A first read refused, then answered**: chat list, open chat, card link, preview | Each fills in with no tap | Fails on iOS |
| Connection page during a refusal | First line passes, second fails, words as above | Fails |
| Failed send, reaction or save | The bare reason, no "keeps trying" | Fails |
| Android voice call with a refused refresh | The voice line says the phone is unknown, not "did not answer" | Fails |
| Reminders and alarms after a refusal, and after an unreadable Keychain | All still set | Fails on iOS |
| Forget, and pairing again | Everything of the old pairing goes, alarms included | Guard |
| App and extension refresh together, one refused | Both end on the saved newer token; if none was saved, the old one stays | First half guard, second fails |
| Tokens unreadable, then readable | Nothing deleted | Fails on iOS |
| Refusal of an old pairing while a new one is saved | The new one is untouched | Guard |
| Mac Overview: refused refresh, and second 401 | 503, then content once answered | Fails |
| Revoked Mac app relaunched | Does not pair itself again | Guard |

Server (`oauth.test.ts`, `mac-link.test.ts`): tests only, all guards.

| Case | Expected |
| --- | --- |
| Real removal | Access token, refresh token, voice and open link all refused at once, and still refused after 20 retries |
| Host with an empty list refuses, then the real list returns | The same phone token works |
| Host restored to an older sign-in file | Refused, and the file is byte-identical after 20 retries; the newer file restored, the token works |

Tests that assert the old behavior are rewritten, not kept beside the new ones:

- iOS: `lifeRefusingTheRefreshTokenEndsThePairing`, `aRefreshLifeRefusesForGoodIsNotPaired`, and the two reminder regression cases named in the decision.
- Android: `aRefusedRefreshEndsThePairing`, `aRefusedPairingThatCannotBeClearedStillReadsNotPaired`, `aSendTheMacLinkNeverLetGoIsNotSent` (its half on `UnknownPhone`), the refused half of `refusedGrantRepairAndComputerChangeKeepEveryCapture`, and the `UnknownPhone` row of `ComputerReachTest`.

Suites run on hosted CI and the build Mac, never the owner's MacBook.

## Only real devices can prove

- An iPhone and an Android phone on the real Mac link: refused by a test host holding a synthetic copy, then recovering alone when the right host returns.
- The notification extension woken by a push during the refusal, and the app after it.
- A phone restarted and not yet unlocked, with a push arriving.
- Which path the 28 December incident took. The phone's own events may say; this plan holds for either.

## Decision for the owner

**D1. May a phone you removed keep its local copies until someone taps Forget?** Default: **yes**, and K01 ships so once you agree.

**What yes means:** if a phone is lost, sold or given away and you remove it on the computer, it can no longer reach Life. But whoever can open that phone can still read the chats, drafts and answers kept on it. The widget still shows cards, and reminders still ring. The saved computer password stays too, behind Face ID or the fingerprint. This lasts until someone taps Forget, deletes the app or erases the phone.

- **Yes:** simplest. Erasing a lost phone is the job of its maker's remote erase. On Android a removed phone may also keep receiving pushes that carry no words, as iPhones do today.
- **No:** a second PR. The computer records each removal and says "removed" on the link and at sign-in, naming that pairing, and only that answer erases the phone. It still does nothing on a phone kept offline.

**Yes also reverses two recorded regression cases**, which say a removed phone stops ringing: `reminder-revoked-phone-kept-ringing` and `reminder-alarm-outlived-the-pairing` (`ReminderRingTests.swift:531, 754`). They would then prove that Forget stops the ringing and a refusal does not. Changing them needs the same yes.
