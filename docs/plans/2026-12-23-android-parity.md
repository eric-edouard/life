# Android: every feature of the iPhone app [BUILDING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/android-parity

## Goal

The Android app does everything the iPhone app does. The owner's words, 23 Dec 2026: "migrate the ios app to android
with full 1-1 parity fully autonomous, with intent verifier loop at the end only allowed features that are ios only".
"Parity of FEATURES so Don't just blindingly copy exact iOS layout, reuse standard android patterns".

Success: every row of the inventory is on main and shown working, or is iOS-only with the reason Android cannot do it.
An independent check against main agrees.

## What is left, and how to do it

Since 24 December the work goes by these three pages, not by the milestones below, which stay as the record of the first cut:

- [The work orders](2026-12-23-android-parity/work-orders.md): what is left, in order, and its state
- [How to work](2026-12-23-android-parity/finish.md): for whoever builds one
- [Coordinating and reviewing](2026-12-23-android-parity/coordinate.md): for whoever hands them out, reviews and lands

## Inventory

One file per area, one row per behaviour, each with its state on Android:

- A, conversation, Inbox, matters, Messaging: `2026-12-23-android-parity/inventory-a.md`
- B, onboarding, pairing, Settings, the computer: `2026-12-23-android-parity/inventory-b.md`
- C, pendants, Hey Life, everything outside the app, the watch: `2026-12-23-android-parity/inventory-c.md`

## Found so far

- Main builds and its 55 tests pass on this machine. No gate or hosted run builds Android, so it drifts unseen (#4871
  fixed two tests that had). A hosted Linux build comes first.
- The Mac link needs no Rust build: `computer.iroh:iroh-android:1.2.0` is on Maven Central, the version Life's server
  and iPhone use, for arm64, arm, x86 and x86_64, from API 24.
- An Android phone got no push: `apps/push-relay` and the voice server's token registration spoke Apple only (#4637). Built since: `apps/android` `push/`.
  The sync service's local notifications (#4652) were the only path, one drain cycle late at best; they stay for a phone without Google Play services.
- The Limitless Pendant is not ported. The Omi drain has an open field report (#4635).

- The server already gives a paired Android phone the owner's phone powers: they follow the QR's secret, not the platform.
  Only the computer's screen also needs the Mac link.
- Every card answer but Later is refused today: Android never names the `cardVersion` Life asks for, and reads an unsure
  send as done. Read in the code, not yet seen on a phone. Fixed first, alone (P00).
- 629 behaviours inventoried: 15 present, 66 partial, 546 missing, 2 not needed. None is impossible on Android so far.
- Pairing by a typed code gives no phone powers, on either phone: Android must steer to the QR code and say why.
- Raw Limitless pages from a thin phone are stored, then wait with no words and no error: the server has no decoder.

## Decisions

- Parity is judged per feature, never per screen. Compose, system back, notification channels and Android's own pickers.
- The Windows pilot's open PRs land first and are built on: #4652 (notifications, sync after an update), #2926 (Windows build).
- Shared fixtures (`fixtures/wire/`) stay the contract: each Kotlin port reads the ones its Swift twin reads.
- The Mac link: one `OkHttpClient` per pairing, holding that pairing's address, given to sign-in, the connector and the
  uploads. Its interceptor carries each request over an iroh stream. The wire is the iPhone's: HTTP/1.0,
  `Connection: close`, read to the end. Pairing itself speaks `life/pair/1`, outside HTTP.
- "Not paired" on the link is its own error, never a 401: a 401 refreshes the token, and a refused refresh wipes the
  pairing. Tested too: cancel, the silence limits, streamed bodies, a dropped stream, and no replay once bytes went out.
- P02b also closes what P00's review left: a test for a sign-in refresh that fails with a 502 (reads as unreachable, keeps
  the pairing, sends nothing), its wording, and a retry that must not hide an earlier "May have gone".
