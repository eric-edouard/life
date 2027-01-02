---
title: "Website sign-in"
description: "The owner signs in to a website for one task. The agent can then read that site and is never given the password."
code:
  - apps/ios/Kit/Sources/LifeTransport/BrowserTurn.swift
  - apps/ios/Kit/Sources/LifeTransport/SiteSignIn.swift
  - apps/ios/Kit/Sources/MacLink/SavedLogins.swift
  - apps/ios/Life/Connector/LifeStore+SignIn.swift
  - apps/ios/Life/Items/AskActionsSection.swift
  - apps/ios/Life/Items/BrowserTurnStep.swift
  - apps/ios/Life/Items/BrowserTurnSurface.swift
  - apps/ios/Life/Items/SignInForm.swift
  - apps/ios/Life/Settings/Areas/Privacy/VaultPage.swift
  - apps/ios/Life/Settings/Areas/VaultSyncSection.swift
  - apps/ios/Kit/Sources/LifeTransport/VaultSync.swift
  - apps/server/src/host/http/code-save-routes.ts
  - apps/server/src/agent-service/registered-agent-tools/outside-work-tools.ts
  - apps/server/src/agent-service/registered-agent-tools/signed-in-site-read.ts
  - apps/server/src/core/chrome.ts
  - apps/server/src/host/gateway.ts
  - apps/server/src/host/http/browser-turn-routes.ts
  - apps/server/src/host/http/sign-in-routes.ts
  - apps/server/src/host/owner-requests/answer-undo.ts
  - apps/server/src/host/platform/browser-pipe.ts
  - apps/server/src/host/platform/browser-profiles.ts
  - apps/server/src/host/platform/browser-view.ts
  - apps/server/src/host/site-sign-in/kept-sign-ins.ts
  - apps/server/src/host/site-sign-in/one-password-op.ts
  - apps/server/src/host/site-sign-in/one-password-vault.ts
  - apps/server/src/host/site-sign-in/owner-browser-turns.ts
  - apps/server/src/host/site-sign-in/sign-in-by-his-word.ts
  - apps/server/src/host/site-sign-in/sign-in-files.ts
  - apps/server/src/host/site-sign-in/signed-in-page.ts
  - apps/server/src/host/site-sign-in/signed-in-site-call.ts
  - apps/server/src/host/site-sign-in/site-browser.ts
  - apps/server/src/host/site-sign-in/site-sign-in.ts
  - apps/server/src/memory/asks/needs.ts
  - apps/server/src/memory/asks/sign-in-ready.ts
  - apps/server/src/memory/needs-owner/submit-owner-request.ts
  - apps/server/src/memory/owner-requests/owner-request-problems.ts
  - apps/server/src/memory/owner-requests/sign-in-refusals.ts
  - prompts/agent-service-brief.v*.md
  - prompts/ask-captcha-page.v*.md
  - prompts/ask-sign-in-page.v*.md
---

Website sign-in lets the owner authenticate to a site behind a login (such as a customer portal holding an invoice) without ever exposing the password to an AI model. The agent requests access through a card, the owner types or selects a saved login on the phone, and narrow host code enters the credentials into a separate, headless browser on the computer.

The agent receives page text (and, when explicitly requested, bounded interactive access), never the password, cookies, or direct browser control. By default, access is read-only, expires after 30 minutes, and is bound to a single card unless the owner chooses **Stay signed in on your computer**. It works on macOS and Windows with Life's bundled browser, from iPhone or Android.

These limits govern Life's sign-in route. As documented in `docs/SECURITY.md`, an agent with full access can still invoke other programs on the computer.

## Session limits at a glance

| Property | Default (single-task card) | Kept sign-in (**Stay signed in**) |
| --- | --- | --- |
| Access mode | Read-only (interactive only if explicitly requested and approved) | Read-only only (no clicking or typing) |
| Lifetime | Up to 30 minutes or until undone | Until signed out in Settings, undone, or expired by site |
| Scope | Requesting assignment and card only | Any full-access agent on any open assignment |
| Page read / file download | Up to 40,000 characters per read; files up to 10 MB | Up to 40,000 characters per read; files up to 10 MB |
| Browser profile | Temporary folder deleted on close | Owner-only folder outside Life backups and Time Machine |

## Steps

1. **Site access request** (Computer): An assignment agent names the sign-in URL, account, and reason without ever asking for a password in conversation text.

   Agents check existing sources first (for example, mail). Only an agent running an assignment can submit a sign-in card because only it can use the resulting session; Ask Life delegates the task first. See [Agent turns and waits](agent-work.md).

2. **Pre-request validation** (Computer): Rejects the card if the URL is not HTTPS, embeds a username or password, Life's bundled browser is missing, or the owner already declined that domain in the same task.

   A prior refusal on any earlier card in the same task blocks the entire domain so an agent cannot retry on a neighboring URL.

3. **Sign-in card** (Phone): Displays the site URL and task so the owner can type credentials, pick a saved login, or decline.

   Saved logins are offered only when their URL matches the card's exact address (never a different subdomain); if multiple saved logins match, none is pre-selected. Because the agent chose the URL, the owner should verify the site name. Code guarantees credentials go only to the card's URL, not that it is the site the owner intended.

4. **Saved login** (Phone): Reads saved logins from the iPhone or Mac Keychain, or Android Keystore, requiring biometrics or the device passcode on every use.

   Saved logins stay on the device where they were created unless the owner enables Vault sync through the computer. With sync on, the computer holds encrypted copies sealed with the owner's separate Vault recovery key so paired devices can copy them; agents cannot browse them. After authentication, a saved login follows the same path as a typed one.

