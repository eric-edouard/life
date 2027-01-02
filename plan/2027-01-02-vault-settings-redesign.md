# Your Vault in Settings: design and motion specification

2 January 2027. Build-ready. The drawing to play with is [docs/design/2027-01-02-vault-settings/index.html](../docs/design/2027-01-02-vault-settings/index.html) (made-up data only).

Where the drawing and this file differ, this file wins. Where this file and a newer owner pick differ, the pick wins.

Owner's ask: "We need proper vault section in settings it should be super extensive". Earlier rulings it keeps: [Vault sync](2027-01-02-vault-sync.md), [lifecycle](2027-01-02-vault-lifecycle.md), [reliability](2027-01-02-vault-reliability.md), [computer password](2027-01-02-vault-computer-password.md), [Settings, one level down](../docs/design/2026-12-23-settings-depth/README.md).

## 1. The design in one minute

1. **Your Vault gets its own place.** A tile on Settings' first screen, a row in the Mac column, and its row in Security stays.
2. **Its first page is a calm index by where things are.** "On this iPhone", "On your computer", "Copies", "From your messages". Each row says its state in one line.
3. **One page per thing.** Logins, Payment cards, Computer password, Signed-in sites, 1Password and Sync. One unified navigation model across iPhone, Mac and Android (1Password renders the approved `OnePasswordLook` inside a pushed `SettingsPageScaffold` on Apple too, so deep links work identically everywhere).
4. **Sync is one guided page**, one step at a time: compare, key, review, manage the key. It is no longer a block at the top of the Vault.
5. **The one memorable thing is the lock itself.** Locked logins are plates with the words missing. Passing Face ID writes the words into the same plates, in the same place. Nothing jumps.

What does not change: who can use what, which checks are asked, what is stored, what leaves the device, and every agent's permissions. There is no new server route, table, stored secret or model call.

### Decisions made here

| Question | Decision | Why |
| --- | --- | --- |
| Name | Keep **Your Vault** | The cards, the public docs, the agents' guide and Android already say it. A rename buys nothing and would touch a prompt. |
| Ninth area? | No. Security still owns it. The tile and column row are a second door, as Preferences and Plugins already are | Keeps the 8-area map, `SettingsMap`, and Back under Security links intact |
| Order of rows | By place, not by kind | "Where is it?" is the question a worried person asks first, and it explains why sync exists |
| Codes and passwords | Stays its own page under Security, linked from the Vault's last group | Its content comes from other people's messages, has its own encrypted file and its own key. Merging would suggest one key opens both |
| Its key's name | **Codes recovery key**. Sync's is **Vault recovery key** | Today both are called "Vault recovery key", so a person can type the wrong one and believe their key is lost |
| Recovery key page | A step inside Sync, not a separate page | The key exists in memory only during that sync visit (`VaultSync` closes on leave). A separate page would need a second unlock or a longer-lived key |
| Manual login | Add it | `SavedLogins.importBatch([one])` already does it on both platforms with the same check |
| Hub shows "Synced"? | Never | Nothing knows it until he opens Sync and passes the check. It shows only what this app last compared, with the time |

## 2. Inventory

"Broken" means the code does it today. Paths are under `apps/ios/Life/Settings/Areas/` and `apps/android/app/src/main/kotlin/com/ericedouard/life/` unless they say otherwise.

| # | What exists | Where today | Missing or broken | Where it goes |
| --- | --- | --- | --- | --- |
| 1 | List of saved logins after Face ID | `Privacy/VaultPage.swift`, `signin/VaultPage.kt` | `available()` reads the Keychain in `body`. No search. Android's open list does not lock when the app goes to the background | **Logins** |
| 2 | Delete a login | same | Good confirm. The list jumps up under the finger | **Logins**, the row keeps its room |
| 3 | Bring logins | `LoginSourcesSheet`, `LoginImportReview.kt` | Fine | **Logins** and **Payment cards**, same flow and ids |
| 4 | Type one login | nowhere | Only possible after signing in on a card | **Logins**, "Add a login" |
| 5 | Saved logins lost with the passcode | Android says so (`SavedLogins.LOST`) | iPhone can only say "None yet" because the Keychain drops them silently | **Logins**. iPhone's empty text adds the reason when no passcode is set |
| 6 | Payment cards, last 4, expiry, ordinal | `VaultPage`, `VaultCards.kt` | `savedCards.available()` runs in `body`. Expiry is shown but never says "expired" | **Payment cards** |
| 7 | Add a card by hand | `AddCardSheet.swift`, `VaultCards.kt` | Fine | **Payment cards**, same sheet |
| 8 | Cards on the Mac | `keepsPaymentCards == false` hides them | Nothing explains the absence | One plain line on the Mac's first page |
| 9 | Computer password | A row inside Logins | Looks like a login, is counted as one in Security, says only "Run once" on iPhone | **Computer password** |
| 10 | Signed-in sites | Bottom of `VaultPage`, hidden when empty | Nobody learns the feature exists. Last use is on the wire (`lastUsedAt`) but never decoded | **Signed-in sites**, always listed |
| 11 | 1Password: connect, disconnect, sign in without asking | `OnePasswordSheet.swift`; inline on Android | Android disconnects with no confirmation. On the Mac the text says "never on this iPhone" | Pushed **1Password** page on all three (reusing `OnePasswordLook` on Apple), one wording |
| 12 | Sync with the computer | `VaultSyncSection.swift` at the top of the page, `signin/VaultSyncPage.kt` | Raw controls in the first thing he sees. Plain `Button("Close sync")`. Inline Confirm and Cancel | **Sync** |
| 13 | First recovery key | same | The key and the field to retype it show together, so nothing makes sure it was saved. If he copies the key and leaves Life to paste it, setup ends and the saved key is worthless, and nothing tells him | **Sync**, two steps, and an honest "Setup stopped" |
| 14 | Remember the key | toggle in two places | Fine | **Sync**, key step and Recovery key step |
| 15 | Change the key (v1 to v2 included) | "Rotate key", "Key format: v1" | Words only an engineer knows | **Sync**, Recovery key step: "Change recovery key" |
| 16 | Reset computer copies | "Reset computer copies" | iPhone starts with no confirm | **Sync**: warned first, then a new key |
| 17 | A write that was not confirmed | both | Android drops both keys from the screen when the computer holds something else | **Sync**, "Not confirmed yet". Both keys stay on both platforms |
| 18 | Combine keys, Android only | `VaultSyncPage.kt` | Fine | **Sync** on Android, inside review |
| 19 | Codes from messages | `OwnerCodesPage.swift` and Android's Codes page | Calls its key "Vault recovery key" | Own page; link; key renamed |
| 20 | Links and search | `SettingsLinks.swift`, `SettingsFind.swift`, `settings-links.json` | `privacy/saved-logins` puts Back on Privacy on Apple, on Security on Android. Nothing opens a part | Section 3 |
| 21 | Security's Vault row | `SecurityPage.swift`, `PreferencesPages.kt` | Keychain reads in `body`. Counts the computer password as a login | Row stays, fed by the cached summary |

## 3. Where things are

### Map

