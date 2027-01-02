# Install Life on Windows

How-to: put Life on your Windows PC. It takes about ten minutes, most of it waiting for the download. You need Windows 10
or 11 on an x64 PC and the link the person who gave you Life sent you.

1. Under **Assets**, download the Windows installer ending in `-win-Setup.exe`. The number in its label is the Windows version.
2. Life's installer is not signed yet, so Windows may say **Windows protected your PC**. Check that the link came from the person who gave you Life, then choose **More info** and **Run anyway**.
3. Open the installer. Life appears as an **L** in the notification area and opens setup in your browser. Answer it
   starting with **Start**. Welcome shows whether Life can save setup files and whether Windows registered Life to start
   at sign-in. If Life finds a backup, choose whether to move it here or start fresh. Confirm your name. Email and phone are optional.
   Choosing AI now turns on agents with Full Access. Leave **Draft my replies** on to have replies ready for review,
   or switch it off before choosing AI. Your AI provider can read chats and related records to prepare drafts.
   Life sends a draft only after you approve. Choose **Set up later** to skip both. Memory and Ask Life wait for an AI account. Scan the code or choose **Pair later**.
   Your PC keeps its usual sleep settings. To change them later, open **Computer sleep** in Life.
   Connect accounts and set up an encrypted backup after this. Setup also offers screen search and using this PC from your phone. Each has **Not now** and stays under **More settings**, **Screen and remote control**.

Life starts every time you sign in. It carries its own git, Google command line, restic and voice server, so you install
nothing else.

Click the **L** to see how Life is doing: its rows, with **Try again** under a failure of Life's own,
**Open Life** for the map of what comes in and what Life does with it,
**Imports** to add voice recordings exported from another Life,
**Voice** to export your recordings to a folder,
**AI accounts…** to sign in the AI accounts your agents run on,
**Set up Life…** to reopen setup,
**Pair an app…** to pair your phone or another app,
**Teach Life your voice…** so “Hey Life” answers you alone,
**Move to another computer…** (once set up) to move Life via backup,
**Restart Life** if Life stops responding,
and **Quit Life**, after which messages and voice stop until Life is open again. While something needs you, the **L** carries a flag.

## See what Life does

**Open Life** shows your sources on the left, this PC in the middle and what Life does on the right. Choose anything for
its details and its one button. A red line stops short of this PC: something there needs you. **Activity** lists what Life
did, newest first. Choose a line to read what is behind it.

To import your past ChatGPT or Claude conversations, choose **ChatGPT** or **Claude**, then **Add a file**
(**Add newer file** once you imported one). Drop the .zip you got by email. Life says what is new in it first and reads nothing until you choose **Import**.

## Sign in with Claude

For low-cost memory, we recommend **DeepSeek Flash**. OpenRouter bills it separately, leaving your subscription for questions.
You can also use **Claude** or **ChatGPT (Codex)** without OpenRouter.

Choose **Claude** to use your Pro or Max plan for memory and Ask Life. Life checks for the native Claude Code installation, installs it if
needed and opens your browser. Finish sign-in on this PC. Choose **Open it again** if the tab is missing.
If sign-in stalls, choose **Cancel** and **Try again**. After a failed attempt you can choose
**Set up Claude later** (or the account you picked) and pair your phone. Return to **Set up Life…** to finish signing in before using memory.

ChatGPT and Claude also set the default for Ask Life unless you already chose one. OpenRouter alone runs both memory and agents.
If Ask Life needs another sign-in, open **AI accounts…** from the **L** menu or **AI accounts** on the last setup page.
Find Claude and choose **Sign in** if needed. If the browser gives you a code, copy it, return to that same
Life tab and paste it into the field under Claude. Choose **Continue**. Wait for **Signed in**, then try
your question again. Leave other accounts alone. Never share a sign-in code.

For OpenRouter memory with Claude agents, open **More options** and choose **Claude and OpenRouter**.
After setup, change the memory AI under **Memory and summaries** on the accounts page.

## Pair your phone

