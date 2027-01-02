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
  - apps/server/src/host/connector/computer-screen.ts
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

Computer control streams the owner's computer screen to a paired phone over the encrypted link and relays taps and keyboard input back to the computer. It is designed for steps that require manual interaction, such as a human-verification check.

The computer paces video frames to match the phone's confirmations so a slow connection drops frame rate rather than queueing stale frames. An active indicator with a **Stop** button remains visible on the computer for the entire session, and the session closes automatically if the phone stops responding.

Computer control is off by default and works from iPhone or Android on a Mac or a Windows PC with an HEVC video encoder. Captured frames and typed text are never stored.

> **Warning:** Computer control grants full interactive access to the unlocked computer with no hidden apps and no biometric prompt. Anyone holding the owner's unlocked phone can use it. Only the paired phone app over the private link can open a session—agents and paired assistants cannot.

## Platform differences

| Capability | macOS | Windows |
| --- | --- | --- |
| OS permissions required | Screen & System Audio Recording (view) + Accessibility (input) | None (enforced by Life's switch and checks) |
| Active indicator | Menu bar indicator with **Stop** | Tray indicator near clock with **Stop** + system display border |
| Video encoder | Hardware HEVC | GPU first, then installed software HEVC encoder |
| Max resolution / frame rate | 1920 px (30 fps), or 2560 px (60 fps) over fast direct link | 1920 px (30 fps) |
| Portrait virtual display | **Phone screen** adds a temporary portrait display | Not available |
| Remote unlock | Optional via Face ID (off by default) | Must unlock at the PC |
| Elevated windows | Standard macOS Accessibility rules | Blocked for administrator apps and UAC prompts |

## Steps

1. **Screen control permission** (Owner): The owner enables "Screen on your phone". On a Mac, macOS also requires two system permissions.

   On macOS, **Screen & System Audio Recording** allows viewing the screen and **Accessibility** allows clicking and typing. Without Accessibility, the owner can view but not control, and the phone explains how to grant it.

   Windows requires no OS-level permission for screen reading or input injection, so Life's own switch and session checks serve as the boundary.

2. **Opening the view** (Phone): The owner opens the screen from Settings or from an owner request card where an agent requested manual input.

   The button on an owner request card only opens the owner's view: it gives the agent no screenshot or control and does not answer the card. A card can name the screen region that needs attention (such as a human-verification box), and the phone zooms directly to it.

   If the session is refused or ends, the phone explains why and offers the next action, such as **Turn it on** or **Try again**.

3. **Caller verification** (Computer): The host accepts connections only from the owner's phone app arriving over the private link.

   The host tracks which local sockets the private link opened and rejects requests from any other connection, even with a valid phone token. This keeps screen control off the public web address: a stolen token is useless without the paired phone's key. See [Encrypted phone connection](private-connection.md).

4. **Single active session** (Computer): Starting a new view closes any existing one, then verifies the setting and lock state.

   The displaced phone displays "Open on another phone", and the new session waits until the earlier helper exits so two phones never control the computer at once. A locked computer is never streamed; if the OS cannot report lock status, the host treats it as locked.

5. **Active indicator with Stop** (Owner): The capture helper displays a persistent indicator in the Mac menu bar or near the Windows clock.

   Its menu includes **Stop**, which ends the session immediately. On Windows, the OS also draws a border around the captured display, and if the Windows helper cannot show its indicator, it refuses to start. Because the capture helper owns the indicator, it stays visible for the exact duration of the session.

6. **Screen capture** (Computer): The helper captures one display as HEVC video at up to 30 frames per second, or 60 from a Mac over a fast direct connection.

   Capture starts on the display holding the front window, and the owner can switch displays. On a Mac, **Phone screen** creates a temporary portrait display shaped for the phone. The longer side is capped at 1920 pixels, or 2560 pixels from a Mac over a fast direct connection. The helper wakes the display and keeps it awake while the session runs.

   Macs encode in hardware; Windows tries the GPU first, then an installed software encoder, and reports an error if neither is available.

7. **Frame rate control** (Computer): Limits in-flight frames based on phone confirmations so slow networks reduce frame rate instead of queueing stale frames.

   The phone acknowledges received frames. If acknowledgments arrive more than 0.3 seconds slower than the network's baseline delay, the helper lowers its rate; if they arrive quickly, it ramps up to about 4 megabits per second.

   Most frames carry only changed regions, with the phone requesting a full frame when needed. A static screen sends roughly one frame per second as a keepalive.

8. **Phone video decode** (Phone): The phone decodes and displays each frame immediately, keeping the screen awake without recording anything.

   Zooming on the phone is local and does not affect the computer. If the auth token expires mid-session, the phone reconnects automatically with a fresh token; after any other disconnect, it waits for the owner's tap.

9. **Touch and keyboard input** (Phone): The phone converts gestures and keys into numbered batches and sends one batch at a time.

   A tap clicks, two fingers right-click or scroll, and press-and-hold drags. Extra toolbar keys provide Command, Control, Escape, Tab, and arrow keys.

   Tap coordinates are sent as fractions of the display so resolution changes do not shift targets. If an acknowledgment is lost, the phone retries with the same batch number and the host deduplicates it so a weak signal never turns one click into two.

10. **Host input injection** (Computer): The helper injects mouse, scroll, and keyboard events as local hardware input.

    Input aimed at a display that is no longer active is dropped, and the helper re-checks the lock state before acting. Windows blocks input injection into programs running as administrator and into its administrator prompt; Life does not work around this, and the phone notifies the owner.

## Other paths

- **Clipboard** (Phone): The owner can paste phone text to the computer or copy computer text to the phone, up to 64 KB. The phone reads its own clipboard only on that tap. On a Mac, while the view is open, the computer also sends a preview of up to 48 characters whenever its clipboard text changes, shown in the clipboard menu.
- **Fill card** (Phone): When an agent hands over a checkout page in Life's browser on a Mac, the phone offers **Fill card** to type a saved payment card from **Your Vault** into the page. The phone releases the card only after biometrics or the screen lock, sending it over the private link to the computer, which types the number, expiry, security code, and name without saving them. The owner reviews the total and presses the shop's pay button; Life never submits payment. Month and year in separate fields are not recognized automatically.
- **Locked computer** (Phone): If the computer is locked, the phone reports it. On a Mac, it can offer **Unlock** (a separate Face ID check, off by default), opening the screen once unlocked. A Windows PC must be unlocked at the PC.
- **Session end** (Computer): The session closes on **Close**, **Stop**, screen lock, phone revocation, leaving the app, or 10 seconds without a message from the phone. The host checks every second that the switch is enabled and the phone remains paired. Before exiting, the helper releases any held mouse buttons; if force-killed, the host launches it once more solely to release them so the computer is not left stuck mid-drag.
- **Session audit log** (Stored locally): The host records one line noting that the phone used the computer, the duration, and why the session ended—with no frames, typed text, or app names. On both Mac and Windows, while awake and unlocked, **Settings → Computer** also shows a small still preview refreshed roughly every 5 seconds while that screen is in front; it uses the same access checks but allows no input, shows no indicator, and writes no audit line.

## Next steps

- [Screen and clipboard (Privacy and security)](../../control-your-computer/screen-and-clipboard.md#privacy-and-security): what data is read, stored, and shared during screen control
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
