# Unlock from iPhone: the phone keeps the password [IMPLEMENTING]

Created: 2026-12-23. Updated: 2026-12-24 (building). Branches: `t3/unlock-remove-old`, then `t3/unlock-password`. PRs: #4932 (this plan and its proof, carried into the build). Part of #4659.
Replaces Part 4 of `2026-12-21-your-host-and-your-data.md`. Strict. Cleared to build by independent review on 24 Dec 2026.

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
3. The server passes the sealed bytes to the waiting helper. The helper checks again, opens them, clears and fills the
   field, checks again, submits once, says how it ended and exits.

So Life's server never holds the password, only bytes it can't open. JavaScript can't promise to wipe a string; here it
has none to wipe. The sealing is Apple's own (`HPKE` in CryptoKit, iOS 17, macOS 14), about ten lines on each side.

## Decisions

### 1. The phone

- **Where:** one Keychain item, `WhenPasscodeSetThisDeviceOnly` with `biometryCurrentSet`, not synchronizable. It is never in
  iCloud, a backup or a new phone. Face ID only, no passcode instead. Enrolling Face ID again makes it unreadable; the
  phone then asks for the password again. Every read uses a fresh `LAContext` with no reuse time.
- **Shared:** it is the Vault's `MacPassword`, the one item "Run once" also reads (24 Dec 2026). Unlock keeps the password
  as typed; "Run once" keeps it once macOS accepted it. Either forgetting it forgets it for both.
- **Bound to one computer:** the item on the phone is named by that Mac's link id. One sweep, once the pairing has loaded and
  whenever it changes (never before: it would delete a good password), deletes any item not named by the current one. That covers unpairing, another computer, and deleting and reinstalling the app. It also deletes the old signing keys.
- **Typed once** in a `SecureField` in Unlock's sheet, which shows dots and refuses other
  keyboards. His password app may fill it; iOS must not offer to save it, which a simulator check shows. It lives in that view's state only, emptied on Save, on closing and when the app leaves the
  front. Never `SceneStorage`, a log, a preview, the pasteboard or a `PhoneReport`. Kit's type for it has a
  redacted description, and a test prints it.
- **Forgotten:** when the switch goes off (here or read as off), by the sweep, and after a try macOS **counted as failed**.
  Somebody typing at the Mac or a dropped key can raise that count too; the cost is typing it again. A slow unlock, a lost
  answer or a refusal keeps it.

### 2. On the way

- **Mac link only, checked on both sides.** The server asks `isHisPhone` and `isOverMacLink` before it reads a body, as See my
  computer does. The phone calls through `MacLinkDialer` directly, which has no other way out: without a link it
  sends nothing. The relay carries only what is encrypted between the two devices.
- **One computer, one unlock.** The key pair exists only in the helper's memory, for one try. Sealed bytes are useless to a second
  helper, a second Mac or a later replay. A hijacked server could swap in its own key: section 7 says so.
- **Length hidden:** padded to 256 bytes before sealing. A password over 255 bytes is refused when he saves it.
- One try at a time. Until the sealed bytes are sent, the server ends a try by closing the helper's stdin: on a new start,
  or after 60 seconds. **Once they are sent it can't**: a new start is answered "busy", and the helper's own limit ends it.

### 3. On the Mac

- **Straight into the lock screen's own field** (`AXUIElementSetAttributeValue`, then Return sent to `loginwindow`'s
  process alone: in the VM `AXConfirm` reports success, drops the focus and submits nothing). Layout, accents and Caps
  Lock play no part, and it is given to one element of `loginwindow`, not to whatever is in front. Key events were
  tried as a second way and are not shipped.
- **Checked before start, before filling and before submitting:** this user's own session is on screen and locked; the
  focus is on `UserPasswordTextField`, a secure text field, not disabled, of
  `/System/Library/CoreServices/loginwindow.app`; it is the only secure field in the lock window; and before submitting it
  is the same element that was filled. Being in the window matters: behind the screen saver or with the display off
  `loginwindow` still names its old, unseen field as focused. While locked macOS 27.3 refuses the system-wide focus
  question, so `loginwindow` is asked for its own. It must have been there half a second, because macOS empties it just
  after showing it.
- **Counted, never read.** The field reads back masked, one mask per UTF-16 unit. After the write and again just before
  Return it must hold exactly the password's length, else it is cleared and the try ends as not typed, with no Return: an
  empty Return opens the lock screen's "Reset Password" note. A clear counts only when the field then reads empty. **Words
  somebody left half typed there are erased.** A key pressed at the Mac in that same instant can spoil the one try.
