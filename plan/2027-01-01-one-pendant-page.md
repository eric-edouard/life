# One Pendant page, and moving it to a new phone [BLOCKED]

Created: 2027-01-01
Updated: 2027-01-02
Waits for: a Limitless Pendant to try the release on (2c). All the rest is on main.
Branch: t3/unify-pendant-phone-change
Design: docs/design/2027-01-01-pendant-and-new-phone/visual.html ("One page" approved by the owner, 1 Jan 2027: "1st option of one screen is good [...] let's just make it look good")

## Goal

Every door to the pendant opens the same page: its state, the one thing to do, its settings. Changing phones is a
guided flow inside Life. It must look good: that was the owner's one reservation.

Approved by the owner's tap on the card (1 Jan 2027, "Build all of it"), each within its limits:
1. Life may tell a Limitless to let go of a phone: only on his tap, only once all its audio is on the computer, and
   tested on a real pendant before it ships.
2. The old phone may show a new phone's pairing code: after Face ID, one use, 5 minutes.

Part 1 passed independent review once its six blockers were folded in below. Part 2, third strict review (1 Jan 2027):
2a and 2b may be built with the fixes now below; 2c waits for the test on a real pendant.

## Today

- iPhone: `PendantView` (status), `.area(.pendant)` `PendantPage` (light, Hey Life, privacy, or pairing),
  `.more(.pendant)` `PendantMorePage` (voice, names, words, light guide, alerts, Replace).
- Mac: status only; `.area(.pendant)` is a dead end, "Open Life on your phone".
- Android: `PendantPage` (status, Replace, Forget, light guide), `PendantRows` and `PendantMoreRows` in Settings.

## Part 1: one page (iPhone, Mac, Android)

Order on the page, the same everywhere:
1. The pendant drawn on its cord (`PendantPicture`), its light in the state's true colour; the state as the headline;
   one muted line (since when, battery).
2. One action slot of constant height: the Recording switch, the fix for a problem, Pair here, or Pair a pendant.
3. Problems and incidents, then sound's journey, as today.
4. Settings rows: Hey Life; Voices and words; Recording privacy (New voices when it applies); Live voice; Light;
   Alerts; What a press does; What its light means; Change phone or pendant.
5. Just heard, last, because it grows while he looks: nothing above it moves.

iPhone and Mac
- `.area(.pendant)` and the `.pendant` route both draw `PendantView`. `PendantPage` is deleted.
- `.more(.pendant)` stays as the child page "Voices and words": voice recognition, speaker names, custom words, speech
  to text, then `NamedPlaceFoot`, so a setting this app doesn't know is still reachable. Light guide, alerts and
  Replace leave it.
- Light gets its own page (`SettingsPath.pendantLight`), today's `AreaChoice` and picture unchanged.
- The "Pendant settings" chip and the gear that opened all Settings leave the page.
- `SettingsMap` homes, `SettingsLinks` and search keep every key and link reachable (`SettingsMapTests`).
- Held by another phone: same rows, minus what only the holding phone can change (`isVisibleSetting`).
- Mac: `.area(.pendant)` shows the same page. Its phone-only settings are one line, "Change these on your phone".

Android
- `PendantPage` draws the state, the slot and the same rows. Settings' Pendant row, search and links open it.
  `PendantRows` and the pendant branch of More go; Forget moves under Change phone or pendant.

Must survive the merge (plan review, 1 Jan 2027)
- Mac: `SettingsColumnRow.macSections`, `MacSettingsAvailability.phoneOnlyPaths`, `PhoneOnlyPage` and their tests all
  keep `.area(.pendant)` out today. All change together.
- Android: `pendantSettingsRowAction` (`SettingsRoute.kt`), `SettingsPages.kt` (both callers) and
  `SettingsPath.Area(Pendant)` open `PendantPage`. "Sync with this phone" and the developer "Off" light keep a row.
- iPhone: "I don't use one" (undecided, or held elsewhere), the full alert and its `RemindAgain` move to the page.
- `phone.pendantLight` and `phone.pendantLightOff` link to the Light page, not its parent.
- The title "Voice and alerts" becomes "Voices and words" on both (`NamedPlace.swift`, `SettingsRoutes.kt`, search).
- `Flows.swift` and `OmiSetupTests.swift` reach Replace through "Change phone or pendant". PH1 keeps a gear to test.

Names: "Pair a pendant" everywhere (not Add, Connect or Look for it); "What its light means" everywhere.

## Part 2: change phone or pendant (Strict)

#6927 landed and handed over its files. Two strict reviews reshaped this part: the phone that holds the pendant starts
the move. No relay, no state on the voice server, no push.

### 2a. The button guide and true advice (ships first)
- New phone, pendant held elsewhere: "Move it here" says: open Life’s Pendant page on the old phone and wait until nothing
  is waiting ("Move to a new phone" there comes with 2c). Under it, "I no longer have that phone" leads to the button guide.
- The guide asks first whether the phone is lost or only off: waking it saves what the reset erases.
- Limitless: press once, at once press and hold through red, let go at purple, blue is free. Stays red: hold 10 s until
  the red clears, try again. Before it: "This erases what it hasn't sent, and Life can't tell how much that is". No time is
  given, unlike the approved picture: no read says what one pendant still holds. Never "nothing is lost".