- iroh is proved first, on a real phone: pair, stream, upload, cancel, Wi-Fi to mobile, Doze. Nothing is built on it before.
  `IrohAndroid.installAndroidContext` runs before any endpoint, and the version stays the server's, 1.2.0.
- One endpoint key for the whole Android app: it is one process, so the proof names one id. The iPhone needs two only
  because its notification extension is its own process. The secret is wrapped by a Keystore key.
- One foreground service of type `connectedDevice`. `location` joins once background location is granted. Never
  `microphone`: Hey Life hears the pendant, and dictation runs on screen.
- The unlock signs with a hardware Keystore key, strong biometrics each time. A software-only key is refused.
- The thin phone stays: the phone sends raw pages and the server finds the speech. No second copy of the iPhone's audio
  pipeline, but for what Hey Life must hear on the phone.
- An error that could free unsaved audio, or send words that are not his, is resolved by doing neither.
- Shared code stays in `:app` until the watch needs it, then moves to one library module.
- The answer and chat-send machines come over whole, with every Swift case, before any new way to send exists.
- Words that say "iPhone" on the server become "your phone", or the phone that paired.
- Each feature gets its own route file and its own part of `Store` and `LifeAPI`, split before builders work side by side.
- Two phones on one computer share `phone.*` and the text catalog, as two iPhones would. Not changed here.

## The owner's to decide

- **Push through Google** (Firebase Cloud Messaging), Android's standard way and the only one that wakes a sleeping phone
  reliably. A new third party, so it needs his yes and a line in `SECURITY.md`. Recommended: yes, ids only, as Apple gets
  today. Needs a free Firebase project under his Google account.
- **The live notification's words through Google.** Its iPhone twin is the one push that carries words, by his ruling
  about Apple and the relay. Recommended: send ids only and let the phone read the words over the Mac link, so nothing
  new is asked of him.

- **Translation on the phone** would download Google's ML Kit models: another third party, so another yes. Recommended:
  use the translation the computer already makes, and add ML Kit only if that proves too slow.

- **Stored settings that name Apple**: `phone.dictation` = `apple`, and Health's source. Android needs a neutral name,
  so a small migration. Recommended: yes, one deterministic step with its backup.
- **How the app reaches people**: Google Play or a signed APK, who holds the signing key, and Play's fee. Recommended: a
  signed APK on Life's own releases now, Play later.
- **Gemini** reading what Life offers it. Google's side is a private preview as of May 2026, so shortcuts ship first, and
  the rest is recorded as closed by Google, with proof, never as done.
- **Unlock from Android**: his ruling names the iPhone's Secure Enclave. Recommended: allow the same with a hardware
  Android key, the rule updated in the same PR.