```
Settings home ── tile "Your Vault" ─┐
Mac column ───── row "Your Vault" ──┤
Security ─────── row "Your Vault" ──┴─ Your Vault
                                       ├─ Logins ............ Add a login (sheet), Bring logins (existing sheets)
                                       ├─ Payment cards ..... Add a card (sheet), Bring cards
                                       ├─ Computer password . Unlock (existing sheet or page)
                                       ├─ Signed-in sites
                                       ├─ 1Password (pushed page on all three, rendering the approved `OnePasswordLook` on Apple)
                                       ├─ Sync .............. steps: compare, key, review, recovery key, change, erase, not confirmed
                                       └─ Codes and passwords (Security's own page)
```

### Settings home (iPhone, Duo, Android)

- iPhone and Duo: new tile after Security, title **Your Vault**, line "Logins and cards". The line is fixed: no count, no read, no flash.
- Android (`SettingsRoute.kt` uses a row list, not a tile grid): add a **Your Vault** `SettingsRow` after Security with detail "Logins and cards", and update Security's line from `"Logins and connected apps"` to `"Voice, lock, apps"`. Do not introduce a tile grid on Android.
- Picture: three locked plates (key, key, card) in `Palette.tint`, glyphs in `Palette.fg`, centred, inside the same picture box as the other tiles. New private `VaultTilePicture` beside `SecurityPicture`.
- Security's tile line changes from "Voice, face, logins" to "Voice, face, apps". Its picture swaps the key for the existing app glyph so two tiles never show the same key.
- With an odd number of tiles the last one keeps its half width. It never stretches.
- The tile never turns into an alert. Nothing in the Vault is urgent enough for Settings' "All good".

### Mac column

Add `.vault` after `.security` in `SettingsColumnRow`'s second section, text "Your Vault". Map `SettingsPath.vault` and every `.vaultPart(...)` to `.vault`; `.codes` keeps `.security`. In `SettingsColumnRow.selectedRow(for:)`, check whether the suffix contains `.vault` or `.vaultPart` so deep links pushing `[.area(.security), .vault, ...]` highlight `.vault` rather than `.security`. Update the assertion at `SettingsColumnRowTests.swift:40`.

### Paths

```swift
enum VaultPart: String, CaseIterable { case logins, cards, computerPassword, sites, onePassword, sync }
// SettingsPath: keep .vault, add .vaultPart(VaultPart)
```

Android: `data class VaultPart(val part: VaultSection) : SettingsPath` (covering `logins`, `cards`, `computerPassword`, `sites`, `onePassword`, `sync`), replacing `SettingsPath.VaultSync`. Each is a case of `SettingsPathContent`.

### Links

Add to `SettingsLinks.swift`, `SettingsMap.kt` and `apps/server/src/wire/settings/settings-links.json`. A link only opens a page. It never starts Face ID, a comparison or a deletion.

| Link | Opens | Back goes to |
| --- | --- | --- |
| `security/vault` | Your Vault | Security |
| `security/vault/logins`, `/cards`, `/computer-password`, `/signed-in-sites`, `/1password`, `/sync` | That part | Your Vault, then Security |
| `privacy/saved-logins` (kept) | Your Vault | Security on all three. This fixes Apple's wrong parent |

On the Mac, `/cards` and `/computer-password` open the existing `PhoneOnlyPage`. Add both to `MacSettingsAvailability.phoneOnlyPaths`.

### Search words

| Result | Opens | Also found by |
| --- | --- | --- |
| Your Vault | `.vault` | vault, passwords, saved logins, keychain |
| Logins | `.logins` | password, username, sign in, import, bring logins, website |
| Payment cards | `.cards` | credit card, debit card, Visa, Mastercard, expiry, pay |
| Computer password | `.computerPassword` | Mac password, unlock, run once, administrator |
| Signed-in sites | `.sites` | stay signed in, sessions, sign out, cookies, websites |
| 1Password | `.vaultPart(.onePassword)` | op, service account, token, password manager |
| Sync | `.sync` | recovery key, vault key, rotate, reset, new phone, other device |
| Codes and passwords | `.codes` | existing words, plus "codes recovery key" |

Search results keep the existing alphabetical order in `SettingsFind` on both platforms (no custom ranking).

## 4. Shared rules for every Vault page

### Layout

- `SettingsPageScaffold(title:question:ask:)`, `ask: .security`. No custom page chrome.
- Gutter 20, rows from `SettingsRowButton` (minimum 58 pt), group titles from `SettingsGroupTitle`, 24 pt between groups.
- No border, divider, hairline or shadow. Rows sit on `Palette.bg`. Plates use `Palette.tint`. A block that asks for a decision uses `Palette.card` with radius 18.
- Main button: `.pill(.filled)`, one per page state. Everything else is `.pill(.quiet)`.
- Glass only on what floats: the system bar, the Ask field, `CopyButton`. No other glass.
- Colour: `flag` only where he must act. `ok` only on the mark that confirms something just done. A lock is never green.

### Words

- Plain, literal, sentence case. No em dash, en dash or middle dot on screen. The card ordinal reads "Visa ending 4242, card 2".
- "this iPhone", "this phone" (Android), "this Mac" from `DestinationCopy`. The check's name comes from `PhoneBiometry`: Face ID, Touch ID, passcode. Android says "screen lock".
- "Your computer" always means the one that runs Life.
- On the Mac app both could be one machine. So its first group is **In this Mac's Keychain** and its second **Kept by Life on your computer**.
- "Couldn't read" is never written as "None yet". "Isn't answering" is never written as "failed".

### Loading

Everything he sees on opening comes from `VaultSummary` (section 7). On frame 0 a row has its title, its icon and a detail line that keeps its height while empty. When the value lands it fades in. Nothing moves. Never a spinner in a row, never a skeleton, never "0".

### Errors

An error takes the place of the line it is about. In a row that is the detail line in `Palette.flag`. In a step it is the **status line**: a slot of two lines under the main button, always there, empty when all is well. Errors never push a button down.

### Large text

From `.accessibility1`: a row's trailing button goes under its words, side-by-side buttons stack full width, two-column Mac pages become one. A recovery key goes from two groups per line to one. At `.accessibility3` no word is cut: every label wraps, nothing uses `lineLimit(1)` but a login's account, which truncates in the middle and is read whole by VoiceOver.

### Security behaviour common to all

- `.privacySensitive()` on every list, key and field. Android: `OutOfRecents()` on every Vault part, `OutOfPasswordManager` on key and token fields.
- When the app is not in front, secrets and opened lists are blank at once, with no animation.
- Going to the background, leaving the page or changing the paired computer locks Logins and closes Sync.

## 5. Screens

Copy is exact. `{device}` is "iPhone", "phone" or "Mac". `{check}` is "Face ID", "Touch ID" or "your passcode".

### 5.1 Your Vault

Title **Your Vault**. Question: "What Life can use to sign in and pay." Mac: "What Life can use to sign in."

```
 Your Vault
 What Life can use to sign in and pay.

 [ picture: phone with plates   ···   computer with plates ]   120 pt, still

 On this iPhone
 ▢ Logins                 12 saved                        ›
 ▢ Payment cards          3 saved, 1 expired              ›
 ▢ Computer password      Saved, for Unlock and Run once  ›

 On your computer
 ▢ Signed-in sites        2 sites                         ›
 ▢ 1Password              Connected to Household          ›

 Copies
 ▢ Sync                   Copy to your other devices      ›

 From your messages
 ▢ Codes and passwords    Kept apart, with its own key    ›
```

