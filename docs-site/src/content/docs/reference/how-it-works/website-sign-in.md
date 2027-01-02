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

The owner signs in to a website for one task. The agent can then read that site and is never given the password.

Some work needs a page behind a login, such as an invoice in a customer account. The agent asks with a card. The owner types the login on the phone or uses a saved one, and Life signs in on the computer in a separate, invisible browser.

The problem is to use a password without showing it to an AI model. The password therefore goes from the phone to a small piece of code, never into the conversation. That code types it only on the exact address of the card. The agent receives the text of the pages, but no password, cookie or control of the browser.

The access is read-only by default (interactive only when explicitly requested), lasts at most 30 minutes and is bound to one card, unless the owner chooses to stay signed in. It works on Mac and Windows with the browser that comes with Life, from iPhone or Android.

These limits apply to this route. An agent with full access can also use other programs on the computer, as docs/SECURITY.md states.

## Steps

1. **Site access request** (Computer): An agent names the sign-in page, which account it needs, and why, and never asks for the password in words.

   The agent first uses what it already has: the document may be in the mail. Only an agent working on an assignment can ask, because it alone can use the result. The Ask Life session has to pass the work to such an agent. See [Agent turns and waits](agent-work.md).

2. **Pre-request validation** (Computer): Code refuses the card if the page's connection is not encrypted, Life's browser is missing, or the owner already declined this site.

   An address that contains a user name or password is refused.

   A refusal by the owner is found in the earlier cards of the same task. It covers the whole domain, so an agent cannot ask again for a neighbouring address.

3. **Sign-in card** (Phone): The iPhone shows the site and the task. The owner types a login, picks a saved one, or declines.

   The phone offers saved logins only when their address is exactly the one on the card, with no other subdomain. With several matches it recommends none.

   The owner should read the name of the site: the agent chose it. Code guarantees that the login goes to the site on the card, but it cannot know whether this is the site the owner meant.

4. **Saved login** (Phone): A saved login is stored in the iPhone or Mac Keychain, or in Android Keystore. Each use needs biometrics or the device passcode.

   Entries stay on the device where they were saved unless the owner turns on Vault sync through the computer. With sync on, the computer stores encrypted copies sealed with the owner's separate Vault recovery key so paired devices can copy them; agents cannot browse them. After authentication, a saved login takes the same way as a typed one.

5. **Separate browser** (Computer): Life starts its own invisible browser with an empty profile, controlled through a private pipe.

   The browser is a copy of Chrome for Testing that comes with Life. Life first checks its signature on Mac and its file digests on Windows. The owner's normal browser, with its open accounts, is not used.

   Programs often control a browser through a network port, which any other program on the computer could try to use. A pipe exists only between Life and this browser. The profile is a temporary folder and is deleted when the browser closes, unless the owner chose to stay signed in.

6. **Exact URL check and fill** (Computer): Just before typing, code checks that the page is on the card's exact address and the right field is selected.

   Scheme, host and port must all match. A similar name or another subdomain is not enough. For the whole life of the browser, Life blocks pages and form submissions to other sites. Scripts on the signed-in site can still send information through some HTTPS GET or HEAD background requests, and pictures and scripts from other secure sites may still load.

   If submitting redirects to another HTTPS site without sending credentials there, or the page shows the owner's account but Life cannot verify the session automatically, Life pauses and asks the owner to approve once on the card. Approved redirects never receive the password or code and never change saved matches. Google accounts refuse sign-in from Life's bundled browser. WebSocket connections are outside this guard, as docs/SECURITY.md states: only the site's own scripts can open one.

7. **Sign-in result check** (Computer): Code reads the page for up to 8 seconds: signed in, code needed, CAPTCHA shown, refused or unclear.

   “Signed in” means that the sign-in form is gone and the site showed no error. It is not proof, so the agent is told to check the first page itself. Only then is the card marked as answered and the agent woken.

   If the password form appears again, or the page is unclear, the browser closes. The card stays open and shows the reason, without any secret, so the owner can try again.

8. **Verification code** (Phone): If the site asks for a one-time code, the owner types it on the same card, or confirms **Use 1Password code** when the login came from 1Password and has one code. It is never stored.

   Missing or ambiguous 1Password codes stay manual. The browser waits on the code page, within the same 30 minutes. The code is typed under the same address check as the password. If the card has changed or closed in the meantime, the code is not used and the browser closes.

