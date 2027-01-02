# Life signs in by itself [READY]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/life-signs-in-by-itself
Depends on: #7070 (Vault lifecycle and sign-in hardening, same files)
Work-Outcome: With the computer locked and the owner away, a task that needs a signed-in website is read with no tap when one saved login matches, and with one answer on the phone when the site wants a second factor.

## Objective

The owner, 2 January 2027: Life should have access to all of the owner's passwords and sign in to anything without the owner using the computer. The computer is the host. The phone app is the whole interface.

This is the separate decision for unattended password use that `2026-12-30-life-browser.md` left open. It replaces "only on the owner's own sign-in or tap" for saved logins. It does not change payments, CAPTCHAs, sends or approvals.

## What exists

- `fetchOnePasswordLogin` reads one login from the connected 1Password vault and `signInOnCard` types it on its exact origin. No agent sees it. Today `POST /sign-in/1password` needs the owner's tap.
- Kept sign-ins hold one origin and account per profile.
- Your Vault keeps logins on the phone. The computer stores ciphertext it cannot open.
- `withCardSignInLock`, `shouldAbort` and the 1Password connection generation already give one attempt per card and stop it on a disconnect.
- `sendCardOnStandingGrant` already acts without a tap, after checking what started the turn and what was steered into it.

## Scope

This plan is the first piece: **reading** a site with a login from the connected 1Password vault. Two pieces get their own plans:

- **Your Vault on the computer**, for a person without 1Password. One key opens logins and payment cards together in #7070's format, so logins need their own key first.
- **Google**, which refuses Life's browser. The owner's connected Chrome was not refused at the address step, with a made-up address. One real sign-in comes first.

## Decisions

1. **One switch, off by default:** "Sign in without asking". Only the owner's paired phone or Mac app can change it. No agent, connector tool or `change_setting` path can. Its page says what it exposes.
2. **The card stays the one path**, through `withCardSignInLock` and `signInOnCard`. The answer is stored with its own `via`, never as the owner's tap. Undo, declines and history treat it as Life's act.
3. **What may start it.** A worker's turn only: Ask Life hands the task over, as for any `signin` card. Read on the live turn, when the card is asked and again before typing. All must hold, or the card waits:
   - the turn is running and tracked in this process (`activeTurnOf`), so a restart refuses;
   - the assignment and the turn's credential both have full power now;
   - every event row in its `turn_input` is found and passes `isHisOwn`; a row whose event is missing refuses. With no event, the turn's cause is `deadline` and the owner opened the assignment;
   - `steeredFacts` is empty.

   `hasEventInput` can't be reused: the owner's own words are events too. `cause === "answer"` alone is too wide: lapsed and withdrawn cards share it.

   | What reaches it | Result |
   | --- | --- |
   | The owner's message or dated card answer, or a deadline wake on work the owner opened | signs in |
   | A stranger's message began the turn or was steered into it | card waits |
   | Another agent's or sibling work's event, a plugin or a paired agent | card waits |
   | A deadline wake on inferred work, standing ask included | card waits |
   | A card already open when the switch goes on, or revised | card waits: sign-in starts only as a new card is asked, never by a sweep |
   | A retried deadline wake (`retry`, no event) | card waits |
   | A lapsed, withdrawn or edited card's follow-through | card waits |
   | A site the owner declined on this task (`signInRefusalFor`, read again before typing) | refused |
   | An `interactive` card | card waits: clicking in the owner's name keeps its tap |

4. **Which login:** exactly one saved login on the card's exact origin. When the card names an account, the item's own username must equal it. The card's account never fills in for a missing username, so automatic sign-in skips that fallback in `extractOnePasswordCredentials`. Otherwise the card waits.
5. **One attempt per card, one-time session.** Never "Stay signed in". A wrong password, lockout, unknown page, redirect approval or uncertain account (#7070's `approvalNeeded`) leaves the card for the owner. A code or CAPTCHA waits on the same card.
6. **The owner is told each time:** the card stays in the thread as "Signed in to example.com for <task>", with Undo.
7. **Switching off stops work in progress.** One generation counter, checked where the 1Password one is: in `shouldAbort`, when the browser returns and before the card is answered. Like `closeOnePasswordSessions`, it also closes browsers opening or waiting on a code. The counter is its own, so sign-ins the owner tapped keep going.

## What it exposes

- Any program running as the owner's user on that computer, agents with full access included, can already use the connected 1Password token. The account boundary is the owner's ruling of 30 December 2026, confirmed 2 January 2027.
- New: a page or file the agent reads during the owner's own task could talk it into asking for another site. Code can't detect that. What limits it: read only, one exact site, one attempt, a visible record with Undo. The owner can keep a login out by leaving it out of the connected vault. The switch's page and `docs/SECURITY.md` say so.

## Checks

- Every row of the table above, allowed and refused, and the switch off.
- No match, two matches, wrong account, no username, another origin, redirect.
- Two triggers on one card: one attempt.
- Switch off, 1Password disconnected, card closed or declined mid-sign-in: browser closed, card not answered.
- Code and CAPTCHA: the browser waits on the card, and closes on decline or switch off.
- The password appears in no log, error, card, wake, model input or process argument.
- A real read on the owner's locked Mac. Windows locked: run it or report the gap.

## Milestones

- [x] Review · L01 independent plan review passes (d29e6b2fdc, third round)
- [x] Server · L02 after #7070 lands: the switch, the trigger check, the automatic answer, `docs/SECURITY.md` and `acts-and-sends.md`
- [x] Apps · L03 the switch and the card's "Signed in" state on iPhone, Mac and Android, and the help page
- [ ] Live · L04 a locked-computer read on the installed version, then independent verification
