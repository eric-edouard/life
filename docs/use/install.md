# Install Life

How-to: put Life on your Mac and your iPhone. Life is in a private pilot: until its first release you build it from
source, below. Once it ships, the download and TestFlight steps after that take over.

## From source, today

You need a Mac with Apple silicon on macOS 14 or later that stays on and awake at night, [Bun](https://bun.sh) 1.4,
Xcode, and `rsvg-convert` (`brew install librsvg`).

```sh
git clone https://github.com/eric-edouard/life.git
cd life
bun install
bun scripts/packaging/app.ts      # builds dist/Life.app; set LIFE_SIGN_IDENTITY to sign it, else ad hoc
open dist/Life.app
```

Life appears in the menu bar as an **L**, and its setup window opens: answer it step by step, as below. An ad hoc
build loses its Keychain items and Full Disk Access each time you rebuild it, unless you sign it
([apps/mac/README.md](../../apps/mac/README.md)).

For the phone, set your own Apple developer team (`DEVELOPMENT_TEAM` in `apps/voice/apps/ios/project.yml`) and your
iPhone's id (`VOICE_PHONE_UDID` in `.env`), then run `bun run install:phone -- --no-watch`. Open Life on the phone and
scan the QR code the setup window shows.

## Once released: on your Mac

1. Download `Life-<version>.dmg` from the link you were given and open it.
2. Drag **Life** onto **Applications**, then open it from there. The first time, macOS says it was downloaded from the
   internet; press **Open**. Life is signed and checked by Apple, so nothing else is asked.
3. Life appears in the menu bar as an **L**. Its setup window opens. Answer it step by step: it asks only for what
   your computer and your choices need.

You do not need Terminal, git, Homebrew or any developer tool. Life carries its own git, Google command line and
messaging bridges inside the app, and keeps itself up to date: when a new version is out, Life offers it in a small window of its own.

Life does not copy your data to anyone. What leaves your Mac, and to whom, is listed in
[SECURITY.md](../../SECURITY.md#what-leaves-the-mac).

## Once released: on your iPhone

1. Open the email from TestFlight, Apple's app for trying apps before they are released, and install TestFlight if you
   do not have it. The invitation arrives once the person who gave you Life has added you.
2. In TestFlight, press **Install** next to Life.
3. Open Life. When Life's setup window on your Mac shows a QR code, scan it with the phone. The two now know each other.

## When something does not work

- macOS says Life cannot be opened: you opened the copy inside the disk image. Drag it to **Applications** and open that one.
- The QR code does not scan: check that the Mac and the phone are online, then wait: the setup window shows a new code every few minutes.
- Anything else: write to the person who gave you Life, with what you saw on the screen.

Next: [connect your assistant](connect.md).