5. **Separate browser** (Computer): Launches Life's bundled headless Chrome for Testing with an empty temporary profile controlled over a private pipe.

   Life verifies the bundled browser's signature on macOS and file digests on Windows, leaving the owner's regular browser and open accounts untouched. Controlling the browser over a private pipe rather than a local network port prevents other local programs from attaching to it. The temporary profile is deleted when the browser closes unless the owner chose to stay signed in.

6. **Exact URL check and fill** (Computer): Verifies that the active page matches the card's exact scheme, host, and port, and that the expected field is focused, immediately before typing.

   For the browser's entire lifetime, Life blocks navigation and form submissions to other origins. Scripts on the signed-in site can still issue some HTTPS `GET` or `HEAD` background requests, images and scripts from other secure origins may load, and WebSocket connections sit outside this guard (as noted in `docs/SECURITY.md`, only the site's own scripts can open them).

   If submitting redirects to another HTTPS site without sending credentials there, or the page shows the owner's account but Life cannot verify the session automatically, Life pauses and asks the owner to approve once on the card (approved redirects never receive the password or code and never alter saved matches). Google accounts refuse sign-in from Life's bundled browser.

7. **Sign-in result check** (Computer): Polls the page for up to 8 seconds to classify the outcome: signed in, verification code needed, CAPTCHA shown, refused, or unclear.

   "Signed in" means the sign-in form disappeared with no error message. That is not definitive proof, so the agent is told to verify the first page itself. Only then is the card marked answered and the agent woken. If the login form reappears or the outcome is unclear, the browser closes and the card stays open with a secret-free reason so the owner can retry.

8. **Verification code** (Phone): If the site requests a one-time code, the owner types it on the same card or confirms **Use 1Password code** (when the login came from 1Password and has a single code; missing or ambiguous codes stay manual).

   Codes are never stored. The browser waits within the same 30-minute window and checks the exact URL again before typing. If the card changes or closes meanwhile, the code is discarded and the browser closes.

9. **Site access** (Computer): Lets the agent read pages (up to 40,000 characters plus same-site links, never form field or password input values) and download files up to 10 MB; clicking or typing requires an interactive card.

   Standard cards expose no click, type, or submit tool. Only when a card explicitly requested and received interactive access can the agent perform bounded same-origin actions (click, non-password type, select, press).

   For files hosted on another domain (such as an invoice link or redirect), Life downloads them over HTTPS without the owner's credentials (blocking localhost and private networks) and keeps only PDFs, images, or Office files up to 10 MB. The agent sees only the external host name, cannot supply arbitrary URLs, and gets an error if the external host also requires sign-in.

   Every call re-verifies that the agent is in an active full-access turn on the requesting assignment and that the card remains answered. Page text is delivered as untrusted data, though Life cannot prevent side effects if a site mutates state on a plain page load. See [Agent permissions](agent-limits.md).

10. **Session cleanup** (Computer): Closes the browser 30 minutes after start, immediately when the owner undoes the sign-in, or if the page navigates away from the card's address.

    Closing deletes the temporary profile, cookies, and downloaded files (any leftovers are also cleaned on Life startup), so the agent must copy needed outputs beforehand. Life does not click "Sign out" on the site, so the site may list the session until it expires there.

## Other paths

- **CAPTCHA** (Phone): Sends only a screenshot of the CAPTCHA to the phone and relays taps back to the browser; no agent or AI model sees or solves it. Runs within the same 30-minute window and closes if the card is answered another way. Displaying the challenge contacts its provider (Google reCAPTCHA, hCaptcha, or Cloudflare Turnstile), which receives IP address, browser details, page URL, and taps, never the password. A site may still reject the browser after a solved CAPTCHA.
- **Kept sign-in** (Computer): Enabling **Stay signed in on your computer** preserves the browser profile in an owner-only folder outside Life backups and Time Machine (still readable by programs running under the owner's account). Any full-access agent on an open assignment can open the site's exact address and download files (read-only, no clicking or typing), launching the browser per read and closing it afterward; a read-only card's browser closes immediately after sign-in. Each read re-checks full-access assignment status, no task-level domain refusal, an active paired owner app, and no sign-out; if the site ended the session, the agent submits a new card. Session-only cookies are extended to 400 days (site-set expiry dates stay untouched), a new sign-in to the same site and account replaces the kept profile after success, and signing out in Settings or undoing the card deletes it.
- **Domain refusal** (Owner): Any answer other than signing in blocks all further sign-in cards, codes, and password resets for that domain across all agents and accounts in the task; only undoing the answer lifts the block (an unanswered card neither blocks nor allows). Agents are also instructed not to seek alternate routes to that login, though outside Life's tools that is an instruction rather than a barrier.
- **Typed login** (Phone): Sent over the paired link exclusively from the owner's phone or Mac app; the computer never stores, logs, or echoes the password in errors. After a successful sign-in, the phone offers for 8 seconds to save the login, holding the password in phone memory for at most 10 minutes and dropping it on failure. See [Encrypted phone connection](private-connection.md).
- **1Password vault login** (Outside service): Optional and off until connected. Requires 1Password CLI 2.18 or later and a single-vault token stored on the computer (read-only access recommended). The card initially receives only item titles and usernames; on tap, host code fetches that single login and re-verifies the URL without writing anything to 1Password. Disconnecting closes every browser opened with it, while kept sign-ins stay until signed out.

  A second switch, **Sign in without asking**, is off by default and only the owner's phone or Mac app can change it. With it on, Life signs in without a tap when an assignment the owner started needs to read a site and one saved login matches, showing a "Signed in to" card with **Undo**. Turning the switch off stops these sign-ins in progress.

See also: [Website sign-in (Privacy and security)](../../agents-and-ai/website-sign-in.md#privacy-and-security).
