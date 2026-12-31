# Four more everyday powers for every user [REVIEWING]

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
- Only what this change added. A handle any card already has (`contactKeyOf`): nothing. Exactly one card with the person's exact name: the
  handle is added to it. Otherwise a new card with the name and the handle. No field is ever edited, replaced or removed, no card deleted.
- The directory write never waits on it or fails with it. The receipt's words say "also in Contacts", or why not (no permission: an `access` card with `contacts` asks for it).
- No new tool, setting or question: his words are the yes, as for `truth/`. The usage text macOS shows gains "and saves the ones you give it".
- A Windows computer has no Contacts app, and Google's grant is read-only (`contacts.readonly`). Widening it changes the consent every user sees, so
  Windows stays as it is and the receipt says so.

Check: a fake helper records what it is asked for each case above; a real run on a throwaway Mac account's empty Contacts, not his.

## 2. A first iMessage to a new number · P02

Today a draft to a handle with no chat is refused: `messagesApp` has no `opens`, and `send` needs a chat guid. WhatsApp's path has both.

- `opens(to)`: a phone written with its `+`, or a mail address, gives itself as the name; anything else none. `opensHint` says so. The card then shows the number, as a new WhatsApp chat's does.
- `send` with no chat: `send t to participant <handle> of (1st account whose service type = iMessage)`. Messages makes the chat; Life finds its guid by handle and waits for the row as today (`confirmed`).
- Never SMS: a number not on iMessage ends as Messages' own error, `not sent`, and the card opens again. Whether it is on iMessage can't be known before the send, so the card doesn't claim it.
- Files wait for the chat the first part made. Everything else on the card (one send, never retried, files hashed) is unchanged.

Check: with a made-up `chat.db` and a fake `osascript`: a chat that appears after the hand-over, one that never does (`may have gone`), error 22 (`not sent`), a name with no number (refused). The script compiles against the real Messages dictionary (`osacompile`), sending nothing.
A live first message is the owner's to send, on a card.

## 3. Mail from an account that is not Google's · P03

Today `mailSource` (Apple Mail's store, every account Mail has) sends through `gmailSend`, which refuses an address gog doesn't hold.

- `mailSource.send` picks by `from`: an account gog holds goes by Gmail as now; any other account Apple Mail has goes by Mail.app, told by `osascript`, in one file, as Messages.app is.
- The mail is what the card showed: sender, recipients, cc, subject, plain text, files. No signature, quote or tracking.
- A reply: Mail's own `reply` keeps the thread, with its content replaced whole by the draft's text; found by Message-ID in the account's mailbox. If Mail can't find it, `not sent`.
- Confirmed by the row in Mail's index in a Sent mailbox (sender, subject, time), else `may have gone`. Never retried.
- Permission: Automation, Life → Mail, asked by macOS at the first send, as for Messages. Formatting is refused for now: Mail's script takes plain text.
- No password, SMTP or new sign-in, so nothing new leaves the Mac that Mail doesn't send itself.
- Windows reads no other mail today, so it has nothing to send from.

Check: with a fake `osascript` and a made-up Mail index: each account kind goes its own way, an unknown sender is refused, a reply, two files of one name, no answer, no permission. The script compiles against the real Mail dictionary.

## 4. A file the signed-in site keeps on another address · P04

Today `read_signed_in_site` `save` takes a file of the card's exact origin alone. Shops and utilities often link a signed address on a storage host.

The danger: an agent, or words on the page, choosing an address that carries his data away, reaches his own network, or takes his sign-in along.

- `save` also takes an address elsewhere only when it is an `href` on the page shown now, or where a file address of the site itself redirects. An address the agent made up is refused.
- Life fetches it itself, outside the browser: no cookie, no referrer, no sign-in, GET, https on 443, every hop resolved to a public address and connected to that address (no private, loopback, link-local or metadata one), five hops at most, 10 MiB, 60 s.
- Kept only when it is a document by its first bytes and type: PDF, an image, a spreadsheet or Word file, plain CSV. Never a page.
- `shown` links elsewhere are given as file links with their host named, so an agent sees them. Opening a page elsewhere stays refused, and so does acting there.
- A file that needs the site's sign-in on its other address answers with a page or a refusal, and Life says so. Not solved here: sending his cookies to a second host.

Check: a local https server pair: a signed link is saved with no cookie seen by the other host; refused: an address not on the page, one that redirects to a private address, a name that resolves to one, a page, over the size, http.

## Rejected

- Asking for each contact on a card: he already said it.
- SMTP with the user's password: a secret to keep, for what Mail already does.
- Copying the site's cookies to a sibling address: his sign-in would leave the origin he approved.

## Written rules that change with it

`.claude/rules/acts-and-sends.md`, `AGENTS.md` ("Life acts in one place", "Sends"), `SECURITY.md` and its lists, `docs/tasks.md`, the glossary, tool texts and their approved drift. Each in its own PR.

## Milestones

- [ ] A number he gives also goes into Contacts · P01
- [ ] A first iMessage to a new number · P02
- [ ] Mail from an account that is not Google's · P03
- [ ] A file kept on another address · P04