- Icons: 32 pt tiles (`Metrics.Settings.rowTile`) with `Glyph` marks `.key`, `.card`, `.computer`, `.switchModel` (sync) and `.chat`. Signed-in sites needs one new mark, Lucide's globe, added to `Glyph` and to Android's twin. 1Password uses `ProductTile`.
- Picture: built from the existing phone and laptop drawings. Left holds a key plate and a card plate, right holds a globe plate and a key plate. A plain line joins them. It never turns green, because this page cannot know whether copies match. Decorative: hidden from VoiceOver. At accessibility sizes it is not drawn.
- All rows are always there, in this order. No row appears or disappears with its content.

| Row | Unread | None | Some | Problem (flag) |
| --- | --- | --- | --- | --- |
| Logins | empty line | None yet. Bring or add them | 12 saved | Couldn't read them. Tap to try again |
| Logins, Android, lost | | | | Gone with the screen lock. Add them again |
| Payment cards | empty line | None yet | 3 saved / 3 saved, 1 expired | Couldn't read them. Tap to try again |
| Computer password | empty line | Not saved | Saved, for Unlock and Run once | Couldn't check. Tap to try again |
| Signed-in sites | empty line | None | 2 sites | Couldn't check. Tap to try again |
| 1Password | empty line | Not connected | Connected to {vault} | Connected, but needs attention |
| Sync, nothing compared in this app run | Copy to your other devices | | | |
| Sync, after comparing | | | All the same, checked at 9:41 / 5 to copy, checked at 9:41 | 2 need your decision |
| Codes and passwords | Kept apart, with its own key | | | |

- "1 expired" is muted, not flagged: nothing is broken until he wants to pay.
- **Computer isn't answering:** the two computer rows keep the last value read and are muted, with one `LastKnownLine` under the group: "Your computer isn't answering. This is from 9:12." With nothing read before, each says "Your computer isn't answering". The rows still open. Everything on this device keeps working.
- **No passcode on the device:** Logins and Payment cards say "Needs a passcode on this iPhone" in flag.
- **Mac:** first group is "In this Mac's Keychain" with Logins, then a fact row without a chevron: **Payment cards**, "Kept on your phone. This Mac keeps logins only." No Computer password row. Two columns when the pane allows: left the Keychain group and From your messages, right Kept by Life on your computer and Copies. `isWide: true`.

### 5.2 Logins

Title **Logins**. Question: "Life asks before it uses one." It stays the same in every state.

```
 Logins
 Life asks before it uses one.

 [ Add a login ]  [ Bring logins ]          quiet pills, equal widths, never move

 [ Show with Face ID ]                      52 pt slot
 ▤ 🔑 ━━━━━━━━━━                            locked plates: exactly the row's height and insets
 ▤ 🔑 ━━━━━━
 ▤ 🔑 ━━━━━━━━
 ▤ 🔑 ━━━━━
 12 logins, locked
```

Open:

```
 [ Search 12 logins              ] [ Lock ] same 52 pt slot
 S  shop.example                   [Delete]
    sam@mail.example
```

- **The slot** holds "Show with {check}" while locked. Open, it holds the search field and **Lock**. With 8 logins or fewer it holds "12 logins" and **Lock**, no search. Height is fixed in all three.
- **Plates** use the row's own geometry: 58 pt, 32 pt icon place, words at the same x and baseline. At most 4 are drawn. This is wider than the 260 pt plates of 23 December so that the words land where the bars were; the look is the same.
- **Rows** sort by site, then account. Two accounts on one site are two rows that stand together. The icon is the site's first letter on `Palette.tint`. No favicon is fetched: that would tell a third party which sites he uses.
- **Search** filters site and account as he types. Its words never leave the page and clear on lock. Nothing found: "No login matches “bank”."
- **Delete** opens the existing confirm, same words: "Delete this login?" / "{account} on {site}" / **Delete**. Then the row says "Deleted" in muted and keeps its room until the list is next locked, searched or reopened. Failure replaces the account line: "Couldn't delete this login." The row stays.
- A saved copy on his computer is not touched. If Sync was compared in this visit the confirm adds: "A copy on your computer stays. Delete that in Sync."
- A long list draws lazily (`LazyVStack`, `LazyColumn`). 300 logins must open with no dropped frame that a person sees.

| State | What he sees |
| --- | --- |
| Empty | Pills: **Bring logins** filled, **Add a login** quiet. Under them: "None yet. You can also tap Save login when Life asks you to sign in." No plates, no Show button |
| No passcode | "Set a passcode in Settings, then try again." (Mac: "Set a password for your Mac user in System Settings, then try again.") Pills off. iPhone adds: "Logins saved before are erased when the passcode is turned off." |
| Couldn't read | "Couldn't read saved logins." and **Try again**. Pills stay on |
| Face ID cancelled | Nothing. Stays locked, no error |
| Face ID failed or locked out | Status line: "Couldn't confirm it's you. Try again." |
| Refresh failed while open | Rows stay, status line: "Couldn't refresh saved logins." |
| Lost with the screen lock (Android) | `SavedLogins.LOST` in flag, then the empty state |

**Never shown:** the password, its length, whether two are the same, or a "copy password". No button hints at one.

**Add a login** (sheet, twin of `AddCardSheet`, opened by `door.open(.addLogin)`; Android the same dialog family as Add a card)