9. **Site access** (Computer): By default the agent reads pages or saves a file up to 10 MB; clicking or typing needs an interactive card.

   On a standard read-only card there is no tool to type, click or submit. Only when the sign-in card explicitly requested and received interactive access can the agent perform bounded same-origin actions (click, non-password type, select, press). On every read the agent gets up to 40,000 characters of a page and its links to the same site, and never the content of a form field or password input.

   Some sites keep a file, such as an invoice, on another address. The agent can ask Life to save it when the page shows a link to it, or when the site itself redirects there. Life downloads it without the owner's sign-in, over a secure connection, and never from the computer or a private network. It keeps only a PDF, a picture or an Office file up to 10 MB. The agent sees the other address's name, not the full link, and cannot give Life an address of its own. If the file needs a sign-in on the other address too, Life says so and saves nothing.

   Each use is checked again: the agent must be in a running turn on the assignment that asked, with full access, and the card must still be answered with the sign-in. The page is given as data, because a website can also contain instructions meant to mislead an agent.

   Opening a page is a normal visit. If a site changes something when a page is merely opened, Life cannot prevent that. See [Agent permissions](agent-limits.md).

10. **Session cleanup** (Computer): The browser closes 30 minutes after it started, or at once when the owner undoes the sign-in.

   Closing deletes the browser profile with its cookies, and the files saved from the site. The agent must copy what the task needs before that. Leftover files are also deleted when Life starts.

   The browser also closes if its page leaves the card's address. Life does not press “Sign out” on the website, so the site may list the session until it expires there.

## Other paths

- **CAPTCHA** (Phone): If the sign-in page shows a CAPTCHA, the owner solves it in the card, and the same sign-in goes on.

   Life sends the app a picture of the CAPTCHA only. Each press goes back to the same place in the browser on the computer. No agent or AI model sees the picture or solves it. The browser waits within the same 30 minutes, and closes if the card is answered another way.

   To show it, the browser contacts the company behind it: Google reCAPTCHA, hCaptcha or Cloudflare Turnstile. That company receives the internet address, browser details, the page address and the presses. Life does not send it the password. A site can still refuse the browser after a solved CAPTCHA.

- **Kept sign-in** (Computer): With **Stay signed in on your computer** on, Life keeps the browser profile, and agents read the site again without a card.

   Any agent with full access can use it, for any of its work. It can open pages of that exact address, save its files (one kept on another address as above), and cannot click or type. Life opens the browser for each read and closes it after. A read-only card's own browser closes as soon as the sign-in succeeds.

   Code checks before the browser opens and again before the agent receives anything: the assignment is open with full access, the owner has not declined this site for this task, an owner app is still paired, and the owner has not signed out. If the page shows that the site ended the session, the agent asks with a card again.

   Many sites use a cookie that ends with the browser. Life gives such a cookie a date 400 days ahead, and does not change a date set by the site. A new sign-in to the same site and account replaces the kept one after it succeeds.

   The profile is in a folder that only the owner's user account can open, outside Life's backups and Time Machine. A program running as the owner could read its cookies. Signing out in Settings or undoing the card deletes the profile.

- **Domain refusal** (You): Any answer other than signing in blocks all further sign-in cards to that domain for this task.

   The block applies to every agent, every account of that site, and to codes or password resets through Life. Only the owner lifts it, by undoing the answer. A card that is not answered blocks nothing and allows nothing.

   The agent is also instructed to take no other route to that login. Outside Life's tools this is an instruction, not a barrier.

- **Typed login** (Phone): The owner types or autofills the login. The phone sends it over its paired connection to the computer.

   Only the owner's phone or Mac app may use this route. The computer does not store the password, write it to a log or return it in an error.

   After a successful sign-in the phone offers for 8 seconds to save the login. Until then the password is only in the phone's memory, for 10 minutes at most, and it is dropped after a failure. See [Encrypted phone connection](private-connection.md).

- **1Password vault login** (Outside service): If the owner connected one 1Password vault, the computer fetches the chosen login at the moment of the tap.

   This is optional and off until the owner connects it. It needs the 1Password command-line program, version 2.18 or later, and an access token that can see exactly one vault. The token is stored on the computer. The owner should give it read-only access.

   A second switch, **Sign in without asking**, is off by default and only the owner's phone or Mac app can change it. With it on, Life signs in without a tap when a task the owner started needs to read a site and one saved login matches. The card then reads "Signed in to" with an Undo. Turning the switch off stops these sign-ins in progress.

   The card first receives only titles and user names. After the tap, code fetches that one login and checks its address again. Nothing is written to 1Password. Disconnecting it closes every browser that was opened with it. A kept sign-in stays until the owner signs out of it.

Privacy and security: [Website sign-in](../../agents-and-ai/website-sign-in.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
