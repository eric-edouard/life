# Unlock your Mac from Life

Open design, 17 Dec 2026. The owner approved Life installing its own unlock plug-in and asked for the smallest version. Nothing is built or installed. [Screens](index.html).

## What it is

One agent tool, `ask_owner_to_unlock_mac({ why })`. It shows the owner one card. Face ID unlocks the Mac and the agent carries on.

- The tool's description says what it does: the Mac is locked and that stops the work, so ask the owner to unlock it. The agent decides when that is true. No list of cases, no detection of computer or browser use.
- It answers with what happened: unlocked (read from the lock state), still locked, or declined.
- It follows the path other cards take: the assignment waits, and the answer wakes it.
- The Mac locks later by its own macOS settings. Life adds no timer, relock choice or touch detection.
- If the Mac can't be reached, the app's existing "Your computer isn't answering" says so.
- Setup is one switch in Life on the Mac, approved once in macOS's own dialog. While it is off, the tool isn't offered.

## How it unlocks

Face ID signs a one-time permission on the phone. Life's small macOS authorization plug-in checks it and lets the lock screen open. Life never sees the Mac password.

- The key stays in the phone's Secure Enclave. The Mac's copy of the public half can only be changed by an administrator.
- The permission covers this Mac and a fresh challenge, expires quickly and works once. Life's server and agents can carry it, never make one.
- Apple's password rule runs first and ours second, so a crash or hang in ours can never block the password (proved in a VM, see below).
- The plug-in file goes in before the rule and comes out after it. If the rule is left without its file, macOS lets an empty password through, so Life checks both every time it starts. Turning the switch off removes them and keeps other apps' rules.

It is Life's own and needs no other app. Codex only showed that the approach exists. TailRemote types the password instead; it is AGPL, so copy nothing.

It covers a locked Mac that is awake. It can't reach a sleeping Mac, or one restarted with FileVault on.

## Proof so far (18 Dec 2026)

In a throwaway macOS 27.3 VM (results in `~/Work/oss/life-unlock-proof/README.md` on the Mac, outside the repo): a signed grant unlocks with no password, and key presses from the owner's own session are enough to trigger it. Replays, expired grants, a wrong key and unsafe files all stay locked. The password still works, and the login keychain still reads. With our rule first, a crash refused the right password. With Apple's rule first, it no longer can.

## Build order

1. Done: the VM proof above.
2. The same on the owner's Mac, with the owner there: the keychain still reads after an unlock. A [Codex report](https://github.com/openai/codex/issues/35553) suspects this can break. If it does, stop and go back to the owner.
3. The tool, the card and the switch, with the approved rule in `SECURITY.md`.

## Build notes for whoever builds it (21 Dec 2026)

Handed to the Host Power and Device Settings thread. Learned while planning, not yet tested:

- The proof VM (tart `unlock-proof`, macOS 27.3) is gone: `~/.tart/vms` and its cache were emptied on 19 Dec. Recreate it with `tart clone ghcr.io/cirruslabs/macos-tahoe-base:latest unlock-proof` (or the macOS 27 image), about 25 GB, then copy `~/Work/oss/life-unlock-proof/build` in with `tart exec`.
- Mark the mechanism `privileged` (`LifeUnlock:allow,privileged`) so it runs as root in authorizationhost: it must unlink the root-owned challenge. Recheck in the VM which form the passing proof run used.
- `system.login.screensaver` needs `k-of-n` = 1. Keep the original value and restore it on removal.
- Nothing in Life yet runs anything as root. A root helper must live in a root-owned place (`/Library/PrivilegedHelperTools/`), never inside `/Applications/Life.app`, which the owner can write: a sudoers rule pointing into the app bundle is a root escalation. The plug-in bundle is copied to `/Library/Security/SecurityAgentPlugins/` the same way.
- Agents run as the owner with a shell. If sudoers lets the owner's account enroll any phone key, an agent can enroll its own key and unlock without asking. Suggested rule: the root helper accepts a first key only once per admin install, and a replacement only when signed by the current key. Disabling is always allowed. A lost phone means rerunning the admin install on the Mac.
- Who presses the keys: the proof posted them from the session user inside a SIP-off VM. On a real Mac, posting CGEvents may need Accessibility (TCC) for the posting process. Try `sudo -n <helper> press` as root first; if that's refused, Life.app needs Accessibility. Only the real-Mac test settles it.
- The lock state is readable without root: `ioreg -n Root -d1 -a`, `IOConsoleUsers[].CGSSessionScreenIsLocked`.
- Phone-only endpoints already exist as a pattern: `isHisPhone` in `apps/server/src/host/http/sign-in-routes.ts`. Use it for challenge and grant.
- The phone key: P-256 in the Secure Enclave with `.biometryCurrentSet`. A new Face ID enrollment invalidates it, so the card must say "turn it on again".
- Unlocking is a new act. The "Life acts in one place" invariant in `AGENTS.md`, `.claude/rules/acts-and-sends.md` and `SECURITY.md` must name it, with the owner's yes.
