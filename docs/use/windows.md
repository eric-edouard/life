# Install Life on Windows

How-to: put Life on your Windows PC. It takes about ten minutes, most of it waiting for the download. You need Windows 10
or 11 and the link the person who gave you Life sent you.

1. Download `Setup.exe` from that link and open it.
2. If Windows says it protected your PC, press **More info**, then **Run anyway**. The pilot build is not signed yet.
3. Life installs and starts, as an **L** in the notification area, and its setup page opens in your browser. Answer it
   step by step: it asks only for what your computer and your choices need.

Life starts every time you sign in. It carries its own git, Google command line, restic and voice server, so you install
nothing else.

Click the **L** to see how Life is doing: its rows, **Set up Life…** to reopen setup,
**Pair an app…** to pair your phone or another app,
and **Quit Life**. While something needs you, the **L** carries a flag.

Life keeps itself up to date: it looks for a new version when it starts and every six hours, and installs it while
nothing else of Life is running.

On Windows, what you dictate on your phone and the voice notes in your chats are transcribed by ElevenLabs Scribe,
billed per use. Turning off **Transcribe what it hears** in the phone's Settings stops it,
with every other transcription.
What leaves your PC, and to whom, is listed in [SECURITY.md](../../SECURITY.md#what-leaves-the-mac).

## When something does not work

- The setup page does not open, or you closed it: click the **L**, then **Set up Life…**.
- Windows asks about the program again after an update: the pilot build is unsigned, so Windows asks each time a new one
  runs. **More info**, then **Run anyway**.
- Nothing of Life is running: open **Life** from the Start menu.
