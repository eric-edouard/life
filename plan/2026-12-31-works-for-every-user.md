# Everyday requests work on every computer, not only the developer's [IMPLEMENTING]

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

## Guard

One test file acts out everyday requests on a made-up owner with a clean HOME and stock PATH, through the same tool servers an
agent gets, and fails when a request needs anything Life does not ship. It runs with the server tests, so before release.

## Milestones

- [ ] Attachment reaches a draft on a clean profile · E01
- [ ] Hunters' findings verified and ranked · E02
- [ ] Confirmed top gaps fixed at the cause · E03
- [ ] Clean-profile everyday requests in the release checks · E04
