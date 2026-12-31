# Four more everyday powers for every user [IMPLEMENTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/four-new-powers

## Objective

Close the four gaps left open by `2026-12-31-works-for-every-user.md` (its 8, 11, 12 and 13). The owner chose "All four" on a Life card on
31 Dec 2026, which described each one as below. Four PRs, one power each, in this order.

What the card promised, and so the limits: a new number "would also go into the phone's contacts"; a first iMessage, "you still approve each
message"; mail from the other accounts Life reads; the invoice kept on another address, "needs careful design".

## 1. A number he gives Life also goes into Contacts · P01

Today `changeDirectoryEntry` writes `truth/` alone. Contacts is opened read-only (`sources/contacts/contacts.ts`).

- After a person's `phone`, `whatsapp` or `email` is added by his words through `changeDirectoryEntry`, Life saves that handle in the Mac's
  Contacts through the permissions helper (`life-eventkit contacts save`, JSON on stdin, as `reminders` does). iCloud carries it to his phone.
- Only what this change added to a person (what the entry holds after, less what it held before), never to `me` or an organization. A
  `whatsapp` handle counts only when it is a phone number, never a network id (`…@s.whatsapp.net`, `@lid`).
- A handle any card already has, by Contacts' own matching: nothing. Else the one card holding another handle this person already had. Else the one
  card of exactly this full name, two words or more: a "Sam" is never added to some other Sam's card. Else a new card in the default account, the one that syncs.
  No field is ever edited, replaced or removed, no card deleted.
- The directory write never waits on it or fails with it. The receipt's words say "also in Contacts", or why not (no permission: an `access` card with `contacts` asks for it).
- No new tool, setting or question: his words are the yes, as for `truth/`. The usage text macOS shows gains "and saves the ones you give it".
- A Windows computer has no Contacts app, and Google's grant is read-only (`contacts.readonly`). Widening it changes the consent every user sees, so
  Windows stays as it is and the receipt says so.

Check: a fake helper records what it is asked for each case above; a real run on a throwaway Mac account's empty Contacts, not his.

## 2. A first iMessage to a new number · P02

Today a draft to a handle with no chat is refused: `messagesApp` has no `opens`, and `send` needs a chat guid. WhatsApp's path has both.

- `opens(to)`: only the exact handle Messages files a chat under, `+` and digits or a lower-case mail address; `opensHint` says so. Any other spelling (`+33 6 …`) is refused at the ask, so the chat Messages makes is found by the same key. The card then shows the number, as a new WhatsApp chat's does.
- The handle and the words reach the script as arguments, never as script text.
- `send` with no chat: `send t to participant <handle> of (1st account whose service type = iMessage)`. Messages makes the chat; Life finds its guid by handle and waits for the row as today (`confirmed`).
- Never SMS: a number not on iMessage ends as Messages' own error, `not sent`, and the card opens again. Whether it is on iMessage can't be known before the send, so the card doesn't claim it.
- The first part, a file when there is one, makes the chat; the rest goes into the chat it made. Everything else on the card (one send, never retried, files hashed) is unchanged.

Check: with a made-up `chat.db` and a fake `osascript`: a chat that appears after the hand-over, one that never does (`may have gone`), error 22 (`not sent`), a name with no number (refused). The script compiles against the real Messages dictionary (`osacompile`), sending nothing.
A live first message is the owner's to send, on a card.

## 3. Mail from an account that is not Google's · P03