- Title "Add a login". Lead: "Saved on this {device}, behind {check}. Life asks before it uses it."
- Fields (`SignInField`): **Website** (URL keyboard), **Username or email**, **Password** (secure, no reveal button). `DictationField` is not used for any of them.
- Under Website: "The address of its sign-in page, like accounts.shop.example." This matters: Life offers a login only on that exact address (`SavedLogins.Origin`).
- Accept a bare host and add `https://`. Refuse `http://`, embedded `url.user`/`url.password`, anything over `maxFieldChars = 1024`, and anything that is not a web address: "Type the address of an https website." Expose `LoginImport.login(...)` (or a shared validator in `MacLink` / Android `LoginImport`) so manual add enforces identical URL, credential, and length bounds on both platforms.
- Button **Save login** on Apple (matching `AddCardSheet`'s `"Save card"`, since `SecItemAdd` writes behind `.userPresence` without prompting Face ID and reading still prompts Face ID) and **Save with screen lock** on Android (where `SavedLogins.importBatch` runs `ownerPrompt.check` before encrypting). It builds one `ImportCandidate` (`changedAt == nil`) and calls `importBatch([one])`. Busy text "Saving".
- Add `.addLogin` to `OutsideThread.isFieldPage` (`false`) and `OutsideThreadDoor.closeLoginPages()`. Add `.privacySensitive()` to both `AddLoginSheet` and `AddCardSheet`. On Android, `AddLoginDialog` clears the password `TextFieldState` on `ON_STOP` and wraps fields in `OutOfRecents()` + `OutOfPasswordManager(...)`.

| Result | What he sees |
| --- | --- |
| saved | Sheet closes. Count updates. Haptic `.success` |
| updated | Cannot happen for a typed login without a date. Treat as saved |
| skipped | Stays open: "Life already has this login. Delete it first if the password changed." |
| cancelled | Stays open, words kept, no error |
| no passcode | The no passcode line above |
| failed | "Couldn't save this login. Nothing was changed." |

The typed password is cleared on save, on close and when the app goes to the background. The other two fields stay through a background trip.

### 5.3 Payment cards (iPhone, Duo, Android)

Title **Payment cards**. Question: "Life asks before it pays with one."

Two quiet pills, as in Logins: **Add a card** (`vault.addCard`) and **Bring cards**, which opens the same flow as Bring logins (`vault.bringLogins` stays on Logins; give this one `vault.bringCards`). Then one row per card. No unlock is needed: only brand, last four and expiry are here, as today.

| Part | Text |
| --- | --- |
| Title | "Visa ending 4242", then ", card 2" when two share brand and last four |
| Detail | "Expires 08/29" |
| Expired | "Expired 03/26. Add it again with its new date." in flag. Life can't read or pay with it, and it does not sync |
| Expires this month | "Expires this month" in muted |
| Empty | "None yet. Life keeps the number on this iPhone and shows only its last four digits." **Add a card** filled |
| Couldn't read | "Couldn't read saved cards." and **Try again** |
| Delete confirm | "Delete this card?" / "{name}. Life can't pay with it until you add it again." / **Delete** |
| Delete failed | "Couldn't delete this card." in the detail line |
| No passcode | As in Logins |

Two cards with the same `(brand, lastFour)` always show a presentation-time ordinal (`", card 1"`, `", card 2"`, computed across cards sharing `(brand, lastFour)` regardless of differing expiries) in the row, in the confirm and in Sync.

Order: cards that work first, by the order they were saved, then expired ones.

### 5.4 Computer password (iPhone, Duo, Android)

Title **Computer password**. Question: "The password you type to open your computer."

Kept:

```
 [ picture: UnlockKeyPicture, at rest ]
 Saved on this iPhone, behind Face ID.

 Used for
 Unlock from iPhone     Opens your computer's lock screen        ›
 Run once               Runs one command as administrator when you approve it

 [ Delete from this iPhone ]       quiet pill
```

- "Unlock from iPhone" opens the existing Unlock (`door.open(.computerUnlock)`, Android `UnlockPage`). Changing the password happens there, as today. Android's label is "Unlock from phone".
- "Run once" is a fact, not a button.
- Confirm: "Delete the computer password?" / "You type it again the next time you unlock or run something." / **Delete**. Apple takes Android's wording, which is the true one.
- The link is captured before the confirm. After it, the pairing is checked again. It goes through `life.unlock.forget(for:)` / `unlockStore.forget`. Only success or "already gone" counts.
- Failure: "Couldn't delete the computer password. Try again." The page still says it is saved, even if a second read fails too.
- It does not turn off Unlock on the computer. Under the pill: "Unlock stays on for your computer. Turn it off in Unlock from iPhone."

| State | What he sees |
| --- | --- |
| Not saved | "Not saved on this iPhone. Life asks for it when you set up Unlock." Filled pill **Set up Unlock** |
| Not saved, Unlock can't be used here | The reason from `life.unlock.state`, no button |
| Just deleted | Same page becomes Not saved in place |
| No strong biometrics | "Needs Face ID on this iPhone." with the existing Unlock wording |
| Couldn't check | "Couldn't check whether it's saved." and **Try again** |
| No computer paired | "Pair a computer first." and **Connection**, the existing page |

Mac: no row, no page, `PhoneOnlyPage` for the link.

### 5.5 Signed-in sites

Title **Signed-in sites**. Question: "Websites kept signed in on your computer."

First block, always there, body text in muted: "Agents with full access can open pages and save files on these sites without asking you again. They can't click or type there." This is what the server does (`kept-sign-ins.ts`).

Rows: letter tile, site, then "{account}, last used 28 December". Trailing quiet pill **Sign out**.

- `lastUsedAt` is already returned by `GET /sign-in/sessions` as an ISO-8601 string with fractional seconds (`clock().toISOString()`). Decode `lastUsedAt: String?` (not `Date?`, because `JSONDecoder.json()` uses `.deferredToDate`) in `SiteSignIn.RetainedSession` and `RetainedSession` in `SignInAPI.kt`, then parse ISO-8601 with fractional seconds support. No server change. A missing or unreadable date leaves only the account.
- Order: last used first.
- Confirm: "Sign out on your computer?" / "{account} on {site}" / **Sign out**.
- After the list: "Signing out deletes the session from your computer. The website may still list it under your account there." This avoids promising a remote sign-out.

| State | What he sees |
| --- | --- |
| Signing out | Pill "Signing out", busy. `state == revoking`: detail "Signing out when its browser closes", no pill |
| Signed out | Row says "Signed out" in muted and keeps its room until the page is reopened |
| Failed | Detail in flag: "Couldn't sign out. Try again." Pill stays |
| Answer lost | "Life couldn't tell if it signed out." and read the list again before offering the button |
| Empty | "None. When you sign in for an agent, you can turn on Stay signed in on your computer." |
| Couldn't check | "Life couldn't check which sites are signed in." and **Try again** |
| Computer isn't answering | Last list, `LastKnownLine`, Sign out off |

There is no "Sign out of all": the server has one call per site and a half-done batch is worse than two taps.

### 5.6 1Password

Pushed page (`VaultPart.onePassword`) on all three platforms: Apple renders the approved `OnePasswordLook` inside `SettingsPageScaffold` (keeping the existing `OnePasswordSheet` visual grammar verbatim while making `security/vault/1password` a standard pushed route with zero bespoke sheet-link plumbing); Android replaces the old inline block with the same stages and words on its pushed page.

| Stage | Title | Text | Button |
| --- | --- | --- | --- |
| reading | 1Password | nothing for 0.3 s, then `PageLoading` | |
| unknown | 1Password | Your computer isn't answering. | Try again |
| noTool | One thing is missing | Your computer needs 1Password's command line tool first. Steps: Install "op" 2.18 or later on your computer. Come back here | Check again |
| toolTooOld | Update 1Password's tool | Your computer has op {version}. Life needs 2.18 or later. | Check again |
| start | Connect 1Password | Life can sign in for you, and asks before it uses a login. Steps: 1. Put logins in a vault of their own. 2. Make a service account that reads only it. 3. Paste its token here | I have the token |
| paste | Paste the token | It is kept on your computer, never on this {device}. Mac: "It is kept with Life on your computer." | Connect |
| checking | Checking the token | Your computer asks 1Password. | Checking, busy |
| connected | 1Password is connected | Life sees only the vault {name}. | Disconnect |
| connected, tool missing or too old | 1Password needs attention | The connection is still saved, but sign-ins won't work until op 2.18 or later is on your computer. | Check again, then Disconnect as quiet |

- Connected shows two facts: **Vault** {name}, **Tool** op {version}. Then the switch **Sign in without asking** and its warning, always visible, word for word as today on both platforms:
  "For a task you started, Life reads a site with the one saved login that matches, in a one-time session. Codes, CAPTCHAs and anything beyond reading still ask you. A harmful page could make it ask for another login in this vault, so keep sensitive ones out. Turning this off stops its sign-ins in progress."
- With the switch on, the lead must not say "asks before it uses a login". Say "Life sees only the vault {name}."
- Disconnect confirm on all three: "Disconnect 1Password?" / "The token is deleted from your computer, and any 1Password sign-in in progress stops." / **Disconnect**. Android has none today.
- If sites stay signed in, add to the text after disconnecting: "Sites you kept signed in stay so until you sign out of them." with the row Signed-in sites.
- Token field: secure, no dictation, no reveal, cleared on connect, close and background. Errors: the server's refusal as it comes, already scrubbed, in the status line.

### 5.7 Sync

Title **Sync**. Question: "Copies for your other devices, locked with a key only you have."

One page, one step at a time. The steps share a picture (this device, a line, the computer) that stays put. Steps that show a key (b, g, h, i) leave it out, so the key and its button fit one screen. The line is `Palette.frame` before, half drawn while comparing, and `Palette.ok` only when everything compared is the same.

```
 start ─ Compare ─┬─ no copies yet ── save key ── type key ─┐
                  ├─ key needed ───── open with Face ID or type ─┤
                  └──────────────────────────────────────── review ─ Recovery key ─┬─ change key ─┐
                                                                                   └─ erase ──────┤
                                                              not confirmed yet ◄─────────────────┘
```

**a. Start**

- Text: "Life compares this {device} with the locked copies on your computer. You choose what to copy." Mac adds: "This Mac syncs logins only. Sync cards on your phone."
- Filled: **Compare**. Busy: "Comparing".
- Under it, muted: "Your computer password, 1Password token and signed-in sites never sync."
- Opening the page, by tap or link, never starts anything.

**b. Save your recovery key** (no copies on the computer yet)

- Title "Save your recovery key". Text: "It opens the copies on your other devices. Life can't show it again or reset it for you."
- **Key plate:** `Palette.card`, radius 18, padding 16. `LV2.` on its own line, then six groups of 8 in a grid, 2 per line, `codeInline` at 17 pt, selectable (with subtle dots shown or cleanly normalized on paste/entry). VoiceOver reads it in groups, letter by letter. `CopyButton(text, "Copy recovery key", expiresAt: +120 s, localOnly: true)` in the plate's top right.
- Under it, in `fg`: "Write it down before you leave Life. Leaving stops setup, and this key won't work."
- Filled: **I saved it**. Quiet: **Cancel**.

**c. Type it back**

- Title "Type your recovery key". Text: "This makes sure you can read what you saved."
- Secure field **Recovery key**. Switch **Remember on this {device}** with "Opens with {check}. It is forgotten if {check} changes." Only when `canRememberKey`.
- Filled: **Continue**, off while empty. Quiet: **Show the key again**.
- **Canonical key normalization (Apple `VaultItemsKey` & Android `VaultItemsKey`):** trim leading/trailing whitespace and normalize whitespace/line-break-separated `LV2.` + six 8-character groups into canonical dot-separated `LV2.XXXXXXXX.XXXXXXXX.XXXXXXXX.XXXXXXXX.XXXXXXXX.XXXXXXXX` (and accept dot-separated input unchanged; v1 keys trim surrounding whitespace only). Both `VaultSync` equality checks compare canonical normalized keys on both platforms. Nothing else is corrected.

**Setup stopped.** If the app went to the background during b, c, change or erase, set a tiny non-secret view-level `stoppedReason` enum right before `sync.close()` on `.background` (Apple) / `ON_STOP` (Android) — never on `.inactive` / `ON_PAUSE`, which fire during Face ID / `BiometricPrompt` — so the page comes back at a stage that says so:

- First key: "Setup stopped when you left Life. The key you saw won't work. Start again to get a new one." **Start again**
- Change or erase, nothing sent: "Nothing changed. Your current key still works. The new key you saw won't." **Compare again**

Without this a person pastes a dead key in their notes and trusts it.

**d. Open the copies** (copies exist, key needed)

- Title "Open your copies".
- Remembered: filled **Open with {check}**, quiet **Type the key instead**.
- Not remembered: the field, the Remember switch, filled **Open**.
- Quiet, last: **I lost the key**. It shows, in place: "Another device that remembers it can change it in Sync. If none does, you can erase the copies on your computer and start again. What's saved on your devices stays." and **Erase computer copies**, only once `canReset`.

**e. Review**

Counts first, in the step's title: "2 items need your decision", else "5 to copy", else "Everything is the same". The first group has no title of its own, since this names it.

1. **Needs your decision** (`conflict`, `duplicate`). One `Palette.card` block per item: name, one sentence, two stacked pills.
   - conflict: "The two copies differ. Life can't tell which is newer." **Keep this iPhone's copy**, **Keep the computer's copy**. Neither is filled.
   - duplicate: all copies of one item share one block, numbered in the order read. Two copies can carry the same name, so numbers are all that tells them apart. "Your computer has 2 copies." plus, for `duplicateMatch`, "Copy 2 is the same as this {device}'s." Each copy that differs has **Use copy 1** and **Delete copy 1**.
   - Confirms through the door: "Replace the copy on your computer?" / "{name}" / **Replace**, and "Replace the copy on this {device}?" / "{name}" / **Replace**.
2. **To copy** (`isNew`). Filled **Copy 5 new items**, then the rows: "Only on this {device}" or "Only on your computer". Under the button: "Copies both ways. Items that differ stay as they are." Each row also has its own quiet **Copy**.
3. **The same on both** (`synced`). One row with the count that unfolds in place. Folded by default.
4. **Won't copy** (`expired`). "Expired. Add it again with its new date in Payment cards."

Every row with a computer copy has a "More" menu with **Delete the computer's copy**. Confirm: "Delete the copy on your computer?" / "{name}. What's saved on your devices stays." / **Delete**.

Last: row **Recovery key** ("Remembered on this iPhone" / "Not remembered here"; v1: "An older kind. Change it when you can"), and quiet **Compare again**.

After an action each row stays where it is and its line changes: "Copied", "Replaced", "Deleted from your computer". Groups are sorted again only by Compare again or a new visit.

`VaultSync.Row.title` is one joined string today. Split it into `name` and `detail` in Kit, and add `itemID`, equal for copies of one item (presentation only), so rows read "shop.example" over "sam@mail.example" and no middle dot shows.

**f. Recovery key** (a step of this same visit)

- Switch **Remember on this {device}**.
- Under it, the place kept for iCloud Keychain. Empty unless #7207 lands (see j). Until then draw nothing and say nothing.
- Row **Change recovery key**: "Get a new one. Every copy on your computer is locked again with it."
  v1 adds: "Your key is an older kind. The new kind catches typing mistakes."
- Row **Erase computer copies**, flag text: "Start again with a new key. Nothing on your devices is deleted."
- There is no "Show my key". Today's code does not offer it outside a change, and this does not add it.

**g. Change recovery key**

- Title "Save your new key". Two plates on one screen, each with Copy: **Current key**, **New key**. Both stay visible until the computer confirms.
- "Keep both until the change is confirmed."
- Secure field **New recovery key**. Filled **Change key**, off while empty. Quiet **Cancel**.
- Done: back to review, status "Your key was changed. Use the new one on your other devices."

**h. Erase computer copies**

1. Confirm through the door first: "Erase the copies on your computer?" / "They can't be brought back. Logins and cards on this {device} stay. Anything only on your computer is lost." / **Continue**. When known: "3 items are only on your computer."
2. New key plate. The previous key shows above it when it is known.
3. Secure field, then **Erase and start again**, destructive. `confirmReset` asks for {check} here, and is bound to the copies that were reviewed.
4. Done: status "Erased. Your new key is ready." The review shows what is on this device, ready to copy.

**i. Not confirmed yet** (`pendingResolution`)

- Title "Not confirmed yet". Text: "Your computer didn't answer in time, so Life can't tell if the change was saved. Keep this screen open and keep both keys."
- The button and the status line come first, then both key plates, named **Previous key** and **New key**. What he must press is never under the fold.

| `pendingResolution` | Status line | Buttons |
| --- | --- | --- |
| checking | | **Check** filled |
| retryable | The change did not go through. You can safely try again. | **Try again** filled, **Check** quiet |
| needsReload | Your computer has something else now. Keep both keys, then compare again. | **Compare again** filled |

- Both keys stay on screen in all three. Android must stop clearing them when the computer's state differs (`VaultSync.kt`, `resolvePending` and `retryPending` both set `pending = null` first).
- Pressing Back or Close here opens a confirm: "Leave without checking?" / "Both keys disappear from this screen. Keep the two you saved." / **Leave**. A swipe back cannot be stopped without breaking the system's gesture, and both keys were typed or saved before anything was sent, so it stays allowed.

**j. iCloud Keychain, only if #7207 lands**

[#7207](https://github.com/eric-edouard/life/pull/7207) builds the choice the owner was asked about on card `dec_c6f0f11777c1`. This file does not decide it. If it merges, its two controls go here and nowhere else. iPhone and Mac only; Android shows nothing.

- **Switch**, off by default, right under Remember, in c (first setup) and f (Recovery key). Never in d, where the key is not open yet. Same id `vault.sync.cloudKey`.
  - Label: **Keep the key in iCloud Keychain**. Not "Sync key in iCloud Keychain": on a page called Sync that reads as a "sync key". Change `what-leaves.md` and the public page with it, so there is one name.
  - Line: "Your other Apple devices can then open the copies without typing it. Apple can't read it. Turning this off removes it from all of them."
- **Button** in d, when `hasCloudKey`: **Open with iCloud Keychain**, id `vault.sync.unlockCloud`. Filled when it is the only way, quiet under **Open with {check}** when this device also remembers the key. The check is asked either way.
- Order in d is always: remembered, iCloud Keychain, type it.
- A save or removal that fails must say so. #7207 turns the switch back with no message. Status line: "Couldn't save the key to iCloud Keychain." or "Couldn't remove the key from iCloud Keychain. It is still there." The switch shows what is true.
- Key gone from iCloud: "Your recovery key isn't in iCloud Keychain. Type it instead." The step becomes the typing one.
- Change and erase save the new key before removing the old, as #7207 does. Nothing extra on screen.
- It never lets him skip b: the key is still saved by hand first.

**Errors**, in the status line:

| Cause | Text |
| --- | --- |
| Key doesn't match | That key doesn't match. Check every character and try again. |
| Looks like the other key | If it came from Codes and passwords, it opens those, not these. (Added to the line above; Life does not test it) |
| Check not passed | Unlock your {device} to sync. Try again. |
| Changed meanwhile | Your Vault changed. Compare again. (Replaces the "before copying / rotating / resetting" endings) |
| Keychain | Couldn't read or save an item in Keychain. Unlock and compare again. |
| Computer away | Can't read your computer's Vault. Check the connection and try again. |
| Full (413) | Your computer's Vault is full. Delete a computer copy before adding more. Apple gets this too. **Definite refusal (never enters `pendingWrite` / "Not confirmed yet"):** map HTTP 413 and client-side size caps to a typed `VaultSyncError.full` on Apple (`MCPClient` preserves status 413 instead of untyped `.failed`) and clear `pending = null` before throwing on both Apple and Android so the user stays on Review and can delete a copy. |
| Copies can't be verified | Couldn't verify the encrypted copies. Nothing was changed. (Say "Nothing was changed" only before a write) |
| Partly done | Some items may already have copied. Compare again. |
| Remembered key dropped | {check} changed, so the remembered key was removed. Type your recovery key. |
| Connection changed | Connect to your paired computer and try again. |

**Android only: Combine.** In review, when `needsConsolidation`: title "Ask once per sync", text "Your saved items open one by one today. Combine them so {check} is asked once." **Combine**. Consent, verification by decrypting, one atomic commit and originals kept on failure, all as built. Done: "Combined." Failure: "Couldn't combine them. Nothing was changed."

### 5.8 Codes and passwords

- Stays under Security, and is the Vault's last row. Title, switch and content unchanged.
- Its question becomes: "What people sent you in messages, kept locked."
- Every "Vault recovery key" there becomes **Codes recovery key**. Under its field: "This is not the key for Sync in Your Vault."
- Move `LAContext().canEvaluatePolicy` out of `body` into `.task`.
- Same change in Android's Codes page and on three public pages (section 11).

### 5.9 Security page

The **Your Vault** row reads "12 logins, 3 cards" from `VaultSummary`. Not counted: the computer password. None: "Logins and cards. None yet". Failure: "Couldn't read what's saved". The line keeps its height while unread.

## 6. Motion and interaction

One moment is the star: words written into the locked plates. Everything else is the system's own or barely there. Names are `LifeUI/Design/Motion.swift`; the brief's "Motion.spring" is `Motion.rise`.

| Moment | Apple | Android | Reduce Motion |
| --- | --- | --- | --- |
| Tile, column or row opens a page | `pageZoomSource(id)` on the tile or row, `.navigationTransition(.zoom)`. Never from a toolbar item or inside a glass container. Mac column: the pane cross-fades, `Motion.standard` | The app's page transition | System's |
| A summary value lands | `fadeInOnly`, `Motion.standard`, in its reserved line | `Motion.Standard` alpha | Instant |
| A value changes while shown | `replaces`: old out 0.2 s, new in | `Motion.replaces` | Instant |
| **Unlock** | See below | See below | Cross-fade 0.2 s, no stagger |
| Lock, by tap | Words fade out 0.2 s (`leave`), then bars fade in | Same | Instant |
| Lock, by leaving | **No animation.** Blank on the first inactive frame | Same, `ON_STOP` | Same |
| Row deleted or signed out | `replaces` on the words inside a held height. Room stays | `Motion.replaces` in `holdsHeight(true)` | Instant |
| Rows after typing in search | No animation on rows. Typing must feel instant | Same | Same |
| Step to step in Sync | `nextStep`: old leaves first, new comes 24 pt from the side he is going. Back mirrors. Between two steps that have the picture, it does not move; else it fades with its step | `AnimatedContent`, same order and distance | Cross-fade |
| The line between devices | Trim 0 to 0.5 over 0.4 s (`morph`), holds while comparing, to 1 in `ok` only if all the same. No loop | Same | Jumps |
| Group unfolds | `Motion.rise`, rows `appears` under it. Only what is below moves, because he asked | `riseSpec` | Fade |
| "Copy 5 new items" done | Each row's line `replaces` to "Copied", 40 ms apart, 200 ms at most in total. A tick `arrives` in `ok` | Same | All at once |
| Button waits | `pillLoading`. Width and height locked. The label says what is happening | `Pill` busy | Spinner stays |
| Copy button | Its own tick and "Copied", 2 s | Same component idea | Same |
| Error arrives | `fadeInOnly` in the status slot, and read out (`.updatesFrequently` off, one announcement) | `liveRegion = Polite` | Instant |
| Sheet and confirm | System's | System's | System's |

### The unlock

```
  0 ms  check passes. Haptic .success, once
  0     button's label fades out (0.2 s), slot keeps 52 pt
  0     plate 1: bar blurs away, words arrive in its place (Motion.words)
 40     plate 2      80  plate 3      120  plate 4
120     plates' tint fades to clear, key glyphs cross-fade to site letters
200     search and Lock fade into the slot
240     rows from the fifth on fade in together, not one by one
460 ms  everything is still
```

- No plate, icon or line of words moves by a single point. The plates are the rows.
- The list is read before the animation starts. If it takes longer than 0.3 s the button shows busy. Never animate into an empty list.
- Fewer logins than plates never happens: draw `min(4, count)`.
- A page opened from `VaultSummary` knows the count, so the plates are right on frame 0. While unread, draw no plates and keep the 52 pt slot with the button off.

### Nothing moves

A row keeps the height it had when an action changed it. A trailing pill makes a row 60 pt instead of 58, and a second line makes it taller, so a row that loses either would pull up all those below. Hold the height of the row and of its words, or a two-line row that becomes one line recentres its title (`minHeight` taken at the tap; Android's `holdsHeight`) until the page is next opened, locked, searched or compared. The drawing had this bug; a measured check found it, not the eye.

Mark these with `.stands(as:)` and prove them with `FlowTest.nothingMoves`:

| Mark | Must stand still while |
| --- | --- |
| `vault.hub.<row>` (7 rows) | Opening with a slow Keychain and a slow computer, each value landing, the computer going away |
| `vault.logins.actions`, `vault.logins.slot` | Lock, unlock, search, delete, error |
| `vault.logins.row.0` to `.3` | Unlock and lock |
| `vault.logins.row.<n+1>` | Row n is deleted |
| `vault.sites.row.<n+1>` | Row n signs out or fails |
| `vault.sync.picture`, `vault.sync.primary` | Busy, error, result |
| `vault.sync.row.<id>` | Any action on any row |

### Touch

- 44 pt targets everywhere, 8 pt apart. Delete and Sign out are never the full row.
- Haptics: `.success` on unlock, saved, copied and confirmed. `.warning` when a destructive confirm opens. None for errors he can see. Android's go through `LocalHapticFeedback`.
- Mac: Return presses the filled button. Escape closes a sheet, never a Sync step. Command F focuses login search when open. Hover only changes the row's wash. Rows and pills are in Tab order, top to bottom, left column first.
- Focus: after an unlock VoiceOver and TalkBack go to the first row and say "12 logins shown". After a delete, to the next row. After a new step, to its title.

## 7. State and performance

**Rule: no Keychain, Keystore, network, sort or crypto in `body` or a composition.**

```swift
/// What the Vault's pages show before any check: counts, computer statuses, and timestamps — never a name, site, password or number.
@MainActor @Observable final class VaultSummary {
    enum Read<Value> { case unread, known(Value, at: Date), failed(last: Value?, at: Date?) }
    struct Cards { var count: Int; var expired: Int }
    struct Compared { var at: Date; var toDecide: Int; var toCopy: Int }   // this app run only
    private(set) var logins: Read<Int> = .unread
    private(set) var cards: Read<Cards> = .unread
    private(set) var isComputerPasswordSaved: Read<Bool> = .unread
    private(set) var retainedSessions: Read<[SiteSignIn.RetainedSession]> = .unread
    private(set) var onePassword: Read<VaultOnePassword.Status> = .unread
    private(set) var compared: Compared?
    func refreshLocal() async     // calls @concurrent nonisolated metadata queries in MacLink off the main thread
    func refreshComputer() async  // reads GET /sign-in/sessions and GET /vault/1password in parallel; preserves last-known value + timestamp on failure
    func clearForPairingChange()  // clears all computer + computer-password + compared state on pairing switch/unpair
}
```

- Owned by `LifeStore`, one per app (cleared in `LifeStore+Pairing` whenever pairing changes). Android: the same shape as a `StateFlow` in `Store`, local reads on `Dispatchers.IO`, cleared on pairing change.
- **Off-main-thread metadata reads (Apple):** add `@concurrent nonisolated` metadata read helpers in `MacLink` (`SavedLogins.readAvailableMetadata()`, `SavedCards.readAvailableMetadata()`, `MacPassword.readPresence(for:)`) so `VaultSummary.refreshLocal()` genuinely runs `SecItemCopyMatching` off the main thread (never calling `@MainActor` `available()` / `presence(for:)` synchronously).
- **Non-collapsing failure reads (Android):** add fallible metadata read methods on Android `SavedLogins` and `MacPassword` (`readAvailableLogins(): Result<List<SavedLogin>>`, `readAvailableCards(): Result<List<SavedCard>>`, `readPresence(link): Boolean?`) that surface corrupt JSON / Keystore read failures as `Read.Failed` instead of swallowing exceptions into empty lists or `false`.
- `refreshLocal()` / `refreshComputer()` run when Security or any Vault page opens, when the app comes forward with one open, on `vaultAdditions`, and after a save, delete, import, sign-out, 1Password change or sync. Never at launch: a tile with no count needs nothing.
- It uses metadata queries that ask for no check (`LAContext(interactionNotAllowed: true)`). It must never cause a Face ID prompt.
- It lives in memory only, is emptied when the paired computer changes, and is in no log, backup, event or agent read.
- `compared` is set by Sync after a successful comparison and holds counts and a time. No title, no key id.
- Logins are sorted and given a folded search string once when the list is read, not per row or per key.

Measure before and after, same device, 300 made-up logins: time from tap to first frame of Your Vault, longest hang, and time from check passed to still. Targets: no Keychain call on the main thread, no hang over 50 ms, still within 0.5 s.

## 8. Security and invariants checklist

A reviewer ticks each on iPhone, Mac and Android.

- [ ] No password, full card number, security code, token or computer password is displayed, spoken, logged, copied, put in an accessibility value, or held in saved state.
- [ ] Only recovery keys can be copied: local only, gone after 120 s. Android has no copy button for keys today. Add one only with the sensitive copy of `ui/Words.kt` and a clear after 120 s that is proved on Android 13; else ship none.
- [ ] `.privacySensitive()`, blanking when not active, `OutOfRecents` and `OutOfPasswordManager` are on every surface that had them, and on Logins while open on Android.
- [ ] Logins lock on background, on leaving and on a change of pairing. Android now too (`ON_STOP`).
- [ ] Sync closes on the same three, and its keys leave memory with it.
- [ ] Each login or card used for a real sign-in or payment still asks each time. Seeing the list opens nothing else.
- [ ] `WhenPasscodeSetThisDeviceOnly`, biometric invalidation and per-pairing key scope are unchanged.
- [ ] Deletion counts only when the store says done or already gone. A failed read never becomes "none".
- [ ] Deleting here never deletes on the computer, and the other way round. Absence never means deletion.
- [ ] Erase: warning, then new key, then typed key, then {check}, bound to the reviewed copies. Local items untouched.
- [ ] Both keys stay visible until a change is confirmed, on all platforms.
- [ ] The computer password never appears in Sync, in counts or on the Mac.
- [ ] Favicons, autocomplete lookups and breach checks: none. Nothing new leaves the device.
- [ ] Links open pages only. None starts a check, a comparison or a change.
- [ ] No new agent tool, permission, connector read or prompt. `read_settings` shows none of this.
- [ ] Event names and logs carry no site, account, brand, last four or count per site.
- [ ] Sheets and confirms open only through `OutsideThreadDoor`. No `#if targetEnvironment(macCatalyst)` in `apps/ios/Life/`.

## 9. Platforms

| | iPhone | Duo folded | Duo open, upright | Duo open, on its side | Mac | Android |
| --- | --- | --- | --- | --- | --- | --- |
| Way in | Tile, Security row | Same | Same | Same | Column row, Security row | Row, Security row |
| Your Vault | 1 column | 1 column | 1 column, wider | 1 column; Back on the rail (`hasTrailingSideBar`) | 2 columns when content is 700 pt or more, 56 pt apart, 1000 at most | 1 column, 600 dp at most |
| Parts | 1 column | 1 column | 1 column | 1 column, field above the keyboard | 1 column, 560 pt at most | 1 column |
| Sync review | 1 column | 1 column | 1 column | 1 column | 2 columns: decisions and to copy, then same, won't copy and key | 1 column |
| Floating Mac column (under 1100 pt) | | | | | 1 column pages; the column closes on a pick | |
| Logins | Yes | Yes | Yes | Yes | Yes, this Mac's Keychain | Yes |
| Payment cards | Yes | Yes | Yes | Yes | One line that says where they are | Yes |
| Computer password | Yes | Yes | Yes | Yes | No | Yes |
| Signed-in sites | Yes | Yes | Yes | Yes | Yes | Yes |
| 1Password | Page | Page | Page | Page | Page | Page |
| Sync | Logins, cards | Same | Same | Same | Logins only, says so | Logins, cards, Combine |
| The check | Face ID or passcode | Same | Same | Same | Touch ID or Mac password | Screen lock; strong biometrics where already required |
| Folding or rotating mid-step | | Keeps step, typed words and open list. A fold is not leaving | Same | Same | Resizing keeps all | Rotation keeps the step in the model, never in saved state |

Approved differences: cards and the computer password are not on the Mac; Combine is on Android only; Android's Settings home uses a row list rather than a tile grid.

## 10. Build order

Small, separate lanes. Lane 1 lands first because both apps read it.

1. **Shared facts.** `VaultSummary`, `VaultPart`, `Row.name` and `.detail`, optional `lastUsedAt`, links, search words, Kit's failure texts, trimmed key entry. Kit tests.
2. **Apple pages.** Hub, five parts, Add a login, 1Password texts, Security row, home tile, Mac column. Delete `VaultSyncSection.swift` and the old `VaultPage` body.
3. **Android pages.** The same, plus Disconnect confirm, lock on `ON_STOP`, both keys kept in `resolvePending`, "Codes recovery key".
4. **Words outside the app.** Section 11.

Keep these ids, moved to their new page: `vault.addCard`, `vault.bringLogins`, `vault.card.save`, `vault.card.problem`, `settings.vault`, all `settings.vault.1password*`, `vault.sync`, `vault.sync.unlockRemembered`, `vault.sync.rotate`, `vault.sync.reset`. New: `vault.logins.show`, `vault.logins.lock`, `vault.logins.search`, `vault.addLogin`, `vault.login.save`, `vault.login.problem`, `vault.part.<name>`.

`LI1LoginImportTests`, `BT1CheckoutTests`, `SignInPictures`, `VaultSyncPictures` and `SettingsPictures` walk through the old page and need one more tap.

**With #7207:** it edits `VaultSyncSection.swift`, which lane 2 deletes. Land #7207 first if it is going to land, then carry `KeySource`, `hasCloudKey`, `syncKeyInCloud` and both ids into the new Sync page. If lane 2 lands first, #7207 keeps its Kit and docs commit and redoes only its view.

Not built, on purpose: password generator, strength or breach check, password reveal or copy, folders, favourites, notes, sharing, editing a login in place, background sync, a Vault alert on Settings' first screen, sign out of all.

## 11. Words to change outside the app

- `docs/glossary.md`: add Your Vault, Vault recovery key, Codes recovery key, signed-in site.
- `docs-site/src/content/docs/agents-and-ai/website-sign-in.md`: "under Signed in on your computer" becomes "Signed-in sites"; add Add a login; Sync's new steps.
- `docs-site/…/maintenance/settings.md`, `privacy-and-security/storage-and-encryption.md`, `messaging/read-and-reply.md`: the messages key is the Codes recovery key.
- `docs-site/…/devices-and-connections/pair-or-remove-a-device.md`: "open Your Vault, then Sync".
- `docs/product.md`: the Vault's place on all three apps.

## 12. Verification

### Behaviour

- [ ] Kit: each `VaultSummary` state, a failed read after a good one, a newer refresh winning, a pairing change emptying it.
- [ ] Kit: add one login saved, skipped, cancelled, failed, no passcode, `http` refused, bare host accepted.
- [ ] Kit and Android: key accepted with spaces and line breaks, refused with one wrong character.
- [ ] Android: open logins lock on `ON_STOP`; both keys remain after a differing remote state; Disconnect asks.
- [ ] Every link in section 3 opens its page with the right Back, cold start and offline, on all three.
- [ ] `nothingMoves` on every mark in section 6, with a 1.5 s Keychain and a 3 s computer.
- [ ] A sync setup sent to the background comes back with "Setup stopped".
- [ ] On a real iPhone: Face ID changed, then Sync. The simulator can't show it.
- [ ] Two apps on one pairing: change the key on one, compare on the other.

### Pictures

Made-up data, kept local, never committed. Look at each once, on the device where it changed most.

| Screen | States | Devices |
| --- | --- | --- |
| Settings home | With the new tile, 7 and 8 tiles | iPhone dark and light, Duo open, Android |
| Your Vault | Full, unread, empty, computer away | iPhone both modes, Mac wide and floating, Android |
| Logins | Locked, open, 300 with search, no match, one deleted, empty, couldn't read | iPhone dark, `.accessibility3` light, Mac, Android |
| Add a login | Empty, filled, already there | iPhone with keyboard, Duo on its side |
| Payment cards | Two alike, one expired, empty | iPhone, Android |
| Computer password | Saved, not saved, delete failed | iPhone, Android |
| Signed-in sites | Two, signing out, none, computer away | iPhone, Mac |
| 1Password | Start, needs attention, connected with the switch on | iPhone, Mac, Android |
| Sync, with #7207 | Recovery key with the switch on, Open with iCloud Keychain | iPhone, Mac |
| Sync | Start, save key, type key, review with all four groups, Recovery key, change, erase confirm, not confirmed, Setup stopped, Combine | iPhone dark, review on Mac, key plate at `.accessibility3`, Android |
| Clip | Unlock, lock, delete, one Sync step forward and back | iPhone, then once with Reduce Motion |

Search every picture for an em dash, a cut word, a border and a full card number.

## 13. For the owner

Nothing blocks the build. iCloud Keychain (`dec_c6f0f11777c1`, #7207) is its own decision and has its place ready in section 5.7 j.

**One thing worth a card after it ships:** on iPhone, copying a new recovery key and switching to a password app ends setup, because Sync closes whenever Life leaves the screen. This design keeps that rule and says so clearly. Loosening it (hold an unused new key in memory for two minutes, blank screen, {check} on return) is easier to live with, and is his call because it relaxes a protection. Recommended default: **keep it strict.**
