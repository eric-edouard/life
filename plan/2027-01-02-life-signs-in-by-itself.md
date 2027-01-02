# Life signs in by itself [DRAFTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/life-signs-in-by-itself
Depends on: #7070 (Vault lifecycle and sign-in hardening, same files)
Work-Outcome: With the computer locked and the owner away, a task that needs a signed-in website finishes with no tap when a saved login matches, and with one tap on the phone when the site wants a second factor.

## Objective

The owner, 2 January 2027: Life should have access to all of the owner's passwords and sign in to anything without the owner using the computer. The computer is the host. The phone app is the whole interface.

This is the separate decision for unattended password use that `2026-12-30-life-browser.md` left open. It replaces "only on the owner's own sign-in or tap" for saved logins. It does not change payments, CAPTCHAs, sends or approvals.

## What exists

- `fetchOnePasswordLogin` reads one login from the connected 1Password vault and `signInOnCard` types it on its exact origin. No agent sees it. Today `POST /sign-in/1password` needs the owner's tap.
- Kept sign-ins hold one origin and account per profile.
- Your Vault keeps logins on the phone. The computer stores ciphertext it cannot open.
- Google refuses Life's browser, and regular Chrome with a blank profile, at the address step. The owner's connected Chrome was not refused, with the Mac locked. Tried with a made-up address only.

## Decisions

1. **One switch, off until the owner turns it on:** "Sign in without asking". It covers the logins Life can open on the computer. Turning it on says what it exposes. Turning it off stops new sign-ins at once.
2. **The card stays the one path.** A worker asks the same `signin` card. With the switch on and exactly one login matching the exact origin (and the card's account, when named), Life signs in and answers it, recorded as done under the switch, not as the owner's answer. None or several matches: the card waits for the owner as today.
3. **No second try.** A refused password, lockout or unknown page leaves the card for the owner. A task the owner declined stays declined.
4. **Who can trigger it:** only work whose turn already has full power. Never a turn a stranger's words alone started.
5. **Second factors stay on the phone:** a code or provider prompt goes to the same card. Storing both factors on the computer needs its own yes.
6. **Passwords reach the computer in two steps.** First the 1Password connection, which exists. Then Your Vault: the phone hands the computer a key that opens the synced logins, never payment cards. This second step is what makes it work for a person with no 1Password.
7. **Google uses the owner's own browser.** Prove one real sign-in there before building anything. A person with no such browser has no Google website route yet. Mail, calendar and tasks keep using Google's own sign-in, already done from the phone.

## What it exposes

Any program running as the owner's user on that computer, agents with full access included, could open every login Life can open. The account boundary is the owner's ruling of 30 December 2026, confirmed 2 January 2027. Mail and bank logins are the serious ones. The switch's page must say so.

## Checks

- Switch off: every refusal and tap works as now.
- Switch on, one match: signs in on a locked computer with no tap. Two matches, none, wrong account, wrong origin, redirected origin: waits for the owner.
- Turn started by a stranger, read-only turn, declined task, closed card, disconnected 1Password mid-sign-in, switch turned off mid-sign-in: refused, browser closed.
- Wrong password: one attempt. Code asked: one card on the phone.
- The password appears in no log, card, model input or process argument.
- A real task, end to end, on the owner's Mac while it is locked.

## Milestones

- [ ] Review · L01 independent plan review passes
- [ ] Google · L02 one real account added in the connected browser from the phone
- [ ] Server · L03 the switch and the automatic answer, 1Password logins, after #7070 lands
- [ ] Apps · L04 the switch on iPhone, Mac and Android, with `docs/SECURITY.md`, `acts-and-sends.md` and the help page
- [ ] Vault · L05 the computer opens synced logins under the same switch
- [ ] Live · L06 a locked-computer task on the installed version, then independent verification