Today `mailSource` (Apple Mail's store, every account Mail has) sends through `gmailSend`, which refuses an address gog doesn't hold.

- `mailSource.send` picks by `from`: an account gog holds goes by Gmail as now; any other account Apple Mail has goes by Mail.app, told by `osascript`, in one file, as Messages.app is.
- `from` must be one of the addresses Mail itself lists for an enabled account, asked again right before the send: Mail quietly uses its default account for one it doesn't know.
- The mail is what the card showed: sender, recipients, cc, subject, plain text, files. No signature, quote or tracking. What the outgoing message holds is read back before it is sent; any difference and it is thrown away, `not sent`.
- A reply: Mail's own `reply` keeps the thread, with its content replaced whole by the draft's text; found by Message-ID in the account's mailbox. If Mail can't find it, `not sent`.
- Confirmed by a new row of Mail's index, stored after the hand-over, with that sender, subject and every recipient, in any mailbox: folder names differ by language. Else `may have gone`. Never retried.
- A stored mail with no Message-ID can't be replied to this way: refused at the ask.
- Permission: Automation, Life → Mail, asked by macOS at the first send, as for Messages. Mail's script takes plain text, so `takes` hears the draft's `from` and offers formatting for a Google address alone.
- No password, SMTP or new sign-in, so nothing new leaves the Mac that Mail doesn't send itself.
- Windows reads no other mail today, so it has nothing to send from.

Check: with a fake `osascript` and a made-up Mail index: each account kind goes its own way, an unknown sender is refused, a reply, two files of one name, no answer, no permission. The script compiles against the real Mail dictionary.

## 4. A file the signed-in site keeps on another address · P04

Today `read_signed_in_site` `save` takes a file of the card's exact origin alone. Shops and utilities often link a signed address on a storage host.

The danger: an agent, or words on the page, choosing an address that carries his data away, reaches his own network, or takes his sign-in along.

- `save` also takes an address elsewhere only when it is, character for character, a link of the last page Life read there (kept by Life, not the page; cleared by the next open, act or
  close), or where a file address of the site itself redirects. The browser's guard already pauses every request, a redirect's included (`redirectedRequestId`), so it names that address. With a kept sign-in there is no page read before, so only the redirect.
- Built tighter than planned: the worker gets a name for each such link (`file-…-1`) and its host, never the address, so it can't give one at all. A kept sign-in's
  pages list them too, since "Stay signed in" always reads that way.
- Only links he could see count: not transparent, zero-sized or off the page. They are given with their host, apart from the site's own, 40 at most.
- Life fetches it itself, outside the browser: no cookie, no referrer, no sign-in, GET, https on 443, no user or password in the address. One lookup per hop; every address
  it gives must be public, and the connection goes to that same address with the certificate checked for the name, so a second lookup can't move it. Five hops, 60 s, 10 MiB counted on what is received, nothing decompressed (`accept-encoding: identity`, an encoded answer refused).
- Public means none of the special ranges, IPv4 and IPv6: loopback, private, link-local, 100.64/10, 0/8, 192.0.0/24, 198.18/15, multicast and reserved; `::`, `::1`, fc00::/7, fe80::/10, ff00::/8, and any form carrying an IPv4 address (mapped, NAT64, 6to4).
- Kept only when its first bytes say PDF, JPEG, PNG or an Office file (a zip holding `[Content_Types].xml`). Never a page, SVG, script or plain text.
- Opening a page elsewhere stays refused, and so does acting there.
- A file that needs the site's sign-in on its other address answers with a page or a refusal, and Life says so. Not solved here: sending his cookies to a second host.

Check: a local https server pair: a signed link is saved with no cookie seen by the other host; refused: an address not on the page, a link gone after the next open, a hidden link, one that redirects to a private address or to http, a name with one private address among public ones, each special range, a page or SVG named `.pdf`, over the size, an encoded answer.

## Review

A fresh reviewer read `34722f52f2` and said reshape. Taken: the wrong-card and network-id cases, the exact handle, the sender check, the confirmation without folder names, the redirect, the address ranges, the exact links and the file types above.
Changed from its proposal: text before files for a new chat (not needed, whichever part goes first makes it).

## Rejected

- Asking for each contact on a card: he already said it.
- SMTP with the user's password: a secret to keep, for what Mail already does.
- Copying the site's cookies to a sibling address: his sign-in would leave the origin he approved.

## Written rules that change with it

`.claude/rules/acts-and-sends.md`, `AGENTS.md` ("Life acts in one place", "Sends"), `SECURITY.md` and its lists, `docs/tasks.md`, the glossary, tool texts and their approved drift. Each in its own PR.

## Milestones

- [x] A number he gives also goes into Contacts · P01
- [x] A first iMessage to a new number · P02
- [ ] Mail from an account that is not Google's · P03
- [x] A file kept on another address · P04
