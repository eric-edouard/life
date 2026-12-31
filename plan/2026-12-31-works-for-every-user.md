# Everyday requests work on every computer, not only the developer's [DONE]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/new-user-capability-gaps

## Objective

An ordinary request that works on the developer's computer works on a new user's. First case: "send the PDF from that
mail to X" ends in a ready draft with the file attached, sent only on the owner's Send.

## Cause of the first case (established)

- Life reads an attachment's bytes itself (`Descriptor.readFileBytes`, Gmail and Apple Mail) to describe it, then shows an
  agent only its name and at most 1,000 characters (`fetch`, `read_chat_history`). No Life tool gives an agent the file.
- `draft.files` takes absolute paths, so an agent needs a path it has no way to get.
- The developer's agent fills the gap from its shell with a personally installed and signed-in `gog`. On a clean HOME and
  PATH, `gog` is absent, and the bundled one answers "OAuth client credentials missing". Life's own keyring is not given to agents, on purpose.
- So a new user's agent reads the mail and truthfully says it cannot get the PDF.

## Fix 1: `fetch` of a message gives an agent its files

- `fetch("msg:<source>|<id>")` by any caller but the owner's own phone or Mac app adds one block per file: its name, type,
  the absolute path of a private copy, and a document's words (whole up to a cap, then "cut"). Those apps keep today's page.
- A mail thread opened by its unit (`fetch("unit_…")`, what `search` cites) today shows no message id, so an agent cannot name
  the mail to open it or to reply to it. Each mail line carries its `msg:` ref beside its sender, as a chat's lines already carry theirs.
- Bytes come from the existing readers (`bytesOf`, `message-files.ts`). The copy goes where draft files already go
  (`draft-files/<sha256>/<name>`, 0700), so the existing hourly sweep removes it unless a card's draft names it.
- `draft.files` is unchanged. Life stamps and hashes the path when the card is asked and sends only on the owner's Send.
- What the owner deleted (file or message) is never copied. A file that cannot be had says why in words an agent can act on
  (not downloaded on this computer; Google did not answer).
- `fetch` declares `draft-files/` in its `effects`: private, derived, swept. No new tool, field, table, send or recipient.
- Its help, and the drafting line of the send tool's page, say so in one sentence.

Settled after plan review (`Plan: reshape`, all blockers folded in):

- Both owner apps are excluded (`isOwnersApp`), and a plugin's chat, which can draft nothing (`onlyLifeLookups`). An app paired
  over the network gets the path, so its draft can carry the file (`stampFile` reads it here), and no whole text: nothing new leaves.
- Document text is redacted, capped at 20,000 characters and inside the caller's budget; its reader is bounded and stops with the caller.
- A copy met again starts its hour over; names are safe on Windows and within 255 bytes; over 100 MB is refused.
- A sender-deleted message is never copied. A chat message shows its ref only when it has files.

Rejected: giving agents Life's Google keyring (a send door outside the card); a new "download attachment" tool (one more thing
to discover); `file:<ref>` in `draft.files` (attaches, but cannot answer "what does page 6 say" or "save this to my desktop").

## Confirmed gaps, by how often a normal user meets them

Found by four hunters, each checked again in code or on a clean HOME and stock PATH before it is listed here.

1. A mail's file can't be read or sent · Fix 1.
2. A voice note that isn't Ogg (iMessage, M4A) is never heard, a chat's videos have no picture and Ogg notes don't play on iPhone:
   `ffmpeg` came from Homebrew. Natural proof: when it left the developer's Mac on 28 Dec 2026, Life logged 105 failures that day · Fix 2.
3. On Windows a photo is never read (`sips` is macOS only) · Fix 2.
4. "Make me a PDF", "fill this Word or Excel file", "merge these": a new user's Mac has no such program and `python3` is a stub that
   opens a dialog. Life ships what does it (`uv`, a browser) and no agent is told · Fix 3.
5. "Do this every Monday": workers can, but the main session's hand-over text never says so · Fix 3.
6. Desktop control with no permission yet: the skill never says to ask with an access card · Fix 3.
7. Workers are told to save a new password in 1Password, which few users have · fixed: the owner approved the new wording on a Life card (31 Dec 2026).
8. An invoice kept on another host than the site signed in to is refused · open: a security boundary, its own design.
9. A PDF's or Word file's words on Windows · an agent reads them with the `files` skill (Fix 3); memory's own reading is open.
10. "Show me my latest mails", "find that promo": no tool lists mail · Fix 3.
11. A first message to a phone number on iMessage is refused when no chat exists; WhatsApp opens one · open.
12. A new number is saved in Life's directory, never in the phone's contacts · open: a new kind of write, the owner's call.
13. Mail from an address that is not Google's can be read, not sent · open.

## Fix 2: Life ships ffmpeg

- Mac: built from pinned source beside git and gog (`bundled-tools.ts`), LGPL, with Opus and macOS's own H.264 encoder (software where a virtual Mac has no chip), no network and no
  library found by chance, after the parallel wave. Windows: a pinned LGPL release. Each build converts made-up sound and video before it is packed.
- Callers are unchanged: `resolveBinary` already looks in `tools/bin`. The one GPL encoder asked for (libx264) becomes macOS's, or openh264 on Windows, which that release holds.
- `toJpeg` uses ffmpeg where there is no `sips`.
- A gate lists every outside program the servers look for or start by a literal name, and says for each: shipped, part of the system, or what is lost without it. A new one
  fails the check until someone answers, so "works because Homebrew has it" can't come back unseen.

Rejected: macOS's own converters (they can't write Ogg Opus, and leave Windows out).

## Fix 3: agents know what Life ships

- A built-in skill, `files`: read, make and convert documents, sound and video with what Life ships, never the system's `python3`. A PDF is made with the `typst` package:
  no new command, no browser (tried on an empty home and a stock PATH: French and Thai, 6 s with Python's own download).
- `uv` and `ffmpeg` last on the agents' PATH on both systems, so the owner's own copy wins.
- `read_chat_history` with `chat: "mail"` lists his latest mail, newsletters too. No tool did: `search` needs words, leaves newsletters out and
  finds nothing until its first index is built.
- The hand-over text names a repeating time. The desktop skill names the access card and its checks.

Settled after plan review (`Plan: reshape`, all four blockers folded in above).

## Guard

`everyday-requests.test.ts` acts out requests on a made-up owner with the developer's programs hidden, through the tools an agent gets.
The outside-programs gate covers the code. Each package proves its own ffmpeg and `uv` before it ships.

A real model run (Claude Sonnet 5.6, in French, Life's tools alone, made-up mail, stock PATH): "send the last three rent receipts I got by
mail to Ana on Telegram" ended in one open card with the three PDFs and nothing sent, in 17 s.

## Milestones

- [x] Attachment reaches a draft on a clean profile · E01
- [x] Hunters' findings verified and ranked · E02
- [x] Confirmed top gaps fixed at the cause · E03
- [x] Clean-profile everyday requests in the release checks · E04
