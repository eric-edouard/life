# Unlock from iPhone: the phone keeps the password [REVIEWING]

Created: 2026-12-23. Updated: 2026-12-23. Branch: `t3/unlock-submit`. PRs: #4932 (this plan). Part of #4659.
Replaces Part 4 of `2026-12-21-your-host-and-your-data.md`. Strict. No product code before an independent review clears it.

**Goal:** one Face ID on his iPhone unlocks his locked Mac as if he had typed his password there, so his keychain opens
too, and nothing of Life's stays in macOS' sign-in.

**His choice, 23 Dec 2026 ("yes !"):** the iPhone keeps his Mac password behind Face ID and Life enters it. He was told the
catch: someone who takes over the Mac could catch the password. This reverses "no password ever reaches Life".

**Why the plug-in goes:** it opened the screen without the password, so macOS then tried to open his keychain with an
empty one. Others report keychains left locked or re-keyed that way ([#40226](https://github.com/openai/codex/issues/40226),
[#35553](https://github.com/openai/codex/issues/35553)). His first real try (23 Dec) opened the "?" help instead. The other
options are in this file's history (0661fd99d0).

## How one unlock goes

1. He taps Unlock. The phone calls `POST /unlock/start`. The Mac starts one helper, `life-unlock`, which checks the lock
   screen, makes a key pair in memory and answers with its public key, or says why not. No Face ID is asked for nothing.
2. Face ID opens the password on the phone. The phone seals it to that key and calls `POST /unlock/finish`.
3. The server passes the sealed bytes to the waiting helper. The helper checks again, opens them, fills the field,
   checks again, submits once, says how it ended and exits.

So Life's server never holds the password, only bytes it can't open. JavaScript can't promise to wipe a string; here it
has none to wipe. The sealing is Apple's own (`HPKE` in CryptoKit, iOS 17, macOS 14), about ten lines on each side.

## Decisions

### 1. The phone

- **Where:** one Keychain item, `WhenPasscodeSetThisDeviceOnly` with `biometryCurrentSet`, not synchronizable. It is never in
  iCloud, a backup or a new phone. Face ID only, no passcode instead. Enrolling Face ID again makes it unreadable; the
  phone then asks for the password again. Every read uses a fresh `LAContext` with no reuse time.
- **Bound to one computer:** the item is named by that Mac's link id. One sweep, at launch and whenever the pairing changes,
  deletes any item not named by the current one. That covers unpairing, another computer, and deleting and reinstalling the app. It also deletes the old signing keys.
- **Typed once** in a `SecureField` in Unlock's sheet, which shows dots and refuses other
  keyboards. His password app may fill it; iOS must not offer to save it, which a simulator check shows. It lives in that view's state only, emptied on Save, on closing and when the app leaves the
  front. Never `SceneStorage`, a log, a preview, the pasteboard or a `PhoneReport`. Kit's type for it has a
  redacted description, and a test prints it.
- **Forgotten:** when the switch goes off (here or read as off), by the sweep, and after any submit that didn't end
  unlocked. If the answer is lost, the phone reads the lock again and keeps the password only if it reads unlocked. A
  refusal before anything was entered keeps it.

### 2. On the way

- **Mac link only, checked on both sides.** The server asks `isHisPhone` and `isOverMacLink` before it reads a body, as See my
  computer does. The phone calls through `MacLinkDialer` directly, which has no other way out: without a link it
  sends nothing. The relay carries only what is encrypted between the two devices.
- **One computer, one unlock.** The key pair exists only in the helper's memory, for one try of at most 60 seconds. Sealed bytes
  are useless to a second helper, a second Mac or a later replay. The Mac's link id is part of the seal.
- **Length hidden:** padded to 256 bytes before sealing. A password over 255 bytes is refused when he saves it.
- One try at a time: a new start ends the one before.

### 3. On the Mac

- **The password goes straight into the lock screen's own field** (`AXUIElementSetAttributeValue` on its value), not through keys.
  AZERTY, dead keys, accents and Caps Lock then play no part, and it can't land in another app: it is given to one
  element of `loginwindow`, not to whatever is in front. **There is no fallback to key presses.** If macOS refuses this,
  the build stops and this plan comes back for review.
- **Checked before start, before filling and before submitting:** the screen of this user's own session is locked; what has the
  focus belongs to `/System/Library/CoreServices/loginwindow.app`, is a secure text field and can be submitted
  (`AXConfirm`). It must be empty before filling and hold exactly the filled number of characters before submitting.
  Any doubt: empty the field if we filled it, submit nothing, tell the phone why.
- **Showing the field:** declared user activity, then Shift alone if that isn't enough. Never Return, never a letter.
- **Once.** One fill, one submit, no retry anywhere. The helper waits up to 10 seconds for the screen to read unlocked.
- **In memory only:** sealed bytes on stdin, the opened bytes wiped, no core dump, exit right after. Nothing in argv, env,
  a file, a log or an error: the helper prints one word from a fixed list. macOS needs a string to fill the field;
  that copy can't be wiped and goes with the process. The hardened runtime keeps other programs in his account out of its memory.
- **Not root.** `life-unlock` ships inside Life.app beside `life-screen` and uses the same Accessibility permission.

### 4. Who may ask

- Only his Face ID on the paired phone. The routes take the phone's token over the link; the main session, a
  registered agent, a connected app and the web address are refused. No tool, command or setting unlocks.
- `ask_owner_to_unlock_host` stays an ask: a card whose Unlock runs the same three steps on his phone, then answers.
- The Mac stores no password, key or hash. It stores the switch `host.unlockFromPhone` (off by default), which only makes
  `start` refuse, and one `owner-changes.jsonl` line per try: when and how it ended.

### 5. Setup

- Turn on Unlock, type the Mac's password, Save. No number, no admin prompt, nothing to do at the Mac unless
  Accessibility is missing (its existing step) or the old install is still there (section 6).
- **The first real unlock proves the password.** macOS can check one without unlocking (`ODRecordVerifyPassword`), free when
  right. We don't use it: a wrong one is still a wrong try as far as we know, it sends the password once
  more, and it adds a second path that takes it. A typo costs one failed try and typing it again on the phone.
- **What a wrong try costs:** Apple lists a wait of 1 minute from the 4th wrong try, and says those limits aren't enforced
  once he has logged in since the Mac started ([Apple](https://support.apple.com/guide/security/sec20230a10d/web)). A
  managed Mac may be stricter. That repeats of the same wrong password don't count is said for iPhone, not
  for the Mac. The VM's `verify` and `wrong-twice` count both.

### 6. Deletion

**Goes at once:** the plug-in and its build, the root helper and its rules, the install script, the added right, the sudo rule, the
challenge and grant, the phone's signing keys, the trusted key, the number, `POST /unlock/key`, `/unlock/challenge`, `/unlock/grant`.

**Stays while a Mac may still have it.** Releases 0.15 to 0.18 could install it, so pilots may have it, not only the owner:

- `removeScriptOf`, now needing neither the installed helper nor one from the app: the draft is
  `2026-12-23-unlock-proof/remove-old-install.sh`. Our rule leaves first and is read back gone, then the files go. It
  never writes a right with no rule left. Other apps' rules stay.
- What finds an old install, and its one row in Computer setup ("Remove", one admin prompt).
- The watcher's repair, which calls the helper **already installed** there: our rule without its plug-in lets an empty
  password in, so that is checked until the rule is gone.
- `start` refuses while any of it is left and says "Remove the old Unlock in Computer setup first."

These go once the owner's Mac reads clean and the oldest Life that updates directly to the current one is newer than the
release that ships this. Nobody deletes the plug-in by hand.

### 7. What the docs must say, in the same PRs

- **`SECURITY.md`:** a new secret. It is on his phone, behind his Face ID. It crosses the Mac for one unlock.
  > **What remains:** a program that takes over his Mac account can replace Life, or copy its link key, and
  > then catch the password the next time he unlocks from his phone. With it, it can use his keychain, act as an administrator and open the
  > disk after a restart, until he changes the password. Life can't prevent this. Not turning Unlock on does.
  > Agents run in his account, so this includes a hijacked agent.
- **`AGENTS.md`**, "Life acts in one place": "unlocking his Mac with the password his phone keeps, on his Face ID there,
  over the Mac link only (his yes of 23 Dec 2026)".
- **`acts-and-sends.md`:** the three steps, who is refused, one try, nothing stored.
- **What leaves the Mac:** nothing new. The password leaves the *phone*, for the Mac, through the listed relay when there
  is no direct path, unreadable to it. `what-leaves.test.ts` needs no new host; the relay's entry names this.
- `docs/product.md`, the glossary, the floorplan, and `docs/use/`: change the password on the Mac, type the new one on the phone.

### 8. Windows

**No.** Windows shows its lock screen on a separate secure desktop that programs in his session can't read or fill.
The supported way in is a credential provider: our code loaded into the sign-in screen, installed by an administrator.
That is the kind of code we are deleting here. The phone keeps saying "Only at the computer".

The Android app has no Unlock today and gets none here.

## Order

1. **VM proof** (section 9). Filling the field from a normal process must work, or we stop.
2. **PR 1:** the deletion and the removal that stands alone. Unlock still reads Paused.
3. **PR 2:** helper, routes, phone, docs; takes `UNLOCK_PAUSED` away. Its own strict review.
4. The owner's Mac: Remove, one admin prompt. Then one real unlock with them there.

**Tests that would catch a wrong result:** each caller class on both routes (his phone over the link; his phone over the web
address; an agent; the main session; a connected app); a sealed password opened by a second key, twice, or
for another Mac fails; the helper's decision over every state in section 3; each of the phone's reasons to forget; no
password in the server's memory path (`/unlock/finish` accepts only sealed bytes of one fixed size).

## 9. Proof, written and not run yet

Scripts: `2026-12-23-unlock-proof/` (deleted by PR 2). `host.sh up`, then a case by name. They refuse to run outside a VM.
SKIP means the case couldn't be set up and proves nothing. Each unlock also reads the login keychain after it.

| Must hold | Case |
|---|---|
| Unlocks, as a normal process, by filling the field | `plain`, `long` |
| "?" showing; its help open | `question-mark`, `help-open` |
| Display asleep; field not shown yet | `display-asleep`, `field-hidden` |
| Accents; AZERTY; Caps Lock | `accents`, `azerty`, `caps-lock` |
| Wrong password: stays locked, one failed try counted | `wrong` |
| Words half typed: nothing entered, his words untouched | `half-typed` |
| Unlocked by hand halfway: nothing lands in the open document | `by-hand-halfway`, `not-locked` |
| Old install removed from every state, others' rules kept | `removal` |
| Only measured: what checks and repeats cost | `verify`, `wrong-twice` |

**A VM can't show**, so it is left for the real try: Apple Watch unlocking at the same moment, SIP and FileVault on,
Accessibility through Life.app, the newer keychain and protected files (no Secure Enclave in the VM), and the "?" as the owner's Mac draws it.

**The real try, with the owner there, their work saved:** lock, Unlock from the phone, then check that Mail and Safari are
still signed in and a restart asks nothing unusual. If it doesn't unlock, they type their password. No second try that day without a cause found.

## What we know, and how well

- **Seen:** a password sent from the user's own session unlocked a VM (18 Dec), by keys. Shift shows the field there.
  `loginwindow` runs as the user on macOS 27.2.
- **Reported:** another app reads the lock screen's field from a normal process on macOS 26.3
  ([RecognizeMe](https://github.com/RyouDYFZ/RecognizeMe/issues/2)); it types keys.
- **Not known:** whether that field accepts a value set directly, and whether its length can be read back. Case `plain` answers both.

Sources: [biometryCurrentSet](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/biometrycurrentset),
[HPKE](https://developer.apple.com/documentation/cryptokit/hpke),
[Setting a field's value](https://developer.apple.com/documentation/applicationservices/1460434-axuielementsetattributevalue),
[Winlogon's secure desktop](https://learn.microsoft.com/en-us/windows/win32/secauthn/winlogon-states),
[credential providers](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/credential-provider/).

## Milestones

- [ ] Plan review · U01
- [ ] VM proof · U02
- [ ] Old install deleted, removal stands alone · U03
- [ ] The phone unlocks with the password · U04
- [ ] The owner's Mac clean, one real unlock · U05