- Omi: no bond, so no reset. Forget it on the old phone, or keep that phone away, then pair.
- `didNotPair` and Android's `NEVER_RESET` lead here. Replace itself is unchanged: it erases nothing.

### 2b. The old phone's code
- "Move to a new phone" (Settings, Phone, and search). Face ID first, as for Unlock.
- New host route `POST /phone/new-phone-code`, listed in `PUBLIC_PORT_ROUTES["his-app"]` (the port refuses to start with
  an unlisted route) and guarded by `requireOwnerRoute("phone", { macLink: true })`, as `/unlock/start`: Mac link only, so
  the public connector, an agent, the Mac app or another paired app is refused. Windows without a Mac link, or no
  `clientId`: refused, with "Show the code on your computer".
- The answer is `pairPhone()`'s link, the one the computer's own screen shows: one use, 5 minutes, replaces a live code.
  Drawn on screen, never stored, logged or copied. `mint_pairing_code` is untouched: ordinary codes only.
- The full `life://pair` link (`pairLinkOf` with the phone proof): a bare code never makes a phone.
- One `owner-changes.jsonl` line. No "A new phone was paired" notification: the owner's card never mentioned it, and a new
  push kind needs his ruling. The page that shows the code says when it was used instead (`usedPairingExpiresAt`).

### 2c. The release, on the holding phone alone (not built into a release until proven on a pendant)
One screen on the old phone, started by his tap, in this order:
1. Save: drain and upload while it still records.
2. Prove, on one unbroken connection: two status reads, both after the last page was acknowledged by the computer
   (a real server acknowledgement of each page id). Refuse on: a page the `Uploader` skipped after 3 refused tries
   (`attemptsBeforeSkip`), any upload error, an open held-page or replay incident, a reading from another connection.
   Skipped pages and the last acknowledgement must first be recorded: `UploadStatus` holds neither today.
3. The page being written (`newest_flash_page`) is never counted as drained, and `NOT_RECORDING` also means silence, so
   it proves no stop. The owner approved a release only with ALL audio on the computer: no "the last minute may be lost".
   If the test can't show that StopRecording flushes that page and it is then acknowledged, 2c is not built.
4. Get the new phone's code (2b) and hold it. No code, no release: the pendant must never be bound to no phone.
5. Send `UnpairBluetooth(do_not_reset_device: true)` once. The command takes a `ReleaseProof`, which only step 2 makes.
   Factory reset, clear storage and the encryption key stay unrepresentable.
6. Stop reconnecting at once, show the code, then forget the pendant here.
- Skipped pages and the last acknowledgement live in `upload.sqlite`: an app restart must not turn a missing page into
  "nothing waiting". Any open `IncidentKind` refuses the release.
- Any failure before 5 leaves it paired and recording, and says why. No answer after 5: unknown, never sent again by
  itself; the new phone tries to pair, then offers the button guide.
- Android has no held-page incident store and a weaker acknowledgement: its release waits until both exist.
- An Omi has no bond: steps 1, 2, 4 and 6.

### After
- "It's on this iPhone": Disconnect the old one (`revoke_paired_app`, its own confirmation), or Keep both. It says what
  stays on the old phone: saved logins, cards, the computer's password.

### Rules that change with it, in the same PR
`.claude/rules/acts-and-sends.md`, `docs/SECURITY.md`, `docs/voice/SECURITY.md`, `docs/voice/pendant.md`,
`apps/voice-server/AGENTS.md` ("never wipe its pairing"), `Command.swift`, `Limitless.kt`, `docs/glossary.md`.

### Proof on a real pendant, before 2c ships
On an official or spare Limitless with its audio already on the computer: does audio survive the command, does the light
turn blue, does a second phone pair without the iOS "Forget This Device" step, can the first phone take it back, does
StopRecording flush the page being written. Until each is answered the release exists only behind `#if DEBUG`, out of
every shipped build. Any "no" goes back to the owner.

## Checks that would expose a wrong result

- A table on both platforms of every `.page(.pendant)` key and the row that draws it: a key with no row fails.
- Links: `phone.pendantLight` opens Light; the Mac opens the page, not `PhoneOnlyPage`.
- `ReleaseProof`: refused for a skipped page, an unacknowledged page, an upload error, an open incident, one read only,
  a read before the last acknowledgement, a read from an earlier connection, a page skipped before an app restart.
- The port starts with the new route, and a token refresh never says "A new phone was paired".
- Simulated pendant: release, then the old phone never reconnects; failure at each step leaves it recording.
- Code: refused without the phone claim, off the Mac link, for an agent, the Mac app and a second use.
- Android unit tests for the same. Screens in light, dark and largest text.
- Independent visual review on captures (`.claude/rules/surfaces.md`): the look was the owner's one reservation.

## Milestones

- [x] One page on iPhone and Mac · P01 (#6936)
- [x] One page on Android · P02 (#6936)
- [x] Button guide and the corrected pairing advice, both phones · P03 (#6942)
- [x] Old phone shows the new phone's code · P05 (#6944)
- [ ] The release, proven on a real pendant · P06
- [x] Docs, glossary, names · P04 (with each part; the release brings its own)