[Install Life through TestFlight](install.md#on-your-iphone) on your iPhone, or install the Life Android app. Choose **Show the code** on the PC, keep Life open and
scan the QR with Life on your phone. The code expires after five minutes. Choose **Pair an app…** for
a new one. A build without the encrypted link needs a reachable HTTPS connector address.

## See this PC from your phone

Once paired, turn on **Screen on your phone** in **Settings → Computer → Connection and setup**, then tap the screen preview in **Settings → Computer** on your iPhone or Android phone to see this PC and use its mouse and
keyboard. There is nothing else to set up. [How it works, and what Windows keeps to itself](computer-screen.md#on-windows).

## Choose what Life reads

Google is optional. If you change your mind, go back to Life and choose **Cancel** or the back arrow.
Choose **Skip for now** to continue. Cancelling a second sign-in keeps your existing account.
Google requires the desktop registration in your build or [your own client](google.md).

Connect WhatsApp under **Messaging** by scanning a QR code or linking with your phone number. The bridge reads new
messages, media, edits and deletions, and sends approved drafts. If WhatsApp signs out, choose **Sign back in** or
**Reconnect**; your saved chats stay.

Under **WhatsApp** on this page:

* **Import chat** saves an exported conversation without linking. In WhatsApp, export the chat without
  media. Unzip it and select the .txt file (up to 8 MiB). Reimporting the same file is safe.
  Use the same name in Life and WhatsApp so Life recognizes your messages in the export.
  A live message can also appear in an export when Life cannot reliably match the two.

To revisit these options, choose **Set up Life…** in the tray and **Review setup**. Apple desktop sources are
unavailable on Windows. For the other messaging apps, see [messaging bridges](bridges.md#on-windows).

## Choose a web address

Keep the random address or save a name before pairing. Life checks availability after phone verification.
To replace a random address once, open **Web address** in setup. The original address stays active.
Names appear in public certificate logs. Connected apps may need to sign in again.

## Transcription

Release builds include local speech. Open **Languages** and select **Parakeet Ultra** or **Parakeet v3**.
Choose **Install on this PC** with an internet connection and 12 GB free. Keep going or close the page.
Life downloads the software and model in the background, then checks the files and runtime offline.
Reopen setup from the tray to see progress, cancel or retry. Reopen Languages to switch.
Life reuses a verified installation when its files and build still match. A failed switch
keeps the previous working local model and never selects cloud transcription for you.
If an update requires a new check, Life does it by itself and transcription resumes. Life reuses the saved files and
downloads any missing software or weights. If the check fails, Life opens Languages with the reason: choose
**Retry speech setup**.

**On this PC** sends no audio anywhere, whatever languages you tick. If you tick one this PC doesn't cover, such as
Thai, you can choose **On this PC and cloud** instead: speech outside English, French, German, Spanish, Italian and
Portuguese goes to Microsoft MAI via OpenRouter, billed per use, and the rest stays here. Nothing is sent until local
speech is installed.

Choose **Skip for now** to continue pairing without setting up speech. Local speech runs on this PC's processor, so
a voice note takes longer on a slow PC.

On Windows, choosing cloud speech sends entire pendant recordings, chat voice notes and the iPhone dictations it was unsure of
to Microsoft MAI via OpenRouter, billed per use. Other dictation stays on the iPhone. Turning off
**Transcribe what it hears** stops cloud transcription.
See [what leaves your PC](../security/what-leaves.md#what-leaves-the-mac).

With cloud speech, this PC still recognizes your voice itself, which "Hey Life" needs. Life downloads a small speaker
model and its software in the background, then checks them offline. Keep 4 GB free. Transcription works meanwhile. If the download
fails, Life tries again by itself. Reopen setup to see progress, cancel or retry.
Switching between cloud and local speech reuses what is installed.

## Teach Life your voice

“Hey Life” answers only your voice. Once your phone is paired and voice is set up, setup asks you to read one
sentence near your pendant, on your own. It can take a minute to reach this PC. Play what Life heard, then
choose **That’s me**. **Not me** saves nothing and listens again. Open it later from **Teach Life your voice…** in
the **L** menu.

You can also do it from your phone. Recording a phrase there needs local speech: its check that only one person
speaks uses the local models.
Once local speech is ready, open **Settings → Pendant → Hey Life** on your paired iPhone or Android phone.
Tap **Start reading** and read the lines alone, into your pendant or your phone. Listen back, then tap **Only me** to
save. Life keeps a voice reference on the PC.

You can then say **Hey Life** three times, once at each prompt. Saving this second recording keeps the clip on the PC for
future training. You can skip it or return to **Hey Life** later. Saving a clip doesn’t switch models.
Voice enrollment works independently. No install provisions the offline training inputs today (the
cached standard encoder, room and noise pools, packed public “Hey Life” phrase set and local public
background speech). An unprovisioned PC runs no training and downloads no training assets; training
needs those local inputs, a configured local trainer and enough independent recordings to test the
result.

## Updates

Life checks for a new version at startup and every six hours while **Update checks** is on. When a release is
available, Life shows what’s new and asks whether to **Update** or choose **Later**. Nothing downloads or installs
until you choose **Update**; after verification, Life installs the update and restarts once its current work finishes.
If you choose **Later**, you can reopen the prompt from the **L** tray menu or wait for the next check. A pilot
installer handed to you outside a release updates by hand: finish setup and save your backup key, quit Life, then run
the next installer.

## When something does not work

- The setup page does not open, or you closed it: click the **L**, then **Set up Life…**.
- Nothing of Life is running: open **Life** from the Start menu.
