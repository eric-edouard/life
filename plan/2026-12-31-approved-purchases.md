# Approved purchases, with payment cards in the Life Vault [DRAFTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/approved-ticket-purchase
Work-Outcome: The owner approves one purchase on his phone and Life pays that seller that total once, with proof back in Life.

## Goal

The owner says "buy it", sees one card with the item, the seller and the exact total, approves it on his phone, and the purchase goes through with proof back in Life.

His rulings, 31 December 2026:

- "we have life vault already which should be the main entry point and if not in life vault we ask whatever password management app the user uses if they're OK to import into life vault then use it"
- "yes build it, cards in the vault too"
- On whatever makes checkout hard for the agent: "should we use the same flow that we have for CAPTCHA"

One approval covers one purchase: that seller, that item, up to that total. The model never sees or types a card. Words on a page never approve or change a purchase. Bank checks and captchas stay with him. The first real purchase needs his own approval.

## Facts checked

- Logins saved on the phone (`SavedLogins`, Android `SavedLoginsPage`), import from another password app (#3496, #6764) and the interactive sign-in browser (#5567) are on main. Import is offered in setup and Settings only.
- iOS 27.3's `ASImportableCredential` has `creditCard` with number, full name, expiry, verification number and card type (checked by the compiler). Android's importer has `CREDENTIAL_TYPE_CREDIT_CARD`. Which password apps send cards is not known. Both parsers drop cards on purpose today.
- iPhone: only the source app can start a transfer. Android: Life can start it.
- Life's sign-in browser refuses every page load and every request but a GET outside the card's origin, frames included, so an embedded payment form cannot load.
- `actOnSite` may click anything on an interactive card. Nothing in code ties a click to an approved total.
- `POST /admin/run` already has the shape needed: a secret from the phone over the Mac link, checks, his answer, one run, one outcome line that wakes the worker.

## Approach

### 1. Cards in the Vault (phone)

- iPhone: `SavedCards` beside `SavedLogins`, one Keychain item per card, this device only, Face ID or passcode on every read. Listing shows brand, last four digits and expiry only. Android: the same through its Keystore key.
- Number checked by length and Luhn, expiry not past. The security code is kept only when the source sends it or he types it.
- Import: both parsers keep cards beside logins, in the same review. Android's request adds the card type.
- No card sent: he adds it once, in a form with the system's card AutoFill.
- Never on the computer, in a backup, a record, a log or a notification.
- Settings lists cards with the logins, with delete.

### 2. Import when something is missing

- A sign-in card with no matching login, and a purchase card with no saved card, offer "Bring it from your password app". It opens the import that exists, then returns to the same card with the new match shown. Nothing new is imported silently.

### 3. The purchase card (server)

- A `purchase` need and one `pays` option, asked only by a worker, on its own open assignment at full power, while it holds an interactive signed-in browser at the shop's checkout. Refused on a sign-in he chose to keep, so no card value reaches a kept profile.
- The worker gives the item, the amount in minor units, its currency, the total exactly as the page writes it, and the pay button's reference. Life reads the rest itself. The seller is the page's host. That total must be visible on the shop's own page and read as exactly that amount and currency; a text Life cannot read one way only is refused. The button must be visible and enabled, and any amount on it must be the total.
- Life keeps the address, the total, the button's words, every amount of money the page shows, and its own picture of the checkout with field values hidden. All of it is part of the card's version.
- The deadline is the browser's own end at the latest.
- Answered only by `POST /purchase` from his phone's app over the Mac link. Never `answer_request_for_owner`, silence, words, an agent, the main session or a connected app.

### 4. No paying around the card

- On an interactive card, code refuses a worker's click or Enter while the page shows a card field, a payment company's frame, or on any control whose words hold an amount of money. The refusal says to ask a `purchase` card. Building the cart and reaching checkout stay open.
- Known limit, stated in `SECURITY.md`: a shop's one-tap purchase with a card saved there and no amount on the button is not recognised by code. The agent's instructions forbid it. An agent with his computer's own browser is outside this guard, as today.

### 5. Paying (server, `pay-by-his-word.ts`)

1. One payment at a time on the computer. Take the browser from the worker, for good: it never reads or acts in it again.
2. Check again: card version, deadline, assignment, power, address, total, button and the page's amounts. Any difference: nothing is filled, the card says why, the worker may ask a new one.
3. Fill the card, in the shop's own page or a frame of a payment company on a short list in code. Frame, address and focus are checked before each value and the value's place after it.
4. Check step 2 again. A difference clears the fields and closes the browser.
5. Record his answer and the attempt (shop, amount, currency, time, card's last four digits), flushed to disk, before the click. If that write fails, nothing is clicked.
6. Click pay once. Never again, whatever happens.
7. Outcomes: `paid` only when the checkout is gone and the shop shows a confirmation; `bankCheck` while his bank app is asked, up to ten minutes, the browser kept open for it; everything else `unknown` ("May have been paid"), a page that says the card was refused included, with the page's words shown.
8. On a restart, an attempt with no outcome reads `unknown`.

An `unknown` attempt blocks another purchase of the same amount at that shop, on any card or assignment, until he says on the card that it was not paid. The page's words never free it.

The worker gets a receipt, never the browser: the final page's words with every card value taken out, its address without its query, and Life's picture of it.

### 6. Frames

- Cards of `interactive` sign-ins load frames of the listed payment companies from the start, since a checkout that failed to load does not recover. No card value exists in the browser then.
- From the click to the outcome, frames of any https site may load and send, for bank checks. The top page stays on the shop's origin throughout.
- Proven on 31 December 2026 in Life's own browser with a made-up card: typing into a nested frame of another site works over the pipe, with frames in their own process (attached sessions) and in the page's process (isolated worlds).

### 7. His hands, when checkout is hard

One way out for everything Life cannot do surely, instead of a rule per case: a captcha, a bank page asking a code, a checkout on the payment company's own site, a form or frame Life does not know, a total it cannot read one way only. It reuses "See my computer" (`showsComputer`, `computerFocus`, #5742), with no second way to show a screen.

- The browser of an `interactive` sign-in starts with its window minimised instead of headless, so the same page can be brought forward. Proven on 31 December 2026 in Life's own browser: starting it did not take the front, typing worked while minimised, and the page and its typed text were kept when shown.
- Life takes the browser from the worker, for good, brings it forward and opens the card on the page. From then on every tap is his: he checks the total and presses Pay himself. Life's code never presses Pay after a hand-over.
- "Fill card" on that screen, after Face ID, types the number, expiry or code he chose into the field he tapped, through the view's existing `text` input. No new route. The card's values are in no clipboard.
- The worker can ask for the hand-over at any time before paying, by its own judgment. Code asks for it when a check in section 5 cannot be settled before the click.
- While he holds it, https pages of any site may load there, the top page included, since a hosted checkout and a bank page live elsewhere. It ends with his Done, his closing it, or the browser's end.
- The attempt is recorded before the hand-over. He says how it ended: paid, or not paid. With no answer it reads `unknown`, and blocks as in section 5.
- After an automatic click, a hand-over serves the bank's check only, on the same attempt.
- Needs his computer unlocked and `host.screenOnPhone` on. Locked: the card offers the unlock that exists. Off: the card says so.
- Life's own browser joins the apps "Remember the screen" never reads, before any card is typed there.

### 8. Not in this change

- Wallets, recurring payments and card files.
- The locked-computer view of one browser tab (`plan/2026-12-30-life-browser.md`, D05). When it lands it can replace the screen here.
- One card for a shop he already stays signed in to: it needs his ruling on acting in a kept sign-in. Until then a purchase starts with a sign-in card.

## Review of 31 December 2026

Verdict: reshape. Taken: worker paying around the card, attempt recorded before the click, no trust in "refused", frames proven first, the worker kept away from the page after payment, the need in the card's version, minor units.

Not taken, with reasons:

- "Only shops with a verifiable order contract and provider idempotency." Shops offer a buyer none, so no purchase could pass. A shop that shows one total and charges another can do so to any buyer. The bank's own check shows him the amount, and he is told to use a low-limit card.
- "Tokenize on the phone." A shop's checkout takes a card number, not Life's token. He was told the card goes from his phone to his computer to the checkout, and said yes.
- "Never keep the security code." It is his own vault, behind Face ID on each use, and checkout needs the code.

## Input classes, each with a test

Allowed: his phone over the Mac link, the open card at its version, the asking worker's live checkout, unchanged total.

Refused: an agent, main session, connector or Mac link absent; a card asked by anyone but a worker; a read-only turn; a changed version, address, total or button; a hidden or disabled button; a total that reads as another amount or currency, or as two amounts; a second submit, a second device, a retry after `unknown` on this or another card, assignment or restart; the attempt's write failing; a note, silence, Undo and a generic answer; the Mac app; zero and three decimal currencies and an amount readable two ways; a worker's click or Enter at a checkout; a kept sign-in; a page that claims refusal; a hand-over with the computer locked, the screen setting off, the worker still reading, his closing without an answer, and an automatic click after it; a frame of a host not on the list; focus moved to another field; a top page that leaves the shop; a worker's read or act during payment and its act after; a deadline passed; the browser closed.

Secrets: a made-up number, code, expiry and name appear in no response, error, log, record or read of the page.

## Proof

- Unit tests per class above. A synthetic shop with a payment frame on a second origin, in Life's real browser (`scripts/e2e`), for each outcome.
- Parsers on both phones with made-up cards.
- A hand-over end to end on the synthetic shop: a hosted checkout and a bank code, card filled from the phone, screen words empty of it.
- Pictures of each changed screen in light, dark and large text.
- One real purchase he approves.

## Files that must follow

`SECURITY.md`, `AGENTS.md` (Life acts in one place), `.claude/rules/acts-and-sends.md`, `docs/glossary.md`, `docs/product.md`, `docs-site` website sign-in pages, the ask pages and their prompt versions, the web-automation skill.

## Milestones

- [ ] Plan review · P01
- [ ] Screens picked by the owner · P02
- [ ] Cards in the Vault and import when missing · P03
- [ ] Purchase card and payment on the computer · P04
- [ ] Review and landing · P05
- [ ] First real purchase, approved by him · P06
