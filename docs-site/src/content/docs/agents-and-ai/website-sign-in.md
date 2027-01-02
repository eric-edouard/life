---
title: Website sign-in
description: Sign an agent in to an HTTPS website through a temporary browser without exposing your password or two-factor code.
code:
  - apps/server/src/host/acts/pay-by-his-word.ts
  - apps/server/src/host/http/purchase-routes.ts
  - apps/server/src/host/site-sign-in/*.ts
  - apps/server/src/host/platform/browser-view.ts
  - apps/server/src/host/http/browser-turn-routes.ts
  - apps/server/src/host/http/sign-in-routes.ts
  - apps/server/src/agent-service/registered-agent-tools/signed-in-site-read.ts
  - apps/ios/Life/Items/SignInForm.swift
  - apps/ios/Life/Items/BrowserTurnSurface.swift
  - apps/ios/Life/Items/BrowserTurnStep.swift
  - prompts/ask-captcha-page.v*.md
  - apps/ios/Kit/Sources/MacLink/LoginImport.swift
  - apps/ios/Life/LoginImport/**
  - apps/ios/LoginImport/**
  - apps/ios/Life/Settings/Areas/Privacy/VaultPage.swift
  - apps/ios/Life/Settings/Areas/VaultSyncSection.swift
  - apps/ios/Kit/Sources/LifeTransport/VaultSync.swift
  - apps/server/src/host/http/code-save-routes.ts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/browserturn/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/signin/**
---

When an agent needs a signed-in website, it first uses access it already has on your computer, such as a sign-in you chose to keep, a browser that is already signed in, or a login it can read in your password manager. Otherwise Life sends you a sign-in card, opens its own browser on your computer, and types your credentials directly over a private pipe so the agent never sees your password or two-factor code.

## How sign-in works

1. An agent requests sign-in for one HTTPS site.
2. In your phone or Mac app, fill the form, pick a login saved in **Your Vault**, or pick a matching 1Password item. If you have no saved login for that site, tap **Bring it from your password app**.
3. Life opens the browser in a fresh temporary profile, verifies the site's HTTPS address, and fills your credentials directly.
4. If the site asks for a two-factor code or shows a CAPTCHA, Life asks you on the same card. When the login came from 1Password and has exactly one one-time code, the card offers **Use 1Password code** for you to confirm (missing or ambiguous codes stay manual). For a CAPTCHA, your phone or Mac app displays a picture of the puzzle and sends each press back to the browser; no agent or AI model sees it.
5. If submitting redirects to another HTTPS site without sending credentials there, or if the page shows your account and its menu but Life cannot verify the session, Life pauses and asks you to approve once on the card. Approved redirects never receive your password or code and never change saved matches.
6. Once signed in, the agent can read pages on that site, or click and type if you approved an interactive card. The session closes after up to 30 minutes, or sooner if you tap **Undo**, unless you chose to stay signed in.

> **Note:** If an agent reading a public website hits a CAPTCHA, it asks you on a CAPTCHA card (valid up to 30 minutes) and cannot use that browser until you solve or skip it. Declining a sign-in card blocks further sign-in cards for that site on that task.

## Stay signed in

**Stay signed in on your computer** on the card is off by default. Turning it on keeps the site's session on your computer so any agent with full access can read that site again later without asking you. Agents can only open pages and save files this way; clicking and typing still require an interactive card.

A kept session lasts until the site ends it, you undo the card, or you sign out in **Settings → Security → Your Vault** under **Signed in on your computer**. Signing out deletes the session from your computer; it does not end the session on the website.

## Manage logins and cards in Your Vault

Manage logins, payment cards, and 1Password in **Settings → Security → Your Vault**:

- **Saved logins**: stored in your device's protected storage. You approve each use.
- **Payment cards**: stored the same way. Tap **Add a card** to enter one or bring it from your password app. The page shows only its brand, last four digits, and expiry. A website sign-in never approves a purchase; Life requires separate approval on your paired phone over the private link for one guest checkout. The shop controls the charge, so use a low-limit card. When an agent hands you a shop's checkout, [Fill card](../control-your-computer/screen-and-clipboard.md#fill-your-card) types a saved card into the page. The Mac app keeps no payment cards.
- **Import from another password app**: bring logins during setup or with **Bring logins**. See [Bring your logins](#bring-your-logins).
- **1Password**: connect a read-only service account token for one vault. This requires the 1Password CLI (version 2.18 or newer) on your computer. Disconnecting deletes the token and closes active 1Password sign-in sessions, while any session you chose to keep stays until you sign out of it.
- **Sign in without asking**: turn on **Sign in without asking** on the 1Password page (off by default) to let Life read sites without a tap. For a task you started, Life signs in once with the single saved login that matches and shows the sign-in in the thread with **Undo**. Codes, CAPTCHAs, and anything beyond reading still ask you. Because a harmful page met during a task could prompt the agent to request another login from that vault, keep sensitive logins out of it. Turning the switch off stops automatic sign-ins in progress.

## Sync Your Vault through your computer

1. Open **Settings → Security → Your Vault** on a paired device and start sync.
2. Write down the recovery key or save it on another device before leaving the screen. This key is separate from the one for **Codes and passwords**.
3. Enter the recovery key on each new device. Where available, you can have the device remember it and unlock it with device authentication.

Sync runs only when you start it and requires your computer to be reachable; saved items remain usable offline.

- **Manual and bidirectional sync**: choose individual logins or cards, or use **Sync new items** to copy items found on one side in both directions. Syncing new items can restore an item you deleted on only one device. When two versions differ, check which one to keep.
- **Encrypted storage**: your computer stores encrypted copies that agents cannot browse. Your computer password stays on your phone. Deleting the computer copy leaves copies on other devices and in earlier backups.
- **Rotating the recovery key**: open sync with the current key and save the new key before confirming. Earlier backups still require the old key.

> **Warning:** If you lose the recovery key and no device can open the computer copy, resetting starts an empty Vault on the computer and permanently loses any items stored only there. Check your devices for local copies first.

## Bring your logins

- **iPhone**: pick Apple Passwords, 1Password, or Google Chrome. Life opens that app and shows each tap in a small floating window. The app then sends the logins (and any payment cards you pick) straight to Life with no file.
- **Android**: tap **Choose the app** in setup, or **Bring logins** in Settings, and pick your password app from Android's list.
- **Mac app and other apps**: export a CSV file and choose it in Life (Life shows how). Anyone who opens that file can read your passwords, so delete it afterwards.

You review which logins and cards arrived (never their passwords or card numbers), and Life keeps only the ones you save. If you cancel the review, your choices stay so you can save again. If Life cannot use a file, you can choose another.

For the same site and account, Life keeps your saved password or the first one that arrived; editing an entry's name does not mean its password changed. If two cards look alike, Life asks you to unlock the saved card to compare them, and different cards get separate entries.

Life imports HTTPS website logins, up to 2,000 at a time, along with unexpired payment cards when the other app sends them. CSV files hold no cards. Passkeys, verification codes, card PINs, and notes stay behind. Import saves items locally; sync is a separate choice.

## Privacy and security

- Reads: The card's URL, credentials or code you submit, and same-site pages the agent reads.
- Stored: The temporary browser profile is deleted on close. If you stay signed in, the site's cookies stay on your computer, outside Life's backups and Time Machine. A 1Password token stays on your computer outside backups. Your computer can store encrypted Vault copies if you choose to sync. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Life enters your credentials only on the site named on the card. If a sign-in or public page shows a CAPTCHA, the browser contacts Google reCAPTCHA, hCaptcha or Cloudflare Turnstile with your IP address, browser details, page address and presses (never your password). If 1Password is connected, your computer contacts 1Password for that vault.
- Who approves: You, in the Life app. Connected assistants cannot approve website sign-in.
- Turn it off: Decline a card, tap Undo to close the browser, sign out of a kept session, or remove logins and disconnect 1Password in **Settings → Security → Your Vault**.
- Limits: The browser cannot open other sites, but the site's own scripts can still send information to other services in the background. Google refuses sign-in from Life's bundled browser. Sign in only on sites you trust. Malware running as your user can access host processes and the cookies of a kept session.

## Next steps

- [Publish a web page](publish-a-web-page.md): preview, publish, and take down public pages served from your computer
- [Fill card](../control-your-computer/screen-and-clipboard.md#fill-your-card): type a saved payment card into a checkout page on your computer