- **A wrong try keeps its words.** For about 2 seconds the field is disabled: it accepts a clear and ignores it, and then
  keeps the text. The helper rewrites until it reads empty.
- **One limit for every Accessibility call** (1 second, set once on the system-wide element).
- **Accessibility is the only grant.** It carries posting the Return (seen in the VM with no `PostEvent` grant).
  `CGPreflightPostEventAccess()` is asked before Face ID, and refuses when posting is denied.
- **Its own hard limit: 30 seconds** from the password's arrival. It clears the field and exits whatever has stalled, and
  the phone shows "No clear answer". If clearing stalls as well, the system ends it 3 seconds later.
- **Never left filled.** Every exit that is still locked clears the field, SIGTERM, SIGINT and SIGHUP included, and nothing
  can be entered after that last clear. **What remains,** both leaving the password where Return would open the Mac:
  - A SIGKILL between filling and submitting: an instant.
  - A field that stays unclearable. The helper says so with its own word, `not-cleared`.
- **Showing the field:** declared user activity, then Shift alone, when asked and again when the password arrives (the
  lock screen turns its display off about 5 seconds after locking). Never Return, never a letter. From the password's
  arrival the helper also holds the display awake: the lock screen turns it off, emptying the field, about 30 seconds
  after the last key. Shift was only seen
  working in a VM; a Mac with Touch ID or an Apple Watch hides the field differently. If it doesn't show, the phone says
  so and nothing is entered.
- **Once.** One fill, one submit, no retry anywhere. Then one of three answers within 10 seconds:
  - **unlocked:** his own session is on screen and open. Another user, the login window or a list that can't be read isn't that.
  - **wrong:** still locked, and macOS' own count of failed tries (`failedLoginCount`, readable without root) rose. If the
    VM shows the lock screen doesn't raise it, the build stops and this plan comes back.
  - **unknown:** still locked and the count didn't move. The password stays, nothing is sent again, and the phone reads
    the lock again. A lost answer is treated the same.
- **In memory only:** sealed bytes on stdin, the opened bytes wiped, no core dump, exit right after. Nothing in argv, env,
  a file, a log or an error: the helper prints one word from a fixed list. macOS has its own log line that prints what
  the field is set to; a way that puts any of the password there is ruled out (case `log`). macOS needs a string to fill the field;
  that copy can't be wiped and goes with the process. The hardened runtime,
  with no debug entitlement, keeps other programs in his account out of its memory.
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
  right. We don't use it here: it sends the password once more and
  adds a second path that takes it. A typo costs one failed try and typing it again on the phone.
- **The catch is said under More info**, on the setup sheet and on the manage page, not in the steps (the owner, 23 Dec 2026):
  "One catch: a harmful program already on your computer could see it too."
