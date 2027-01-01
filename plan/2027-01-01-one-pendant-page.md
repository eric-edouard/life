# One Pendant page, and moving it to a new phone [DRAFTING]

Created: 2027-01-01
Updated: 2027-01-01
Branch: t3/unify-pendant-phone-change
Design: docs/design/2027-01-01-pendant-and-new-phone/visual.html ("One page" approved by the owner, 1 Jan 2027: "1st option of one screen is good [...] let's just make it look good")

## Goal

Every door to the pendant opens the same page: its state, the one thing to do, its settings. Changing phones is a
guided flow inside Life. It must look good: that was the owner's one reservation.

Not decided: the two safety rules on the open card (Life releasing a Limitless; the old phone showing a pairing code).
Nothing here uses either. `UnpairBluetooth` stays unrepresentable and pairing codes still come from the computer.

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

Names: "Pair a pendant" everywhere (not Add, Connect or Look for it); "What its light means" everywhere.

## Part 2: change phone or pendant

After #6927 (pairing on a restored iPhone) lands, which owns CaptureStore and the pairing state machine.

- On the phone that holds it, "Change phone or pendant" offers: Move it to another phone; Use another pendant (Replace).
- Move: save its recordings (Replace's own "Upload first"), then this phone forgets it, so it cannot take it back,
  then a Limitless shows the button reset and "Now open Life on your new phone". An Omi skips the reset.
- On the new phone, held elsewhere: "Move it here" says to do that on the other phone, and follows the reported state.
  "I no longer have that phone" says what the reset erases, shows the reset, then pairs.
- Reset steps, from docs/voice/research/pendant.md: press once, then at once press and hold through red, let go at
  purple, blue is free. It stays red: hold 10 s until the red clears, try again.
- Paired: offer to disconnect the old phone (Connected apps), and say what stays on it.
- `didNotPair` and Android's `NEVER_RESET` lead to this guide instead of contradicting each other.
- docs/voice/pendant.md "Never a recovery step": becomes "only from this guide, after saying what it erases".

## Data at risk

- A reset erases what is on the pendant. The guide is reached only after everything is on the computer, or after he is
  told how long ago it last synced and chooses it. Unknown is said as unknown, never as "nothing is lost".
- Forgetting on the old phone must keep audio already on that phone uploading, as Replace does today.

## Checks that would expose a wrong result

- `SettingsMapTests`, `SettingsColumnRowTests`: every pendant key has a page, and its link opens it.
- Move: a test that the reset step cannot show as safe while anything is unsaved or unknown.
- Android unit tests for the same two. Screens in light, dark and largest text, iPhone, Mac and Android.
- Independent visual review on captures (`.claude/rules/surfaces.md`).

## Milestones

- [ ] One page on iPhone and Mac · P01
- [ ] One page on Android · P02
- [ ] Change phone or pendant on iPhone and Android · P03
- [ ] Docs, glossary, names · P04
