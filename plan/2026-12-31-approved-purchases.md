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

- A `purchase` need and one `pays` option, asked only by a worker, on its own open assignment at full power, while it holds an interactive signed-in browser at the shop's checkout.
- The worker gives the item, the total, its currency, and the page's own elements showing the total and the pay button. Life reads the rest itself: the seller is the page's host, the total element must read as exactly that amount, the button must be visible and enabled. Life keeps the address, both texts and its own picture of the checkout, taken with every field's value hidden. The card shows Life's reading, not the worker's words, except the item.
- The deadline is the browser's own end at the latest.
- Answered only by `POST /purchase` from his phone's app over the Mac link. Never `answer_request_for_owner`, never with words, never by an agent, the main session or a connected app.

### 4. Paying (server, `pay-by-his-word.ts`)

1. One at a time per card. Take the browser from the worker: reads and acts are refused from here.
2. Check again: card version, deadline, assignment, power, origin, address, total text, button text. Any difference: nothing is filled, the card says why, the worker may ask a new one.
3. Record his answer.
4. Fill the card in fields marked by the standard `autocomplete` names or by known field names, only in the shop's own page or a frame of a payment host on a short list in code. The top page and focus are checked right before each value.
5. Read the total and button again after filling. Changed: clear the fields and stop.
6. Click pay once. Never again, whatever happens.
7. Outcome, one line on the card: `paid` (the page left checkout and shows a confirmation the worker can read), `refused` (the page says so and shows the form again), `bankCheck` (waiting for his bank app, up to ten minutes), `unknown` ("May have been paid. Check before trying again."). Only `refused` allows a new card without his word.

While paying, the browser guard also lets frames load over https, and lets those frames send. The top page stays on the shop's origin. Outside paying, the guard does not change.

The worker then reads the final page, with any card number removed, and reports the proof. After a payment starts, no act is ever allowed again in that browser.

### 5. Not in this change

- Checkout pages hosted on the payment company's own site, guest checkout without a sign-in, bank codes typed into a page, Apple Pay, wallets, recurring payments and card details on the Mac app. Each is refused with its reason.
- A kept sign-in stays read only, so a purchase at a shop starts with a sign-in card and then the purchase card. Making it one card for a known shop needs his ruling on acting in a kept sign-in.

## Input classes, each with a test

Allowed: his phone over the Mac link, the open card at its version, the asking worker's live checkout, unchanged total.

Refused: an agent, main session, connector or Mac link absent; a card asked by anyone but a worker; a read-only turn; a changed version, address, total or button; a hidden or disabled button; a total that reads as another amount or currency, or as two amounts; a second submit, a second device, a retry after `unknown`; a frame of a host not on the list; focus moved to another field; a top page that leaves the shop; a worker's read or act during payment and its act after; a deadline passed; the browser closed.

Secrets: a made-up card number appears in no response, error, log, record or read of the page.

## Proof

- Unit tests per class above. A synthetic shop with a payment frame on a second origin, in Life's real browser (`scripts/e2e`), for each outcome.
- Parsers on both phones with made-up cards.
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
