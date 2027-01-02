---
title: Screen and clipboard
description: View your computer screen, send input and share clipboard text from your phone.
code:
  - apps/ios/Life/ComputerScreen/*.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/screen/*.kt
  - apps/server/src/host/remote-control/computer-screen.ts
  - apps/server/src/host/http/computer-screen-routes.ts
  - apps/server/src/host/platform/screen-clipboard.ts
  - apps/server/src/host/platform/card-field.ts
  - apps/mac/Sources/LifeScreen/*.swift
  - apps/mac/Sources/ScreenRules/*.swift
  - apps/windows-screen/src/*.rs
---

You can view your computer's screen, click, type and share clipboard text from your paired iPhone or Android phone. It works on Mac and Windows while your computer is awake and unlocked.

## Turn it on

1. Open **Settings**, **Computer**, **Connection and setup** on your phone and turn on **Screen on your phone**.
2. On a Mac, grant **Screen Recording** to see the screen and **Accessibility** to click and type. Without **Accessibility**, you can only look.

## Use the screen

Open **Settings**, **Computer** and tap the screen preview, or rotate your phone sideways on that page. An agent card can also open the screen to a window that needs you.

- Tap to click. Tap twice or three times to double-click or triple-click.
- Press and drag to move items. Scroll with two fingers.
- Tap **Type** for the keyboard and modifier keys.
- Use the display menu to switch monitors. On a Mac, **Phone screen** creates a temporary portrait display for your phone and closes it when you leave.
- Use the clipboard menu to **Paste to computer** or **Copy from computer** (text only, up to 64 KB).

## Fill your card

When an agent hands you a shop's checkout in Life's browser, your phone shows **Fill card** under the screen. This works with a Mac.

1. Tap **Fill card** and approve with biometrics or your screen lock. Life types the number, expiry date, security code and name from the card saved in **Your Vault** into the page.
2. If Life cannot tell which field is which, tap a field on the page, then **Number**, **Expiry**, **Code** or **Name**.
3. Check the total and press the shop's pay button yourself. Life never presses it.

Month and year in two separate fields are not recognized. Fill those in yourself.

## Limits

- One phone can view the screen at a time. Opening it on another phone closes the first.
- On Windows, administrator windows cannot be clicked or typed into from your phone.
- If a Mac is locked and Unlock is set up, tap **Unlock** in the viewer. On Windows, unlock at the PC.
- Closing the viewer, switching apps or losing the link ends the stream and releases held mouse buttons.

## Privacy and security

- Reads: Live screen video, a preview still for **Settings**, **Computer**, and clipboard text up to 64 KB when you copy or paste. On a Mac, a preview of up to 48 characters of the computer's clipboard is also sent while you view the screen.
- Stored: Screen video, input, clipboard text and card details are not saved on your computer. Life logs that a view happened and why it ended.
- Leaves your computer: Video, input and clipboard text are sent end-to-end encrypted over the private link to your phone. **Fill card** sends your card over the same link to your computer, which types it into the shop's page. The shop or its payment company receives it.
- Who approves: Code allows your paired phone over the private link. The Mac app and connected assistants cannot use it.
- Turn it off: Turn off **Screen on your phone** in **Settings**, **Computer**, **Connection and setup**, or remove the phone in **Settings**, **Security**, **Connected apps**.
- Limits: Anyone holding your unlocked paired phone can control your computer without another biometric check.

Next: [Unlock your Mac](unlock-your-mac.md).
