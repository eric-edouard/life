# One Pendant page, and moving it to a new phone [IMPLEMENTING]

Created: 2027-01-01
Updated: 2027-01-01
Branch: t3/unify-pendant-phone-change
Design: docs/design/2027-01-01-pendant-and-new-phone/visual.html ("One page" approved by the owner, 1 Jan 2027: "1st option of one screen is good [...] let's just make it look good")

## Goal

Every door to the pendant opens the same page: its state, the one thing to do, its settings. Changing phones is a
guided flow inside Life. It must look good: that was the owner's one reservation.

Approved by the owner's tap on the card (1 Jan 2027, "Build all of it"), each within its limits:
1. Life may tell a Limitless to let go of a phone: only on his tap, only once all its audio is on the computer, and
   tested on a real pendant before it ships.
2. The old phone may show a new phone's pairing code: after Face ID, one use, 5 minutes.

Part 1 passed independent review once its six blockers were folded in below. Part 2 is Strict: nothing of it is built
before its own plan review passes.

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

After #6927 lands, which owns CaptureStore and the pairing state machine.

### The request
- New phone, pendant held elsewhere: "Move it here". His tap posts a move to the voice server, phone claim only.
- The server holds one move in memory: an opaque id, who asked, who holds it, its stage, 30 minutes. A restart or expiry
  cancels it, and the pendant stays where it was. It is never an instruction to a phone that isn't the last holder.
- The holder learns of it in the reply to its heartbeat and in `/status/live`. A silent push (kind and id, no words)
  wakes it. iOS may not deliver one, so the new phone says "Open Life on your other iPhone" when nothing answers.
- "Cancel" on either phone ends it until the release is sent.

### The release, decided on the holder alone, in this order
1. Drain and upload while it still records.
2. Ask it to stop recording, and wait for its confirmation.
3. Read its status again on this same connection, after that confirmation: zero pages left.
4. Every page this phone holds is acknowledged by the computer, after step 3. No upload error, no open held-page or
   replay incident.
5. Ask once more that the move is still live, then send `UnpairBluetooth(do_not_reset_device: true)`, once.
6. Forget it on this phone, so it can't take it back, and report "released".
- `whatIsNotOnTheMac().isEmpty` and Android's `NotOnComputer.isNothing` are not this proof: both accept a reading minutes
  old. A new type, `ReleaseProof`, can only be made from steps 2 to 4, and the command takes one: without it the release
  can't be expressed. Factory reset, clear storage and the encryption key stay unrepresentable.
- Anything fails or times out before step 5: start recording again if it was recording, tell the new phone why.
- After step 5 with no answer: unknown. Never sent again by itself. The new phone tries to pair, then offers the button.
- An Omi has no bond: steps 1 to 4, then 6.

### Without the old phone
- "I no longer have that phone" first asks whether it is lost or only off: waking it saves what the reset erases.
- Then the button: press once, at once press and hold through red, let go at purple, blue is free. It stays red: hold
  10 s until the red clears, try again. Before it: "This erases what it hasn't sent: anything since <last sync>", or
  "Life can't tell what is still on it". Never "nothing is lost".
- No "Replace now" in a move. Replace itself is unchanged: it erases nothing.
- `didNotPair` and Android's `NEVER_RESET` lead here.

### The old phone's code
- "Move to a new phone" (Settings, Phone), on a phone with the phone claim, over the Mac link only, never the public
  connector, an agent, the Mac app or another paired app. Face ID on the phone first, as for Unlock.
- The computer answers with the same QR link its own screen shows (`pairPhone`): one use, 5 minutes, replaces any live
  code. Drawn on screen, never stored, logged or copied. `mint_pairing_code` keeps making ordinary codes only.
- One `owner-changes.jsonl` line, and a notification on every paired phone: "A new phone was paired".

### After
- "It's on this iPhone": Disconnect the old one (`revoke_paired_app`, its own confirmation), or Keep both. It says what
  stays on the old phone: saved logins, cards, the computer's password.

### Rules that change with it, in the same PR
`.claude/rules/acts-and-sends.md`, `docs/SECURITY.md`, `docs/voice/SECURITY.md`, `docs/voice/pendant.md`,
`apps/voice-server/AGENTS.md` ("never wipe its pairing"), `Command.swift`, `Limitless.kt`, `docs/glossary.md`.

### Proof on a real pendant, before it ships
On an official or spare Limitless with its audio already on the computer: does audio survive the command, does the light
turn blue, does a second phone pair without the iOS "Forget This Device" step, can the first phone take it back.
Until each is answered, the apps offer the button guide and the release isn't reachable in a shipped build. Any "no"
goes back to the owner.

## Checks that would expose a wrong result

- A table on both platforms of every `.page(.pendant)` key and the row that draws it: a key with no row fails.
- Links: `phone.pendantLight` opens Light; the Mac opens the page, not `PhoneOnlyPage`.
- `ReleaseProof`: refused for a zero read before the stop, a zero 5 minutes old, a zero from an earlier connection,
  an upload error, an unacknowledged page, an open incident, an expired or cancelled move, a phone that isn't the holder.
- Simulated pendant: release, then the old phone never reconnects; failure at each step leaves it recording.
- Code: refused without the phone claim, off the Mac link, for an agent, the Mac app and a second use.
- Android unit tests for the same. Screens in light, dark and largest text.
- Independent visual review on captures (`.claude/rules/surfaces.md`): the look was the owner's one reservation.

## Milestones

- [ ] One page on iPhone and Mac · P01
- [ ] One page on Android · P02
- [ ] Button guide and the corrected pairing advice, both phones · P03
- [ ] Old phone shows the new phone's code · P05
- [ ] Move it here, with the release proven on a real pendant · P06
- [ ] Docs, glossary, names · P04
