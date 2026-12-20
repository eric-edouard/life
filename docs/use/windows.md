# Install Life on Windows

How-to: put Life on your Windows PC. It takes about ten minutes, most of it waiting for the download. You need Windows 10
or 11 on an x64 PC and the link the person who gave you Life sent you.

1. Download the installer ending in `Setup.exe` from that link.
2. Life's installer is not signed yet, so Windows may say **Windows protected your PC**. Check that the link came from the person who gave you Life, then choose **More info** and **Run anyway**.
3. Open the installer. Life appears as an **L** in the notification area and opens setup in your browser. Answer it
   step by step: it asks only for what your computer and your choices need.

Life starts every time you sign in. It carries its own git, Google command line, restic and voice server, so you install
nothing else.

Click the **L** to see how Life is doing: its rows,
**Agent accounts…** to sign in the AI accounts your agents run on,
**Set up Life…** to reopen setup,
**Pair an app…** to pair your phone or another app,
and **Quit Life**. While something needs you, the **L** carries a flag.

## Sign in with Claude

Choose **Claude** to use your Pro or Max plan for memory and Ask Life. Life checks for the native Claude Code installation, installs it if
needed and opens your browser. Finish sign-in on this PC. Choose **Open it again** if the tab is missing.
If sign-in stalls, choose **Cancel** and **Try again**. After a failed attempt you can choose
**Set up Claude later** and pair your phone. Return to **Set up Life…** to finish signing in before using memory.

## Pair your phone

[Install Life through TestFlight](install.md#on-your-iphone) on your iPhone. Choose **Show the code** on the PC, keep Life open and
scan the QR with Life on your phone. The code expires after five minutes. Choose **Pair an app…** for
a new one. A build without the encrypted link needs a reachable HTTPS connector address.

Google sign-in requires the desktop registration in your build or [your own client](google.md).
Apple desktop sources and live messaging bridges are unavailable on Windows.

## Transcription

Release builds include local speech. Open **Languages** and select **Parakeet Ultra** or **Parakeet v3**.
Choose **Install on this PC** with an internet connection and 12 GB free. Keep going or close the page.
Life downloads the software and model in the background, then checks the files and runtime offline.
Reopen setup from the tray to see progress, cancel or retry. Reopen Languages to switch.
Life reuses a verified installation when its files and build still match. A failed switch
keeps the previous working local model and never selects cloud transcription for you.
If an update requires a new check, Life opens Languages with your model selected. Choose **Check this model**
to resume transcription. Life reuses the saved files and downloads any missing software or weights.

Choose **Skip for now** to continue pairing without setting up speech. Local speech runs on this PC's processor, so
a voice note takes longer on a slow PC.

On Windows, choosing cloud speech sends entire pendant recordings, chat voice notes and eligible host dictation
to Microsoft MAI via OpenRouter, billed per use. Apple dictation stays on the iPhone. Turning off
**Transcribe what it hears** stops cloud transcription.
See [what leaves your PC](../../SECURITY.md#what-leaves-the-mac).

## Updates

Life updates itself: it checks for a new version at startup and every six hours, then installs it and restarts
the first minute nothing is running. A pilot installer handed to you outside a release updates by hand: finish setup
and save your backup key, quit Life, then run the next installer.

## When something does not work

- The setup page does not open, or you closed it: click the **L**, then **Set up Life…**.
- Nothing of Life is running: open **Life** from the Start menu.