- **"Not tried yet"** shows beside Unlock until the first success. The phone keeps that mark; a newly typed password clears it.
- **What a wrong try costs:** Apple lists a wait of 1 minute from the 4th wrong try, and says those limits aren't enforced
  once he has logged in since the Mac started ([Apple](https://support.apple.com/guide/security/sec20230a10d/web)). A
  managed Mac may be stricter. The phone never repeats a wrong password.

### 6. Deletion

**Goes at once:** the plug-in and its build, the root helper and its rules, the install script, the added right, the sudo rule, the
challenge and grant, the phone's signing keys, the trusted key, the number, `POST /unlock/key`, `/unlock/challenge`, `/unlock/grant`.

**Stays while a Mac may still have it.** Releases 0.15 to 0.18 could install it, so pilots may have it, not only the owner:

- `removeScriptOf`, now needing neither the installed helper nor one from the app: Our rule leaves first and is read back gone, then the files go. It
  never loosens or changes a rule Life didn't write (the #5303 review, 24 Dec 2026): every `app.life.unlock` leaves the
  list; with nothing left, Apple's password rule alone, without `k-of-n`; one rule left stays as it is, `k-of-n`
  dropped; two or more keep their rules, order and `k-of-n` as found; Apple's rule is never added beside another; an
  unchanged right is not written. Where others stay and it isn't Apple's rule with `k-of-n 1`, it finishes and says
  "Another app’s or your organization’s lock screen rules were left as they were." A changed right is read back whole
  before any file goes: one that reads back wrong is put back, that is read back against the copy taken before (if it
  differs, the urgent alert), and nothing is deleted. macOS 27.3 itself drops our rule from the right when its
  definition is removed.
- What finds an old install, and its one row in Computer setup ("Remove", one admin prompt).
- The watcher's repair, which calls the helper **already installed** there, until our rule is gone.
- **Our rule without its plug-in or helper, or with a repair that failed, is urgent, never a quiet row:** the lock screen may let an
  empty password in. Today the repair returns early when the helper is missing (`repairUnlockIfNeeded`). It must
  instead notify him at once and put "Remove" first in what needs him, on the phone and the Mac.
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

1. **VM proof** (section 10), its result reviewed. Neither way passes, or a required case skips: we stop.
2. **PR 1:** the deletion and the removal that stands alone. Unlock still reads Paused.
3. **PR 2:** helper, routes, phone, docs; takes `UNLOCK_PAUSED` away. Its own strict review.
4. The owner's Mac: Remove, one admin prompt. Then one real unlock with them there.

**Tests that would catch a wrong result:** each caller class on both routes (his phone over the link; his phone over the web
address; an agent; the main session; a connected app); a sealed password opened by a second key, twice, or
for another Mac fails; the helper's decision over every state in section 3 and each word it can say; a new start and
SIGTERM while filling; a helper that stalls ends at its limit and frees the next try; closing its stdin ends it; each of the phone's reasons to forget, and that unknown isn't one; no
password in the server's memory path (`/unlock/finish` accepts only sealed bytes of one fixed size).

## 9. Outcomes and their screens

The drawing: panel "Unlock from iPhone" in `docs/design/2026-12-23-settings-depth/`. **Approved in full by the
owner, 23 Dec 2026.** That approves the screens, not the build: no product code until the proof passes and its result is reviewed.

| What happened | Password | Screen |
|---|---|---|
| Unlocked; over 3 seconds, or "busy" | kept | "Unlocked"; "Still unlocking…" |
| macOS counted a failed try | forgotten | "That password didn’t work" |
| Unknown; the answer was lost; the time limit; macOS refused the words; the field changed or the helper was ended midway | kept | "No clear answer" |
| The clear was refused | kept | "Your password may still be typed there", then [Try again] |
| Already open | kept | "Already unlocked" |
| No field shown | kept | "No password field there" |
| Another user, or the login window | kept | "Another user is on the screen" |
| Field disabled by a wait | kept | "Too many wrong tries" |
| The Mac doesn't answer **before** the sealed bytes are sent | kept | "Can’t reach your computer", then "See what to check", which names the restart |
| Face ID changed; no Face ID; switch off | gone; none; forgotten | "Face ID changed"; "Needs Face ID"; "Tap to turn on" |
| Face ID cancelled | kept | back to the button |
| Set, never proven | kept | "Not tried yet" |
| Over 255 bytes | not saved | "Too long to keep here." |
| Accessibility missing | kept | "Let Life type there" |
| Old Unlock installed; our rule without its files | kept | "Remove the old Unlock first"; the alert "Your computer could open without a password" |

**A refused clear is a red card with no way to put it off** (the owner, 23 Dec 2026). It stays on screen until a try reports the field cleared, or the computer reads open. A try that never reached
the computer doesn't remove it, nor does closing the app. Try again clears the field before it types anything; if that is
refused too, nothing is typed and the card stays.

## 10. Proof, run and passed (24 Dec 2026)

Scripts and outputs were in `2026-12-23-unlock-proof/`, deleted by PR 2 (in git history). The probe's run passed every
required case on a macOS 27.3 VM with SIP off, and so did PR 2's run (24 Dec 2026) with the shipped `life-unlock` doing
each unlock, sealed to as the phone seals. The four cases that act between fill and submit ran its own `UnlockRun` and
`MacLockScreen` with a hold there, which the product has no way to ask for. `waiting` skipped in both: no wait after six
wrong tries. The cases refuse to run outside a VM.

**macOS 27.3** (the owner has 27.2.1). It stops unless the version is 27, and unless the locked VM asks for its password,
which the image has switched off. The login keychain is locked before each unlock and must be open after it: macOS
leaves it open behind a locked screen, so "open" alone would prove nothing.

**The helper ships only with PASS on every case marked ✓, `removal` included. A SKIP there stops the build**, like a FAIL.
"Locked" is read from `ioreg`, not from the probe.

| Must hold | Case |
|---|---|
| ✓ Unlocks from a normal process | `plain`, `long` |
| ✓ The one secure field, by its name | `field` |
| ✓ Face ID takes 20 seconds, also with the display put to sleep meanwhile | `faceid-wait`, `faceid-asleep` |
| ✓ Field emptied before Return: no Return, no "Reset Password" note; the control: an empty Return does open it | `emptied-before-return`, `empty-return` |
| ✓ Accessibility with no `PostEvent` grant is enough; posting denied is refused before the password | `accessibility-only`, `post-denied` |
| ✓ "?" showing; its note open; the focus on something else | `question-mark`, `help-open`, `other-focus` |
| ✓ Display asleep; field not shown yet | `display-asleep`, `field-hidden` |
| ✓ Accents; AZERTY; Caps Lock | `accents`, `azerty`, `caps-lock` |
| ✓ Wrong: stays locked, the count rises by exactly one, the field is left empty | `wrong` |
| ✓ Stalled after filling: ends itself in 30 seconds, field cleared | `stuck` |
| ✓ Stdin closed before the password: ends, nothing entered | `stdin-closed` |
| ✓ Half typed: erased, then unlocked | `half-typed` |
| ✓ Helper ended between fill and submit, then Return: still locked | `ended-midway` |
| ✓ The password, its start, or any value set, nowhere in macOS' logs, around a wrong and a right try | `log` |
| ✓ Unlocked by hand before filling, or between fill and submit: nothing lands in the open document | `by-hand-halfway`, `by-hand-filled`, `not-locked` |
| ✓ Old install removed, run as Life runs it; after each repaired right the password alone opens the Mac and an empty one is refused | `removal`, `opens` |
| Named when the VM can show them, else covered by the helper's own tests | `waiting` (skipped: no wait after six wrong tries), `other-user` (passed) |

`by-hand-filled` is also the control for `ended-midway` and `stuck`: Return on a filled field must unlock, or "still locked"
after them would prove nothing.

**The "?"** toggles the "Reset Password" note (`ResetUsingRecoveryButton`) above the same password field: the field keeps
the focus and stays the only secure one, so the helper fills it with the note open. The lock screen showed no second
secure field, so that refusal is untried. An empty Return opens the same note once a hint is set up.

**Disk:** 40.5 GB for the image at most, plus what a fresh VM writes (about 5 GB). The Mac keeps 30 GB free on top, so it
wants 71 GiB (33 with the image kept) and gives up, deleting everything, below 28. **Time:** about 12 minutes with the
image there.

**Without the disk:** GitHub's hosted `xcode-27` machine is a throwaway macOS 27.0.1, so the same cases could run there. Nobody
has shown that its screen locks and asks for a password; a first step must prove that, or it stops.

**A VM can't show**, so it is left for the real try: Touch ID or an Apple Watch hiding the field or unlocking at the same
moment, SIP and FileVault on, Accessibility through Life.app (the VM's was written into its database), the newer keychain
and protected files (no Secure Enclave in the VM, and "require password immediately" couldn't be set), the display's
timers on a real screen, the lid and a second display, a wait after wrong tries, and the "?" as the owner's Mac draws it.

**The real try, with the owner there, their work saved:** lock, Unlock from the phone, then check that Mail and Safari are
still signed in and a restart asks nothing unusual. If it doesn't unlock, they type their password. No second try that day without a cause found.
Codex's own plug-in stays first in their unlock order and has keychain reports of its own, so a keychain fault then may not be Life's.

## What we know, and how well

- **Seen in the 27.3 VM:** section 3 and section 10.
- **Not seen:** what "A VM can't show" lists, and macOS 27.2.1 (the owner's).

Sources: [biometryCurrentSet](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/biometrycurrentset),
[HPKE](https://developer.apple.com/documentation/cryptokit/hpke),
[Setting a field's value](https://developer.apple.com/documentation/applicationservices/1460434-axuielementsetattributevalue),
[Winlogon's secure desktop](https://learn.microsoft.com/en-us/windows/win32/secauthn/winlogon-states),
[credential providers](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/credential-provider/).

## Milestones

- [x] Plan review · U01
- [x] VM proof · U02
- [x] Old install deleted, removal stands alone · U03 (#5303)
- [ ] The phone unlocks with the password · U04 (in review)
- [ ] The owner's Mac clean, one real unlock · U05
