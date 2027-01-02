---
title: Website sign-in
description: Signing an agent in to an HTTPS website through a temporary browser without exposing your password or two-factor code.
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
  - apps/ios/Life/Settings/Areas/Privacy/VaultSyncPage.swift
  - apps/ios/Kit/Sources/LifeTransport/VaultSync.swift
  - apps/server/src/host/http/code-save-routes.ts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/browserturn/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/signin/**
---

When an agent needs a signed-in website, it first uses access it already has on your computer, such as a sign-in you chose to keep, a browser that is signed in or a login it can read in your password manager. Otherwise Life asks you on a sign-in card. Life then opens its own browser on your computer and types your credentials directly over a private pipe, so the agent does not see your password or two-factor code.

## How sign-in works

1. An agent requests sign-in for one HTTPS site.
2. In your phone or Mac app, fill the form, pick a login saved in **Your Vault**, or pick a matching 1Password item. With no login for that site, tap **Bring it from your password app**.
3. Life opens the browser in a fresh temporary profile, verifies the site's HTTPS address, and fills your credentials directly.
4. If the site asks for a two-factor code or shows a CAPTCHA, Life asks you on the same card. When the login came from 1Password and has exactly one one-time code, the card offers **Use 1Password code** for you to confirm (missing or ambiguous codes stay manual). For a CAPTCHA, your phone or Mac app shows a picture of the puzzle and sends each press back to the browser; no agent or AI model sees it.
5. If submitting redirects to another HTTPS site without sending credentials there, or the page shows your account and its menu but Life cannot verify the session, Life pauses and asks you to approve once on the card. Approved redirects never receive your password or code and never change saved matches.
6. Once signed in, the agent can read pages on that site, or click and type if you approved an interactive card. The session closes after up to 30 minutes, or sooner if you tap Undo, unless you chose to stay signed in.

If an agent reading a public website hits a CAPTCHA, it asks you on a CAPTCHA card (valid up to 30 minutes) and cannot use that browser until you solve or skip it.

Declining a card blocks further sign-in cards for that site on that task.

## Staying signed in

**Stay signed in on your computer** on the card is off by default. With it on, Life keeps the site's session on your computer, and any agent with full access can read that site again later without asking you. Agents can only open pages and save files this way. Clicking and typing still need an interactive card.

The kept session lasts until the site ends it, you undo the card, or you sign out in **Settings**, **Your Vault**, **Signed-in sites**. Signing out deletes the session from your computer. It does not end the session on the website.

## Your Vault

Manage logins, payment cards, your computer password, signed-in sites, 1Password and Sync in **Settings**, **Your Vault** (also under **Security**):

- **Logins**: saved logins use your device’s protected storage and unlock in place behind device authentication. Tap **Add a login** to type one by hand or **Bring logins** to import from another password app. You approve each use.
- **Payment cards**: kept the same way on your phone. Tap **Add a card** to type one or **Bring cards** to import from your password app. The page shows only its brand, last four digits and expiry. A website sign-in never approves a purchase. Life requires separate approval on your paired phone over the private link for one guest checkout. The shop controls the charge. Use a low-limit card. When an agent hands you a shop's checkout, [Fill card](../control-your-computer/screen-and-clipboard.md#fill-your-card) types a saved card into the page. The Mac app keeps no payment cards.
- **Signed-in sites**: lists websites kept signed in on your computer, most recently used first, with **Sign out** for each site.
- **1Password**: connect a read-only service account token for one vault. This needs the 1Password CLI (version 2.18 or newer) on your computer. Disconnecting deletes the token and closes active 1Password sign-in sessions. A session you chose to keep stays until you sign out of it.
- To let Life read sites without a tap, turn on **Sign in without asking** on the 1Password page (off by default). For a task you started, it signs in once with the one saved login that matches, and says so in the thread with Undo. Codes, CAPTCHAs and anything beyond reading still ask you. A harmful page met during a task could make the agent ask for another login in that vault, so keep sensitive ones out. Turning it off stops its sign-ins in progress.

## Sync through your computer

Open **Your Vault**, then **Sync** on a paired device. Tap **Compare**. On first setup, save your **Vault recovery key** before leaving Life, then type it back on the next step so you know it is readable (leaving during setup stops it and invalidates the unsaved key). Enter it on each new device. Where available, you can have the device remember it and unlock it with device authentication. On iPhone and Mac, you can also turn on **Keep the key in iCloud Keychain** (off by default) so your other Apple devices can unlock your copies with Face ID, Touch ID or your passcode without retyping it. This key is separate from the **Codes recovery key** in **Codes and passwords**.

On a new phone, if your computer already keeps copies, the logins step of setup offers **Sync from your computer**.

Sync runs only when you start it. In Review, decide any differing items first, copy new items one by one or together with **Copy N new items**, unfold **The same on both**, or open **Recovery key** to change the key or erase computer copies. Your computer stores encrypted copies. Agents can’t browse them. Your computer password, 1Password token and signed-in sites never sync.

You can use saved items offline. Sync needs your computer to be reachable. Deleting the computer copy leaves copies on other devices and in earlier backups. If you delete an item on only one side, **Compare again** can list it as new. **Copy N new items** will then copy it back. To change your recovery key, open **Recovery key** inside **Sync**, choose **Change recovery key**, and keep both keys until the change is confirmed. Earlier backups still need the old key.

If you lose the key and no device can open the computer copy, **Erase computer copies** starts an empty Vault on the computer after confirmation. You lose any items stored only there. Check your devices for local copies first.

## Bring your logins

- iPhone: pick Apple Passwords, 1Password or Google Chrome. Life opens that app and shows each tap in a small floating window. The app then sends the logins, and any payment cards you pick, straight to Life, with no file.
- Android: tap **Choose the app** in setup, or **Bring logins** in Settings, and pick your password app from Android's list.
- Any other app, and the Mac app: export a CSV file and choose it in Life. Life shows how. Anyone who opens that file can read your passwords, so delete it afterwards.

You see which logins and cards arrived, never their passwords or card numbers, and Life keeps only the ones you save. If you cancel the check, your choices stay so you can save again. If Life can't use a file, you can choose another. For the same site and account, Life keeps your saved password or the first one that arrived. Editing an entry’s name doesn’t mean its password changed. If two cards look alike, Life asks you to unlock the saved card to compare them. Different cards get separate entries.

Life takes website logins on HTTPS sites, up to 2,000 at a time. It also takes payment cards that have not expired, when the other app sends them. A CSV file holds no cards. Passkeys, verification codes, card PINs and notes stay behind. Import saves items locally. Sync is a separate choice.

## Privacy and security

- Reads: The card's URL, credentials or code you submit, and same-site pages the agent reads.
- Stored: The temporary browser profile is deleted on close. If you stay signed in, the site's cookies stay on your computer, outside Life's backups and Time Machine. A 1Password token stays on your computer outside backups. Your computer can store encrypted Vault copies if you choose to sync. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Life enters your credentials only on the site named on the card. If a sign-in or public page shows a CAPTCHA, the browser contacts Google reCAPTCHA, hCaptcha or Cloudflare Turnstile with your IP address, browser details, page address and presses (never your password). If 1Password is connected, your computer contacts 1Password for that vault.
- Who approves: You, in the Life app. Connected assistants cannot approve website sign-in.
- Turn it off: Decline a card, tap Undo to close the browser, sign out of a kept session, or remove logins and disconnect 1Password in **Settings**, **Security**, **Your Vault**.
- Limits: The browser cannot open other sites, but the site's own scripts can still send information to other services in the background. Google refuses sign-in from Life's bundled browser. Sign in only on sites you trust. Malware running as your user can access host processes and the cookies of a kept session.

Next: [Publish a web page](publish-a-web-page.md).
