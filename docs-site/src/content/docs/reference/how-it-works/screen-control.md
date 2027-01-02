---
title: "Computer control"
description: "Streams the computer screen to a paired phone over the encrypted link and relays input while an indicator stays visible."
code:
  - apps/ios/Kit/Sources/LifeTransport/ComputerScreenView.swift
  - apps/ios/Kit/Sources/LifeTransport/MCPClient+ComputerScreen.swift
  - apps/ios/Life/ComputerScreen/ComputerScreenHands.swift
  - apps/ios/Life/ComputerScreen/ComputerScreenNotice.swift
  - apps/ios/Life/ComputerScreen/ComputerScreenPage.swift
  - apps/ios/Life/ComputerScreen/ComputerScreenPicture.swift
  - apps/ios/Life/ComputerScreen/ComputerScreenSurface.swift
  - apps/ios/Life/Settings/Areas/Computer/ComputerStill.swift
  - apps/mac/Sources/LifeScreen/Capture.swift
  - apps/mac/Sources/LifeScreen/Encoder.swift
  - apps/mac/Sources/LifeScreen/Hands.swift
  - apps/mac/Sources/LifeScreen/ScreenView.swift
  - apps/mac/Sources/ScreenRules/PictureFlow.swift
  - apps/server/src/core/settings.ts
  - apps/server/src/host/remote-control/computer-screen.ts
  - apps/server/src/host/connector/mac-link.ts
  - apps/server/src/host/health/owner-changes.ts
  - apps/server/src/host/http/computer-screen-routes.ts
  - apps/server/src/host/http/sign-in-routes.ts
  - apps/server/src/host/setup/mac-steps.ts
  - apps/server/src/memory/owner-requests/owner-request-problems.ts
  - apps/windows-screen/src/capture.rs
  - apps/windows-screen/src/encoder.rs
  - apps/windows-screen/src/hands.rs
  - apps/windows-screen/src/pc.rs
  - apps/windows-screen/src/rules.rs
  - apps/windows-screen/src/sign.rs
  - apps/windows-screen/src/view.rs
  - docs/use/computer-screen.md
  - apps/mac/Sources/LifeScreen/Clipboard.swift
  - apps/mac/Sources/LifeScreen/VirtualDisplay.swift
  - apps/mac/Sources/ScreenRules/ScreenClipboard.swift
  - apps/ios/Kit/Sources/LifeTransport/ComputerScreenFocus.swift
  - apps/server/src/host/platform/screen-clipboard.ts
  - apps/server/src/host/platform/card-field.ts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/screen/*.kt
---

Streams the computer screen to a paired phone over the encrypted link and relays input while an indicator stays visible.

The owner opens the computer’s screen on the paired phone, taps to click, and types with the phone’s keyboard. This is used when a step requires manual interaction, such as a human-verification check.

The computer sends new frames only as fast as the phone confirms them. An indicator with Stop stays on the computer for the entire session, and the session closes when the phone stops responding.

This is off by default. It gives full use of the computer, with no app hidden and no biometric check, so a person who holds the owner’s unlocked phone also has it. Only the paired phone app can open it, only over the private link. Agents and paired assistants cannot.

It works from iPhone or Android, on a Mac or a Windows PC with an HEVC video encoder. Pictures and typed words are not stored.

## Steps

1. **Screen control permission** (You): The owner turns on “Screen on your phone”. A Mac also asks for two system permissions.

   On a Mac, Screen & System Audio Recording lets Life show the screen, and Accessibility lets it click and type. Without the second, the owner can look but not control, and the phone says how to change that.

   Windows asks for no such permission. Any ordinary program there may read the screen and send input, so Life’s own switch and checks are what limit it.

2. **Opening the view** (Phone): The owner opens the view from Settings, or from an owner request card where an agent requests manual input.

   The button on a card only opens the owner’s view. It gives the agent no picture and no control, and it does not answer the card. A card can also name the part of the screen that needs the owner, such as a human-verification box, and the phone zooms to it.

   If the view was refused or ended, the phone names the reason and offers the next action, such as “Turn it on” or “Try again”.

3. **Caller verification** (Computer): The host accepts only the owner’s phone app, and only when the request came over the private link.

   The host remembers which local connections the link itself opened. A request from any other connection is refused, even with the phone’s own valid token.

   This keeps the screen off the public web address. A stolen token alone is not enough: the caller also needs the paired phone’s key. See [Encrypted phone connection](private-connection.md).

4. **Single active session** (Computer): A new view closes the one before it. The host then checks the switch and the lock before it starts.

   The earlier phone shows “Open on another phone”. The next view waits until the earlier helper program has gone, so two phones never control the computer together.

   A locked computer is never shown. If the system does not say whether it is locked, the host treats it as locked.

5. **Active indicator with Stop** (You): Shows an indicator that the phone is viewing the screen: in the Mac’s menu bar, or near the clock on Windows.

   Its menu has Stop, which ends the view at once. On Windows, the system also draws a border around the display. If the Windows helper cannot show its sign, it refuses to start the view.

   The sign belongs to the same helper program that captures the screen, so it lasts exactly as long as the view.

6. **Screen capture** (Computer): A helper program captures one display and encodes it as HEVC video, at up to 30 pictures a second, or 60 from a Mac over a fast direct connection.

   It first shows the display with the front window, and the owner can choose another. On a Mac, **Phone screen** adds a temporary portrait display shaped for the phone. The longer side is at most 1920 pixels, or 2560 from a Mac over a fast direct connection. The helper wakes the display and keeps it on during the view.

   A Mac encodes with its hardware. Windows uses the graphics card first, then a software encoder if one is installed. A PC without either says that it cannot show its screen.

7. **Frame rate control** (Computer): Limits in-flight video frames so a slow network reduces frame rate instead of queueing stale frames.

   The phone confirms the pictures it received. If confirmations arrive more than 0.3 seconds later than the network’s usual delay, the helper sends less. If they arrive quickly, it sends more, up to about 4 megabits a second.

   Most pictures contain only what changed. The phone asks for a complete one when it cannot continue from the last. A still screen sends a picture about once a second, which confirms the view is active.

8. **Phone video decode** (Phone): The iPhone decodes each picture and shows it at once. The owner can zoom without affecting the computer.

   The phone stays awake while the view is open. It keeps no recording.

   If the token expires during a view, the phone opens the view again with a new one. After any other end, it waits for the owner’s tap.

9. **Touch and keyboard input** (Phone): The phone turns gestures and keys into numbered batches, and sends one batch at a time.

   A tap is a click, two fingers right-click or scroll, and hold then move drags. Extra keys give Command, Control, Escape, Tab and the arrows.

   A tap’s place is sent as a fraction of the display, so the size of the picture does not matter. If an answer is lost, the phone sends the same number again, and the host does not carry it out twice. Without this, a weak signal could turn one click into two.

10. **Host input injection** (Computer): The helper clicks, scrolls and types on the computer as its own mouse and keyboard would.

   Input made for a display that is no longer shown is dropped, so it cannot land in the wrong place. The helper checks the lock again before it acts.

   Windows blocks this input for programs that run as administrator and for its own administrator prompt. Life does not work around that, and the phone says so.

## Other paths

- **Clipboard** (Phone): The owner can paste the phone’s text to the computer, or copy the computer’s text to the phone, up to 64 KB.

   The phone reads its own clipboard only on that tap. On a Mac, while the view is open, the computer also sends a preview of up to 48 characters of its clipboard text each time it changes, and the clipboard menu shows it.

- **Fill card** (Phone): When an agent hands over a checkout page in Life's browser on a Mac, the phone offers **Fill card** to type a saved payment card from **Your Vault** into the page.

   The phone releases the card only after biometrics or the screen lock, and sends it over the private link to the computer, which types the number, expiry, security code and name into the page without saving them. The owner checks the total and presses the shop's pay button themselves; Life never presses it. Month and year in separate fields are not recognized automatically.

- **Locked computer** (Phone): The phone says that the computer is locked. On a Mac it can offer Unlock, if the owner set that up.

   Unlocking uses a separate check with Face ID and is off by default. After it succeeds, the view opens.

   A Windows PC can only be unlocked at the PC.

- **Session end** (Computer): Ends the session on Close, Stop, a lock, a revoked phone, or 10 seconds without a message from the phone.

   Leaving the app also ends it. The host checks every second that the switch is on and that the phone is still paired.

   The helper releases every mouse button it holds before it leaves. If it was stopped by force, the host starts it once more only to release them. Otherwise the computer could be left in the middle of a drag.

- **Session audit log** (Stored on your computer): The host writes one line: that the phone used the computer, for how long, and why it ended.

   The line holds no picture, no typed word and no name of an app.

   On both Mac and Windows, while awake and unlocked, Settings → Computer also shows a small still picture, renewed about every 5 seconds while that page is in front. It uses the same checks, but allows no input, shows no sign from Life and writes no line.

Privacy and security: [Screen and clipboard](../../control-your-computer/screen-and-clipboard.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
