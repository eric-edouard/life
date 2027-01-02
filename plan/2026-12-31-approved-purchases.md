# Approved purchases, with payment cards in the Life Vault [IMPLEMENTING]

Created: 2026-12-31
Updated: 2027-01-02
Branch: t3/life-pays-once
Work-Outcome: The owner approves one purchase on his phone and Life pays that seller that total once, with proof back in Life.

## Goal

The owner says "buy it", sees one card with the item, the seller and the exact total, approves it on his phone, and the purchase goes through with proof back in Life.

His rulings, 31 December 2026:

- "we have life vault already which should be the main entry point and if not in life vault we ask whatever password management app the user uses if they're OK to import into life vault then use it"
- "yes build it, cards in the vault too"
- On whatever makes checkout hard for the agent: "should we use the same flow that we have for CAPTCHA"
- 2 January 2027, on a card that named both: "Yes, go live" to `ask-pages` v14 (a shop checkout goes to the purchase card) and to the remaining risk that a shop which charges as the card is filled in could be charged again by Life’s click on Pay.

One approval covers one purchase: that seller, that item, up to that total. The model never sees or types a card. Words on a page never approve or change a purchase. Bank checks and captchas stay with him. The first real purchase needs his own approval.

## Facts checked

- Logins saved on the phone (`SavedLogins`, Android `SavedLoginsPage`), import from another password app (#3496, #6764) and the interactive sign-in browser (#5567) are on main. Import is offered in setup and Settings only.
- iOS 27.3's `ASImportableCredential` has `creditCard` with number, full name, expiry, verification number and card type (checked by the compiler). Android's importer has `CREDENTIAL_TYPE_CREDIT_CARD`. Which password apps send cards is not known. Both parsers drop cards on purpose today.
- iPhone: only the source app can start a transfer. Android: Life can start it.
- Life's sign-in browser refuses every page load and every request but a GET outside the card's origin, frames included, so an embedded payment form cannot load.
- `actOnSite` may click anything on an interactive card. Nothing in code ties a click to an approved total.
- `POST /admin/run` already has the shape needed: a secret from the phone over the Mac link, checks, his answer, one run, one outcome line that wakes the worker.

## Order of delivery

1. **Hand-over first.** The AI shops signed out, one purchase card, he opens the page on his phone, fills from the Vault, presses Pay himself, and says how it ended. Sections 1, 2, 4 and 7. This is an assisted purchase, not yet the goal.
2. **Life pays after his one approval.** Sections 3, 5 and 6, once the first purchase worked. This is the goal.

### State, 31 December 2026

- Landed: the shopping browser and its hand-over (#6821, `af20d40c33`). Not tried yet: a real shop, a phone, a second display.
- His pick on `dec_2846ec8dff54` (31 Dec 2026): A, "One sentence", with every other state drawn there. The words are in section 7.
- Landed: cards kept on both phones, brought from a password app or typed, in Your Vault (`VaultPage`), and import offered on a sign-in card with no login (#6827, `b6a72a2fdf`). The Mac app keeps none. Nothing reads a whole card yet.
- Landed: "Fill card", his pick A on `dec_64d707d177c4` (One tap) (#6849, `bfbcd48486`): `card-field.ts` finds the page's own card fields, both phones have the key. `bun run e2e:browser-sessions` shows it after a real hand-over: a payment company's frame, a covered field, part by part, and nothing once he left the screen.
- Tried on real Stripe forms, 31 December 2026: a one-page local shop with Stripe's published sample key and test card, in a shopping browser handed over. The payment form and the single card line fill in one tap, in about half a second, and Stripe calls the card complete. With number, expiry and code each in a frame of their own, one tap fills nothing (Chrome does not call the number's frame fully visible) and the way part by part fills all three. Not tried: a charge, a real shop's whole checkout, a real phone.
- The first purchase waits for a computer release and a phone build that hold #6849.

### What the first purchase uses

`life browser` (#6765) already is the signed-out browser of section 4, so the first purchase adds only `start --shop` (a hidden window), `hand` (one way to him) and the agent's instructions. The card is an ordinary "See my computer" card with "I paid" and "Didn't pay", and "Fill card" types his card into the page.

The picked purchase card, Life's own reading of seller, item and total, and the attempt that code enforces come with "Life pays" (P07): on a hand-over he reads the total and presses Pay himself, so a second card there would only repeat the page. Until then "never buy it twice" is an instruction, not code. P07 is built meanwhile and lands after the first purchase worked, with what that purchase showed. Windows waits: there "Remember the screen" can't tell this browser from his own Chrome.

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

- A `purchase` need and one `pays` option, asked only by a worker, on its own open assignment at full power, while it holds a shopping browser (section 4) at the shop's checkout.
- The worker points to the item row (`row`) and Pay (`button`) by their browser references. Life reads the row, normalises whitespace, checks the item, optional variant and quantity there and saves those words in `checkout.orderLine`. Life checks the enclosing list item or table row, otherwise the first block with a price. A duplicate or another priced sibling means a hand-over.
- The worker gives the exact total, amount in minor units and currency. Life must find the amount on Pay or in a visible total row. All such amounts must agree. Without an amount on Pay, any larger visible price means a hand-over. Labels can span elements and lines, with words after the total label. Subtotals and delivery offers do not count. The seller is the page host. Life checks total and confirmation phrases in English, French, German, Spanish and Italian. Pay must be visible and may still be disabled during review.
- Life keeps the address, the total, the button's words, every amount of money the page shows, and its own picture of the checkout with field values hidden. All of it is part of the card's version.
- The deadline is the browser's own end at the latest.
- Answered only by `POST /purchase` from his phone's app over the Mac link. Never `answer_request_for_owner`, silence, words, an agent, the main session or a connected app.

### 4. The AI shops signed out

- A shopping browser is Life's own browser with a fresh profile and nobody signed in. The worker finds the item, fills the cart and his delivery details, and reaches checkout there. No account means no saved card, so nothing it presses can charge one.
- Guest checkout is the normal route: one purchase card, no sign-in card.
- When the shop needs his account, his login is filled by Life from the Vault, on his Face ID, in that same browser. From that moment the worker never acts or reads in it again: he finishes with his hands (section 7).
- A priced link to the same shop may open a product. Enter checks the focused control and its form’s default submit button for a price. Code still refuses the worker's click or Enter on a control whose words hold an amount, or while a card field shows: an order "pay later" is a commitment too.
- Known limits, stated in `SECURITY.md`: an order button with no amount and no card asked is not recognised by code, and the agent's instructions forbid it. Interactive sign-in cards made for other work keep today's powers. An agent with his computer's own browser is outside this guard, as today.

### 5. Paying (server, `pay-by-his-word.ts`)

1. One payment at a time on the computer. Take exclusive control of the browser.
2. Check again: card version, deadline, assignment, power, address, the item's words, total, button and the page's amounts. If the checkout changes before an attempt, Life withdraws that card, wakes its assignment once and returns the untouched browser to that worker. `POST /purchase` returns 412 with a plain message. Other approval conflicts stay 409. Nothing was paid. The worker looks again and asks a fresh card or hands over. Life alone adds the previous approved total as `checkout.earlierTotal` to the version of a new card on that browser and assignment.
3. First find one fillable number, expiry and, when needed, code field. Otherwise hand over untouched. Under the owner requests' cross-process lock, check every earlier attempt, then record his answer and this attempt together (shop, item, amount, currency, time, card's last four digits), flushed to disk. This comes before any card value reaches the browser, since a page may charge as soon as a field is full. If the write fails, nothing is filled.
4. Fill the card, in the shop's own page or a frame of a payment company on a short list in code. Life checks the address before each value. It focuses, verifies and inserts on the named element in one synchronous call in its isolated world. Fill card uses the same insertion. Both check the value’s place afterwards. Clear emulated focus after inspection and entry and before handing over. Only a session Chrome has already discarded counts as cleared without a reset. Refuse hand-over if a reset fails.
5. Wait half a second after entry and check step 2 again. A difference closes the browser without a click, and the attempt reads `unknown`.
6. Give the same Pay element up to four seconds to enable. Recheck the approval and page before each try. Click once only when enabled. Never click again.
7. Read for up to 45 seconds. Only the original shop can prove `paid`. Pay and the card fields must be gone and a visible line must confirm the order or payment without a visible failure, refusal or pending payment. Search, navigation, item and total can remain. Return `bankCheck` while his bank app is asked, up to ten minutes; everything else `unknown` ("May have been paid"), a page that says the card was refused included.
8. An attempt with no outcome, or a bank check cut by a restart or the ten minutes, reads `unknown`.

An unsettled attempt (no result, `bankCheck` or `unknown`) blocks the same amount and currency at that seller across cards and assignments. A hand-over has no verified amount, so it blocks every purchase at that seller and any unsettled attempt there blocks a hand-over. A pending bank check must end first. After an uncertain result only the owner's answer in the phone or Mac app on a card from the same assignment settles the named attempt. Either “I paid” or “Didn't pay” settles it. No words, page, time, dismissal, restart or closed window settle it. A refusal names the blocking browser id and explains how to ask for that answer.

After the first card value, no page text, address or picture leaves the browser. The worker gets a receipt made of fields: seller, item, amount, currency and outcome. The order number comes from the confirmation mail alone.

### 6. Frames

- Any HTTPS subframe may load. Automatic entry goes only to the shop’s origin or a listed payment origin, checked on the field’s own frame. Before the click the top page must stay on the shop.
- After the one click another HTTPS page may open. A top page away from the shop, a newly visible foreign frame or a new tab or popup means `bankCheck`. Keep waiting through intermediate processing pages. Life never reads or acts inside that page or frame. Only confirmation on the original shop origin proves payment. Stop after ten minutes with `unknown`.
- On a locked Mac the shopping browser uses Chromium’s `--disable-frame-rate-limit` to keep visibility observations running. During automatic checkout Life scrolls the item, Pay, the number field and confirmation into view separately before checking each. A hidden, covered, faded or unreachable number field still fails. Fill card in the owner’s hands never scrolls to the number.
- Proven on 31 December 2026 in Life's own browser with a made-up card: typing into a nested frame of another site works over the pipe, with frames in their own process (attached sessions) and in the page's process (isolated worlds).

### 7. His hands, when checkout is hard

One way out for everything Life cannot do surely, instead of a rule per case: a captcha, a bank page asking a code, a checkout on the payment company's own site, a form or frame Life does not know, a total it cannot read one way only. It reuses "See my computer" (`showsComputer`, `computerFocus`, #5742), with no second way to show a screen.

- A shopping browser starts with its window minimised instead of headless, so the same page can be brought forward. Proven on 31 December 2026 in Life's own browser: starting it did not take the front, typing worked while minimised, and the page and its typed text were kept when shown.
- Life takes the browser from the worker, for good, brings it forward and opens the card on the page. From then on every tap is his: he checks the total and presses Pay himself. Life's code never presses Pay after a hand-over.
- "Fill card" on that screen, after Face ID, types his card into the fields the page names as a card's (`autocomplete`), or, when it can't tell them, the part he chose into the field he tapped (his pick A, One tap, 31 December 2026). It goes to `POST /computer-screen/card`, his phone's app over the Mac link only and only for the view it has open, and from there through the browser's own pipe, checked right before and after. Never through the screen's keyboard, which types into whatever window is in front. The card's values are in no clipboard.
- The worker can ask for the hand-over at any time before paying, by its own judgment. Code asks for it when a check in section 5 cannot be settled before the click.
- While he holds it, https pages of any site may load there, the top page included, since a hosted checkout and a bank page live elsewhere. It ends with his Done, his closing it, or the browser's end.
- No purchase card precedes `hand`. Under the owner requests lock, `hand` records the HTTPS host Life reads, browser id, assignment, time and kind `hand`, with no amount. No secure host or failed write or flush means no hand-over. Only local tests accept loopback HTTP.
- The ordinary “See my computer” card carries `purchaseReport: {attempt: <browser id>, outcome: "paid"}` on “I paid” and the same mark with `"notPaid"` on “Didn't pay”. An unanswered, dismissed or lapsed card leaves the attempt unknown. The same assignment can ask a fresh card naming that attempt.
- Never after an automatic click: a page that comes back may offer Pay again. Then only his bank's own app can finish it; anything else reads `unknown`. By hand or automatic is settled before any card value is released.
- Needs his computer unlocked and `host.screenOnPhone` on. Locked: the card offers the unlock that exists. Off: the card says so.
- Life's own browser joins the apps "Remember the screen" never reads, before any card is typed there.

### 8. Not in this change

- Wallets, recurring payments and card files.
- The locked-computer view of one browser tab (`plan/2026-12-30-life-browser.md`, D05). When it lands it can replace the screen here.

## Review of 31 December 2026

Verdict: reshape. Taken: worker paying around the card, attempt recorded before the click, no trust in "refused", frames proven first, the worker kept away from the page after payment, the need in the card's version, minor units.

Second review, same day: reshape, all four taken: no saved card within the worker's reach, the item checked again, the attempt recorded before the card is filled, a receipt made of fields. It agreed with the three refusals below.

Third review, same day: reshape, all three taken with its own fixes: the item tied to its order line, the Vault filling through the browser's pipe, no hand-over after an automatic click. Its order of delivery is taken too.

Not taken, with reasons:

- "Only shops with a verifiable order contract and provider idempotency." Shops offer a buyer none, so no purchase could pass. A shop that shows one total and charges another can do so to any buyer. He is told to use a low-limit card.
- "Tokenize on the phone." A shop's checkout takes a card number, not Life's token. He was told the card goes from his phone to his computer to the checkout, and said yes.
- "Never keep the security code." It is his own vault, behind Face ID on each use, and checkout needs the code.

## Input classes, each with a test

Allowed: his phone over the Mac link, the open card at its version, the asking worker's live checkout, unchanged total.

Refused: an agent, main session, connector or Mac link absent; a card asked by anyone but a worker; a read-only turn; a changed version, address, total or button; a hidden button or one still disabled at click time; a total that reads as another amount or currency, or as two amounts; a second submit, a second device, a retry after `unknown` on this or another card, assignment or restart; the attempt's write failing; a note, silence, Undo and a generic answer; the Mac app; zero and three decimal currencies and an amount readable two ways; a worker's click or Enter at a checkout; a kept sign-in; another item at the same price; a page that charges as a field fills; a receipt field holding a card value; a page that claims refusal; a hand-over with the computer locked, the screen setting off, the worker still reading, his closing without an answer, and an automatic click after it; card entry in a frame of a host not on the list; focus moved to another field; a top page that leaves the shop before the click; a worker's read or act during payment and its act after; a deadline passed; the browser closed.

Secrets: a made-up number, code, expiry and name appear in no response, error, log, record or read of the page.

## Proof

- Unit tests per class above. A synthetic shop with a payment frame on a second origin, in Life's real browser (`scripts/e2e`), for each outcome.
- Parsers on both phones with made-up cards.
- A hand-over end to end on the synthetic shop: a hosted checkout and a bank code, card filled from the phone, screen words empty of it.
- Pictures of each changed screen in light, dark and large text.
- One real purchase he approves.

### Browser proof

Set `LIFE_CHECKOUT_BROWSER` to the absolute path of Life’s Chrome for Testing executable. Run `LIFE_OWNER_DATA_DIR=$(mktemp -d) LIFE_STATE_DIR=$(mktemp -d) LIFE_CHECKOUT_MODE=synthetic tools/heavy.sh bun test scripts/e2e/browser/pay.test.ts`. Use `durability` for the real approval and failed write. The explicit online modes load Stripe with its published test key. `stripe` uses the minimised payment form, `single` the card line, `headless` the payment form without a window and `tapped` the split fields after hand-over on an unlocked Mac. Only a local click is counted. No payment intent is created.

## Files that must follow

`SECURITY.md`, `AGENTS.md` (Life acts in one place), `.claude/rules/acts-and-sends.md`, `docs/glossary.md`, `docs/product.md`, `docs-site` website sign-in pages, the ask pages and their prompt versions, the web-automation skill.

## Milestones

- [x] Plan review · P01
- [x] Screens picked by the owner · P02
- [x] Cards in the Vault and import when missing · P03
- [x] Shopping browser, fill and hand-over on the computer · P04
- [x] Review and landing · P05
- [x] First real purchase, by hand-over, approved by him · P06
- [ ] The purchase card, and Life pays after his one approval · P07
