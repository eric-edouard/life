# Messaging bridges: read WhatsApp, LINE, Instagram, Messenger, LinkedIn and Telegram

Life reads WhatsApp, LINE, Instagram, Messenger, LinkedIn and Telegram through a bridge into its archive: a small program linked to your account as
one more device, like WhatsApp Web.

The bridges and their local Matrix server (Synapse) run on your computer and talk to nothing but their network. The
server holds every message, deleted ones included, until Life copies it.

- **On a Mac**, they run as one background job and keep running when Life is closed.
- **On Windows**, they stop when you quit Life. No message arrives until you open Life again; each network then sends
  what you missed, within its own limits. Life never sees a message that was sent and deleted while it was closed.
- **On both**, the same gap opens while the computer sleeps.

Linking a bridge may be against a network's terms; for one personal account, bans are rare. LINE allows one
desktop session: linking its bridge signs LINE out of other desktop clients and the Chrome extension.

## One command

```sh
bun life bridge                         # every messaging network checked at once: ✓ or ✗, and why
bun life bridge add <network>           # whatsapp, line, instagram, messenger, linkedin or telegram: adds it, then links it
bun life bridge link <network> [flow]   # links it again, by its login flow (or another flow's id)
bun life bridge remove <network>        # logs out and removes the bridge; what Life archived of it stays
```

From a checkout, only the first works as it is: anything that would start, stop or change the Life running on this
computer is refused. Add networks in Life, or set `LIFE_STATE_DIR` to the app's state to mean that Life on purpose.

On a Mac, bridges whose background job disappeared are started again by Life within seconds.

