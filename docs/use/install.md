# Install Life

How-to: set up Life on your computer and pair your iPhone or Android phone. Use the download link from your pilot invitation.

## On your Windows PC

Follow the [Windows setup guide](windows.md) to install Life, sign in and show the pairing code.
Then continue [on your iPhone](#on-your-iphone) or [on your Android phone](#on-your-android-phone).

## On your Mac

1. Download `Life-<version>.dmg` from the link you were given and open it.
2. Drag **Life** onto **Applications**, then open it from there. The first time, macOS says it was downloaded from the
   internet; press **Open**. Life is signed and checked by Apple, so nothing else is asked.
3. Choose **Start**. Setup lists what your Mac can allow Life, one row at a time. Turn on what you want: some can only be
   allowed at the Mac, so it is easiest now. To use protected data such as Messages, call history or app activity, choose **Open Settings**,
   turn on **Life** under **Full Disk Access**, approve the change and choose **Quit & Reopen**. Life checks access when
   it returns. If the window doesn't return, open Life from Applications. You can also choose **Skip for now**.
   Google and new chats from linked WhatsApp work without this permission.
4. Confirm your name. Email and phone are optional. Choosing AI now turns on agents with Full Access. Leave **Draft my replies** on to have replies ready for review,
   or switch it off before choosing AI. Your AI provider can read chats and related records to prepare drafts.
   Life sends a draft only after you approve. Choose **Set up later** to skip both. Memory and Ask Life
   wait for an AI account. Scan the code or choose **Pair later** to open AI accounts, connect apps or set up backup. Your Mac sleeps as usual unless you change it in the **L** menu.
   Choose **Keep Mac awake…** → **Awake while plugged in** to prevent idle sleep without an administrator
   password. On a laptop, keeping it awake with the lid closed may need administrator approval.
   Setup also offers screen search, using this Mac from your phone and, once a phone is paired, unlocking it from there.
   Each has **Not now** and stays in the **L** menu, as **Screen and remote control…** and **Unlock from phone…**.
   Setup ends on a map of what Life takes in and does. Choose anything on it for details.

Life is in the Dock and, as an **L**, in the menu bar. Closing the window leaves it running. To stop it, choose **Quit
Life**. After a restart or an update it comes back without opening its window.

For low-cost memory, we recommend **DeepSeek Flash**. OpenRouter bills it separately, leaving your subscription for questions.
You can also use **Claude** or **ChatGPT (Codex)** without OpenRouter. Finish signing in through your browser.
A new ChatGPT setup uses one Life sign-in for memory, voice summaries and the default Codex agent.
If you already have accounts, open **L** → **AI accounts…** to keep them separate or link them to the account
you use for Life’s memory. Linking moves your primary Codex agents to Life’s private folder. They stop using
your personal Codex instructions, skills and settings. Existing chats continue in new sessions with context
passed along. Your personal Codex CLI and added accounts stay unchanged. Signing out of a linked account
signs out all three uses.

After sign-in, choose **Continue**. You can leave **Advanced settings** closed.

ChatGPT or Claude becomes the default for Ask Life unless you already chose an agent account. With **Claude and OpenRouter**, Claude handles agents. OpenRouter alone runs both memory and agents. If asked, open **L** → **AI accounts…**
and finish signing in. With several accounts, choose one on your phone in **Settings** → **AI usage** → **Which AI runs Life** and tap one.
Leave **Ask Life model** alone to use the same choice. Pick a model there only to give Ask Life its own setting.

You do not need Terminal, git, Homebrew or any developer tool. Life carries its own git, Google command line and
messaging bridges inside the app, and keeps itself up to date: when a new version is out, Life offers it in a small window of its own.

For details on what leaves your Mac and who receives it, see
[SECURITY.md](../security/what-leaves.md#what-leaves-the-mac).

## On your Android phone

Follow the [Android guide](android.md) to install, pair and update Life on Android 13 or later.

## On your iPhone

You need an iPhone on iOS 26.5 or later. To ask through Siri, say "Ask Life", then your question.

1. Install TestFlight, Apple's app for trying apps before they are released, from the App Store.
2. Open the TestFlight link the person who gave you Life sent you, or the email invitation from TestFlight if they
   added you by your email instead. Press **Install** next to Life.
3. Open Life on your iPhone and scan the QR code on your computer. Keep Life open on both devices until pairing finishes.

## Update Life

On Windows, Life updates itself ([updates](windows.md#updates)).

On your Mac, open **L** in the menu bar and choose **Check for Updates…**. The number beside it is your installed
version. If you see **Update available…**, choose it to bring the update forward. Follow the prompt when you’re ready
to restart Life. Life checks hourly while it’s open. You can turn off **Update checks** and still check by hand.

If an older copy has no update button, wait for its update prompt or download the disk image from the
[latest release](https://github.com/eric-edouard/life/releases/latest). Quit Life, replace Life in Applications
and open it again.

On your iPhone, **Settings** tells you which device needs an update. It shows your installed
build and compatibility when the paired computer supports checks. Older versions need their first
update by hand.

To update the phone, open **TestFlight**, choose **Life** and tap **Update**. Turn on **Automatic Updates** there to
get future builds automatically.

## When something does not work

- macOS says Life cannot be opened: you opened the copy inside the disk image. Drag it to **Applications** and open that one.
- Life asks to move itself to Applications: you opened it from the disk image. Press **Move to Applications**; if it can't, drag it there yourself and open it from Applications.
- Google warns that Life isn't verified: choose **Advanced**, then **Go to Life**.
- Life isn't in Full Disk Access' list: press **+** and choose Life in Applications.
- If the code does not scan, check that your computer and phone are online. Codes expire after five minutes. On Windows, choose **Pair an app…** in the tray. On Mac, press **Show a new code** in setup.
- Anything else: write to the person who gave you Life, with what you saw on the screen.

## From source

For a Windows build, see [Windows builds](../releasing.md#windows-builds).

For the Mac build, you need a Mac with Apple silicon on macOS 14 or later that stays on and awake at night, [Bun](https://bun.sh) 1.4,
Xcode, and `rsvg-convert` (`brew install librsvg`).

```sh
git clone https://github.com/eric-edouard/life.git
cd life
bun install
bun scripts/packaging/app.ts      # builds dist/Life.app; set LIFE_SIGN_IDENTITY to sign it, else ad hoc
open dist/Life.app
```

Life’s window opens on setup: answer it step by step, as above. An ad hoc
build loses its Keychain items and Full Disk Access each time you rebuild it, unless you sign it
([apps/mac/README.md](../../apps/mac/README.md)).

For the phone, set your own Apple developer team (`DEVELOPMENT_TEAM` in `apps/ios/project.yml`) and your
iPhone's id (`VOICE_PHONE_UDID` in `.env`), then run `bun run install:phone -- --no-watch`. Open Life on the phone and
scan the QR code the setup window shows.

Next: [connect your assistant](connect.md).
