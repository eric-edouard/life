# Unlock from iPhone: can it ever be good?

23 Dec 2026. For the owner's decision. Nothing here is built or installed. Replaces Part 4 of
`2026-12-21-your-host-and-your-data.md` once he picks.

**Recommendation: retire the lock-screen plug-in.** It opens the screen without his password, and macOS then goes on to
open his keychain with an empty one. If he still wants to unlock from his phone, let the phone supply his real password
(option B). If a password through Life is too much, offer no remote unlock.

## What a pass without the password does

Proven = seen in a test, a log or Apple's source. Reported = others' logs, with Codex's plug-in, which works like ours.

| | What happens | How sure |
|---|---|---|
| **Login keychain** | macOS calls its unlock with an empty password. The keychain was open just before and locked just after, three times on one Mac; apps then lost their sign-ins. | Reported ([#40226](https://github.com/openai/codex/issues/40226), [#35553](https://github.com/openai/codex/issues/35553)) |
| | Once, the keychain was re-keyed and its new key could not be saved. | Reported, once (#40226) |
| | Our VM test of 18 Dec still read a keychain item afterwards. That proves little: in Apple's published code, a keychain that is already open accepts any password. | Proven; the reports show newer macOS does more |
| **Data-protection keybag** (the newer keychain and protected files) | It stays locked behind an open desktop (`KeyBagUnlock … err:-3`). | Reported. Expected too: opening it takes the password, a fingerprint or a paired card |
| **Next normal unlock** | His password still opens the screen with our rule in place. | Proven on a real Mac, 23 Dec |
| | After a bad pass, a typed password healed it on one Mac; others needed a restart. Touch ID did not heal it. | Reported |
| **Would ours do it?** | Likely: same right, same empty password, and the real Mac logs the same "Keybag is locked" line that comes before the failures. It has never completed an unlock there. | Inferred |

**A VM can show** whether macOS calls the keychain unlock after ours, its result, whether the keychain file changes, and
whether the next password works. **It can't show** the keybag: our VM has no Secure Enclave. A pass there would not clear
this. Only a spare Mac with FileVault on would.

## Options

| | For him | Risk | Work |
|---|---|---|---|
| **A. Keep the plug-in**, submit the field safely (this PR) | One Face ID | May lock or damage his keychain. A root helper and a changed sign-in rule stay | Needs a spare Mac first |
| **B. The phone keeps his password** | One Face ID; password typed once at setup | His password passes through Life on the Mac | Small; deletes far more than it adds |
| **C. He fills it each time** | A password field on the phone, filled by his password app | As B on the Mac, but Life stores nothing | Smaller than B |
| **D. Apple's Screen Sharing** from a phone app | Another app and network setup; clumsy | None through Life; opens a remote login. Reports on the lock screen are mixed | None |
| **E. Phone as a smart card** | One Face ID or PIN | Apple's own route without the password, and it does open keychain and keybag. Unknown whether a phone can act as the card at the lock screen | Large |
| **F. No remote unlock** | Unlock at the Mac | None | Deletion only |

Another plug-in that hands macOS the password is worse than B: it needs the password and the plug-in.

## Option B, checked

**How:** the password sits in the phone's Keychain, this device only, behind the current Face ID. On his tap it goes over
the Mac link. Life checks the screen is locked and an empty password field has the focus, fills it, submits once and forgets it.

- **Reaching the lock screen:** a password typed from the user's own session unlocked the VM (18 Dec). On the real Mac,
  a key sent under Life.app's permission reached the lock screen (23 Dec), from the root helper. Not yet tested:
  Life without root on a real Mac.
- **Permission:** Accessibility for Life.app, which See my computer already uses. No admin prompt.
- **Keyboard:** Life sends characters, not keys, so AZERTY and dead keys should not matter. Proven only for plain letters
  on a US layout; accents need a test. Setting the field's text directly would avoid keys altogether, if macOS allows it.
- **On the way:** the Mac link is encrypted end to end, so the relay sees no content. The route must refuse the web
  address and tunnel, as See my computer does.
- **In Life:** it is briefly in the server's memory. Keep it as bytes, hand it to the typing helper on stdin, wipe both,
  never log it. Error reports carry only a category. JavaScript can't promise that every copy is wiped.
- **An agent running as him:** this is the real cost. It can't ask for the password, and macOS protects Life's memory from
  other apps. But Life.app is writable by him, so a hostile agent could replace it and catch the password at the next
  unlock. The password also gives admin rights and FileVault. Today an agent would have to trick him with a fake prompt;
  here it would only have to wait.
- **A lost phone:** useless without his face. Unlike today's key, a leaked password works until he changes it.
- **Wrong or changed password:** one try, then the phone forgets it and asks again. Apple adds waits from about the
  fourth wrong try and doesn't count repeats of the same one.
- **If it can't be sure:** help view open, words half typed, screen already unlocked: it types nothing and says so.
  A password must never land in another app.
- **After a restart:** neither works. FileVault needs him at the Mac.

**Deleted:** the plug-in, root helper, sign-in rule, sudo rule, trusted key, challenge, number to compare, admin prompt
and repair check. The Face ID prompt, the card that asks him to unlock and the owner log stay.

**To prove before building the rest:** on a VM, fill and submit with "?" showing, help open, display asleep, field hidden,
an accented password and a wrong one, counting failed tries. Then once on his Mac, with him there.

**It reverses "no password ever leaves the Mac or reaches Life", so it needs his yes.**

## Taking today's install out

1. On the phone, turn Unlock from iPhone off. Life refuses unlocks from that moment, and his password works as before.
2. At the Mac, approve one admin prompt (`bun life settings unlock remove`). It takes our rule out first, checks it is
   gone, then deletes the plug-in, helper, sudo rule and trusted key. Other apps' rules and Apple's stay as they are.
3. Check: `security authorizationdb read system.login.screensaver` no longer names `app.life.unlock`.

Never delete the plug-in by hand: with our rule left behind, an empty password would open the Mac.

Codex's Locked Use installs a plug-in of the same kind, so the reports above apply to it directly. Turning it off is his choice.

Sources: [Apple's keychain code](https://github.com/apple-oss-distributions/Security)
(`StorageManager.cpp`, `kcdatabase.cpp`), [keybags](https://support.apple.com/guide/security/sec6483d5760/web),
[password attempts](https://support.apple.com/guide/security/sec20230a10d/web),
[smart cards](https://support.apple.com/guide/deployment/depc705651a9/web),
Codex issues [#60687](https://github.com/openai/codex/issues/60687) and [#40168](https://github.com/openai/codex/issues/40168) (weaker evidence).
