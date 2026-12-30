# Login import from a chosen source [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/simplify-vault-import
Replaces: the import half of D04 in [the Life browser plan](2026-12-30-life-browser.md), marked done with only a CSV picker.

## Goal

The owner's words, 30 December 2026: "It's asking me to import a CSV, whereas it was telling me beautiful things about automatic from Apple or 1Password. Why don't I have the choice to import from a source? Why isn't the import much more automatic? I don't have any CSV. I didn't have any instructions on how to get the CSV."

Done means: he picks where his passwords are, Life says exactly what to tap there, and the logins arrive in Life's review with no file. A file is the last resort and comes with its own steps.

## Facts checked

- iPhone: only the source app can start the transfer. iOS offers it to apps whose credential provider extension declares `SupportsCredentialExchange` and `SupportedCredentialExchangeVersions: ["1.0"]`, then opens the app with `ASCredentialExchangeActivity` and a one-use token ([Apple](https://developer.apple.com/documentation/authenticationservices/ascredentialimportmanager)). The app lists `ASCredentialExchangeActivityType` in `NSUserActivityTypes`. The AutoFill Credential Provider entitlement goes on the app and the extension ([Apple](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.authentication-services.autofill-credential-provider)).
- Sources with a documented transfer on iPhone: Apple Passwords, [1Password](https://support.1password.com/export/), [Chrome](https://support.google.com/chrome/answer/13068232?co=GENIE.Platform%3DiOS&hl=en).
- Android: the importer starts it. `ProviderEventsManager.importCredentials` shows the system's list of sources and returns FIDO CXF JSON ([Android](https://developer.android.com/identity/sign-in/credential-transfer)). Library 1.0.0-beta01.
- The iOS 27.3 simulator has Apple's Passwords app. A throwaway app with these keys and entitlements received a made-up login from it end to end (30 Dec 2026). It was offered with no `ProvidesPasswords` and without being turned on in AutoFill settings, so Life declares neither. A real iPhone still needs its own check.
- `apple-otpauth-migration://` opens Passwords on its first screen, cold or open. It is undocumented: when it fails, the guide says to open Passwords himself. `apple-otpauth://` opens a verification code sheet and `prefs:` links are refused.
- Taps in Passwords 27.3: ••• at the top right, Export Data to Another App, Select All, Continue, Continue, Life, Continue, Continue in “Life”.
- The simulator has no Picture in Picture: a floating guide can only be checked on a real iPhone.

## Approach

1. **Parse** (Kit `MacLink/LoginImport.swift`, Android `signin/LoginImport.kt`): one shared validator for a row (https, no credentials in the address, bounded fields, dedupe, 2,000 limit), used by the CSV and by the transfer. A transferred item gives one login for each distinct https address in its scope. Only passwords are read. Passkeys, codes, notes and cards are counted as left behind and never kept. An address with no scheme counts as https. An item with only Android app addresses, no address or no password is left behind. Several passwords in one item each count. Unknown kinds are skipped. Android refuses a transfer over 16 MiB or one that is not valid JSON, saying so. A password's own characters are never trimmed.
2. **iPhone extension** `LifeLoginImport` (`.login-import`): the two exchange keys, the entitlement and nothing else. It offers no password: any AutoFill call is cancelled at once. It has no app group, no Keychain group and no network code.
3. **iPhone receive** (`RootView`): one `onContinueUserActivity`, token read once, `importCredentials`, parsed off the main actor, then the existing review sheet. Works cold, warm, in setup and outside it. A failure says so. Nothing is written before Save.
4. **Source choice**: setup's page lists Apple Passwords, 1Password, Chrome and Another app, with real logos. A tap opens a guide with numbered steps for that app. Settings → Saved logins → Import logins opens the same choice. "Use a file" sits at the foot of each guide with how to get the file.
5. **Android**: the main button opens the system's list. If no app can send logins, Life says so and shows the file steps. Same review.
6. **Review**: logins from a transfer start selected, because he picked them in the source seconds ago. A file still starts with none. Only a file's result asks him to delete the file.
7. **Mac app**: no extension in this change, the logins stay on the iPhone by design. Import there shows the file steps for each source.
8. **Signing**: register `.login-import` in App Store Connect and add the capability to it and to the app id before merging, since the release job makes profiles by itself but never adds capabilities. Add the target to the OTA list and to each exact list in the gates (destinations, versions, toolchain, TestFlight bundles). A new target already invalidates the cached profiles (`ensureAdHocSigning` needs every target cached).
9. SECURITY.md, user docs and the old plan's D04 line say what is true.

## Owner, 30 December 2026

Starting in Passwords is fine if every tap is spoon-fed, with a button that opens Passwords. He picks the guide from [three proposals](../docs/design/2026-12-30-login-import/index.html) before any screen is built.

He picked **C**, the guide that floats over Passwords. Where iOS can't float it, the same film stays in Life.

Duplicates, his words: "Let's make sure we cater for duplicates", then "We should just think of something that works for everybody [...] Duplicates are actually fine". So nothing asks him: for one site and account the password changed last wins, in one transfer and against what Life holds. With a date missing, the one held stays. A saved login keeps its password's date (Keychain comment, Android `changedAt`).

## Not doing

Filling passwords in other apps, importing passkeys or codes, syncing with the source, moving anything to the computer.

## What would show it is wrong

- Kit and Android tests: a transfer with two addresses, http, credentials in the address, a passkey only item, an empty password, duplicates, over the limit, and no password text in any description.
- A build whose signed app and extension carry the entitlement and the keys, checked in the built bundle.
- Pictures of each changed screen on the simulator with made-up logins, dark, light and large text.
- On the owner's iPhone: Life appears in Passwords' list and the logins arrive. Not provable before release.

## Milestones

- [x] Parsers · L01
- [x] iPhone extension and receive · L02
- [x] Source choice and guides · L03
- [x] Android transfer · L04
- [ ] Signing, docs, review, landing · L05
- [ ] Real iPhone proof · L06