`add` sets up the Matrix server the first time (with `uv` and uv's own Python, never the system's: no developer
tools needed). Synapse itself comes inside Life.app. Still downloaded, once: that Python, from releases.astral.sh (its
mirror of python-build-standalone), and the ready-built packages Synapse needs, from PyPI. If that fails, check that
the Mac is online and has 1 GB free, then try again: it carries on from where it stopped. Then `add` puts the bridge
that Life.app carries in place and runs it. `add` again puts the app's current build in place, which an update of Life
brings; a Matrix server already installed keeps its version. A checkout carries neither: build them once with
`bun scripts/packaging/bundled-tools.ts <folder>` (it needs `go` and Apple silicon; it fetches its own Rust) and set
`LIFE_BRIDGES_DIR=<folder>` and `UV_FIND_LINKS=<folder>`. `link` shows a QR code in the terminal, or asks for what the
network needs (your email and password, a code), hidden as you type. When a network needs your browser's cookies
(Instagram, Messenger, LinkedIn), it opens a Chrome (or Microsoft Edge on Windows) window on the site: sign in as usual and it closes by itself once you're in
(a fresh profile of its own, deleted after, presenting itself as the browser the bridge claims to be: LinkedIn revokes
cookies another browser signed in for). Without Chrome (or Edge on Windows), it asks you to paste one request ("Copy as cURL" from
the developer tools' Network tab); LinkedIn revokes those within minutes. A linked network is turned on as a
source, and Life starts copying it within seconds.

## Sign in on your phone

In the chat list, a conversation or its chat info, tap **Reconnect** beside the signed-out network.
On Home, open the card or tap its notification, then tap **Sign in on this phone**.
You can also choose the network in **Settings → Phone → Text and messaging → Messaging networks**, even if it has no chats yet.
If LINE is waiting for confirmation, tap **Show PIN** to open the existing card and enter the code in LINE.

Your phone (iPhone or Android) can add a network by itself. The first one takes a few minutes while your computer gets ready. Life uses a pairing code or QR for WhatsApp and Telegram, Telegram’s two-step password if needed, a PIN or email and password for LINE, and a private web view for Instagram, Messenger and LinkedIn. Only your paired phone can call `reconnect_messaging_network`. If your copy of Life carries no Telegram registration of its own, Telegram’s app keys still need your computer once.

## Desktop setup

### On Windows

Open the setup page's **Any messaging apps?**, after **What should Life read?**. Each app shows how it signs in and one
button: **Connect**, **Sign back in** when the network signed you out, or **Retry** when its bridge stopped.

- **Telegram**: a QR code. **Use phone number instead** signs in without scanning.
- **LINE**: your email and password, then a PIN to enter on your phone.
- **Instagram, Messenger, LinkedIn**: a private browser window opens. Sign in there with your password or a code; it
  closes by itself. Life deletes the window's profile, and the setup page never sees your session.
- **WhatsApp**: scan a QR code, or import a chat ([Windows](windows.md)).

The first app also installs the messaging server, which can take several minutes. The page shows the step and the time.
**Cancel** stops it. **Finish later**, closing the page or reloading it also stops the sign-in: open the page again and
choose the app's button to carry on. If a step fails, the page says why and offers **Try again**.

### On a Mac

During Mac setup ("Any messaging apps?") or later from Life's menu bar ("Sign back in"), Life signs a bridge in locally
on your Mac (`POST /network/sign-in` on `LOCAL_PORT`), one step at a time: a QR code (with phone fallback for WhatsApp
and Telegram), Telegram's API keys (only in a build without Life's registration), a short form and phone PIN (LINE), or a non-persistent web window (Instagram,
Messenger, LinkedIn: password autofill and passkeys don't work there, so sign in with your password or a code; the
session is never written to disk). The first sign-in downloads the Matrix server first and says so ("First time:
downloading the messaging server, a few minutes…", from the integration's `isHomeserverMissing`); the window waits 30
minutes for a step, past the install's own limits.

For LINE, Life keeps the email and password you signed in with (a private file on your Mac, never sent anywhere but LINE), signs back in by
itself, and the card shows the PIN to enter in LINE on your phone; a new one at most every 3 hours while you don't. If
LINE refuses the password, Life forgets it and lets you enter your new email and password on your phone. A network that is already signed in
can't be signed in again through this flow.

On Mac, link WhatsApp in **Messaging** with a QR code or phone number. This one link lets Life read new messages and send approved drafts. If it signs out, choose **Reconnect**. Your saved chats stay available.

For older conversations, choose **Import older chats** in **How far back** during setup. Later, open Life on your Mac, choose **WhatsApp**, then **Import older chats**. This opens Messaging without changing your history range. Install WhatsApp for Mac if prompted, link the same account and wait for your chats to appear. Life checks a direct message you sent on both devices before adding missing messages from before you linked Life. Coverage depends on what synced to the Mac. You can close WhatsApp when the import finishes.

If Life can’t verify your saved chats after linking, open Life on your Mac, choose **WhatsApp**, then **Import older chats**. WhatsApp for Mac must contain both a direct message you sent in your saved history and one you sent that’s visible on the new link. Life leaves your history untouched if either match is missing.

Life can keep a message it received before someone deleted it. It may miss a deletion made by a group administrator because the bridge doesn’t reliably identify the administrator’s role.

For other networks, while a bridge was signed out, its network keeps your messages: once it is back, the bridge catches up on them (up to
500 a chat), and Life copies them as usual. They arrive late; one from a day already read is read at night.

Life comes with its own Telegram registration. A copy built without one needs two keys of your own first, once: at https://my.telegram.org (log in with your phone number) open
"API development tools" and make an app; `link telegram` asks for its `api_id` and `api_hash` (the hash hidden as you
type) and writes them into the bridge's config. Until then the bridge isn't running, and `add` and the daily heal don't
wait for it. Then it logs in with your phone number and the code Telegram sends you (a QR code is the other way).

The bridges are also the only way Life sends: a card's draft (a message, or a file, a reply, a reaction, mentions, as
the chat allows: its bridge says), on your answer to its send option, goes as you into its
one chat through the network's bridge (Instagram, Messenger, LinkedIn, Telegram and WhatsApp once linked).
A card can also start a one-to-one WhatsApp chat
with a number the bridge never saw, as `<digits>@s.whatsapp.net`: Life asks WhatsApp whether the number has an account.
A group the bridge never saw can't be opened. Other networks send only into a chat the bridge already holds. LINE sends once linked. Mail sends from a Gmail account that gog holds (a new mail, or a reply in its thread); if a send says gog can't use the account, sign in again with `bun life connect-google <account>` ([your own Google client](google.md)). iMessage sends through the Messages app, with no bridge: macOS asks once to let Life control Messages (System Settings → Privacy & Security → Automation).