Avoided instead of asked: Play Integrity (Android's own key attestation, if it proves enough) and Google's place names
(left blank).

What waits on him: P07c's translation, P08a, P10b's stored setting, P11b, P12b's Gemini, P12d's stored setting, P16.

## Milestones

Every inventory row has exactly one home. One PR each, or several where an area is large.

- [x] A card's answer works and an unsure send says so · P00 · A126
- [ ] Android builds and tests on hosted Linux, its "parked" marks leave the gates, the pilot's PRs are in · P01
- [ ] iroh proved on a real phone · P02a
- [ ] The Mac link and pairing · P02b · B01-B20 B41-B44 B49 B54 C51 C56 C57
- [ ] Connection states, offline reads and queued edits · P02c · B45-B48 B50-B53 B55 B56 C52-C55
- [ ] Shell: tabs, routes, links, toasts, theme, accessibility · P03a · A001-A020 B211-B217 C157 (built; left: A016 with the first faces, A019 with P04e; partial: A007 until a matter, a person and a loading page have the field, A008 until each kind has its page, A012 until P02c, A013 until each new read keeps its last answer)
- [ ] Onboarding's frame, each later feature adding its own step · P03b · B21-B40 (built; left: B27 with P12c, B28 with P10b, B29 with P12d, B33 with P13, B40 once a report can name an Android phone; partial: B26's focus choice with P12d, B30 and B31 for the Limitless with P09, B35's voice lesson with P10a)
- [ ] The answer machine, with biometric confirmation · P04a · A109-A125 A127-A146
- [ ] The thread and asking · P04b · A021-A056 A066
- [ ] Inbox and voices to name · P04c · A101-A108 A147-A153
- [ ] Drafts · P04d · A154-A172
- [ ] Answer blocks and sealed web pages · P04e · A076-A100
- [ ] Matters, people and agent work · P04f · A173-A190
- [ ] Attachments and files · P04g · A057-A064 A253-A255
- [ ] One lasting pendant service, Omi first: pairing, drain, status, local alerts · P05 · C01 C03-C14 C17-C23 C28-C31 C33-C36 C39-C43 C50 C58 C59 C89-C99 C155
- [ ] Settings' engine · P06a · B58-B84
- [ ] Settings: phone, computer, pendant and voice · P06b · B85-B105 B197-B207
- [ ] Settings: privacy, backup, diagnostics, crash reports · P06c · B141-B159 B208-B210 C156
- [ ] Settings: interruptions, AI accounts, networks · P06d · B169-B196
- [ ] Messaging: the list · P07a · A191-A207 (built: reading it and the archived one; left: A193-A195, A197-A204, A205's Reconnect)
- [ ] Messaging: reading a chat, media included · P07b · A208-A237
- [ ] Messaging: writing, sending, message acts · P07c · A238-A252
- [ ] Push from the server, with his yes, and its receipt on the phone · P08a · B57 C100-C103 C110 C117-C123
- [ ] Acting from a notification · P08b · C104-C109 C111-C116
- [ ] The live notification · P08c · C124-C131
- [ ] Limitless: the server's decoder first, then capture on the phone · P09 · C02 C15 C16 C32 C38
- [ ] The owner's voice · P10a · C61-C70
- [ ] Dictation in every field, right after P04 · P10b · A067-A075 C60
- [ ] Presses, then live audio from the pendant · P10c · C24-C27
- [ ] Hey Life: hearing it, live words, automatic send last · P10d · C71-C88
- [ ] Computer: updates and sleep · P11a · B129-B139
- [ ] Computer: unlock · P11b · B106-B112
- [ ] Computer: its screen · P11c · B113-B128
- [ ] Site sign-in and saved logins · P11d · B160-B168
- [ ] Share into Life · P12a · A065 C142 C143
- [ ] Widget, tile, shortcuts, assistant · P12b · C132-C141
- [ ] Location · P12c · C150-C152
- [ ] Health, Focus, calls · P12d · C149 C153 C154
- [ ] Omi firmware update and light guide · P13 · C37 C44-C49
- [ ] Wear OS · P14 · C144-C148
- [ ] How the app reaches people, and a new build is offered · P16 · B140
- [ ] Independent check of every row against main · P15

Order: P00 and P01, then P02 and P03a. After those, up to four builders side by side, each in its own worktree: thread and
cards (P04), the pendant (P05), Settings (P06), and the server (P09's decoder, then push once he agrees). Messaging starts once
the answer machine is in, presses and live audio come before Hey Life, and P16 can land any time after his answer.

Small behaviours the inventories left out: the one-time "marks stay in Life" tip (P07a), the earlier draft kept above its
replacement (P04d), the screen staying lit during uploads (P05), and the assistant checking that the pendant would hear its
spoken answer (P12b).

## Proof

- Logic: each port runs its Swift twin's cases, on the same fixtures.
- Screens: driven on an emulator against a made-up Life, light and dark, with an independent visual review.
- An emulator proves none of these, so each stays open until shown on a device: Bluetooth capture overnight, Hey Life
  with the phone locked, an Omi firmware update, push in deep sleep, the watch.
