# A card shows only the buttons its app can carry out [DONE]

Created: 2027-01-02
Updated: 2027-01-02
Branch: `t3/gate-actions-by-client-version`

## Goal

A card never shows a button the app showing it cannot carry out. When an update is what is missing, the card says so
before the tap and leads there. No refusal leaves the owner at a dead end. Reported on "Encrypt Life's files": Encrypt
answered "Not done: Open Encryption in Settings on your phone or Mac."

Also: the encryption offer waits until the move has the room it needs.

## What is true today

- Some options are carried out by the app itself, and a plain answer to them is refused (`pickProblemOf`):
  `open_encryption` (by id, asked by Life), `runsAdmin`, `showsComputer`, `signsIn`, `unlocksHost`, `verifiesOwner`.
- An app older than such an option draws it as a plain button and gets the refusal. Shipped apps can't be taught, so
  the computer has to shape the card at read.
- Apps send a fixed client name and version `1`, never their build.
- The Mac app draws `showsComputer` and `unlocksHost`, though those routes take the phone alone. It hides `runsAdmin`
  itself and says to use the phone.
- Both shipped apps open `[words](life://open?screen=settings/computer/updates)` written in a card's `context`.
- `readEncryption().canEncrypt` ignores free space. `StorageConversion.prepare` needs the size of Life's folder plus
  10 GiB and refuses after the tap.

## Decisions

1. **Apps say what they can do.** `_meta` `life/carriesOut` lists the acts an app can carry out. Not a build number: the
   computer would need a table of builds per platform and per act. An app that says nothing gets every act older than
   the list, so all but `open_encryption`. The list of what came before never grows.
2. **The computer shapes the card once, at read**, in `host/open-requests/card-for-app.ts`, for owner apps only. Agents
   and other clients read the card whole. An option the app can't carry out is left out, `recommended` with it, and the
   card's `context` opens with one line:
   - the app is too old: "Update Life on this phone first." (or "Mac") and a link to Updates.
   - only the phone may do it (`open_encryption`, `runsAdmin`, `showsComputer`, `unlocksHost`) and this is the Mac app: "Do this from Life
     on your phone."
   Everything else stays, "Not now" included. `cardVersion` is the stored card's, so the other answers still work.
3. **Before the read's `version`**, so an app that updates gets the whole card at its next read, never "unchanged".
4. Applied in `read_pending_owner_requests`, `read_life_conversation` (open cards, Life's own included),
   `read_matter` and `fetch`. Not `read_people_and_organizations`: the apps take only refs from it and draw the card from
   the thread's read.
5. **Every refusal says the next step**, for a tap on a card read before this, and for an app older than an older act.
6. **The offer waits for room**: free space at least Life's folder plus 10 GiB, the same rule as
   `StorageConversion.prepare`. Measured only when encryption is possible and was never offered. The measured need is
   remembered in the process, and measured again only once free space covers it. An offer already made stays: a
   withdrawn one would never come back.
7. **"Not now" is a button when there is no Later.** The apps hide a put-off option because Later stands in for it. A card
   with no return time has no Later, so the computer leaves the put-off role out and the button shows. Found on the old app:
   without Encrypt the card had nothing to tap.
8. **A notification never offers an app act.** Both apps leave it to the card; the encryption offer was the one missed.
9. No stored data changes. No setting, no new screen.

Skipped: reading builds from the voice server's heartbeats, a per-act minimum version, a new card kind for "update".

## Input classes of the new filter

| Caller | Says | Gets |
| --- | --- | --- |
| phone app, older than the list | nothing | card without `open_encryption`, with the update line |
| phone app, now | all acts | card whole |
| phone app, older than a later act | a shorter or unknown list | card without what it lacks |
| Mac app, old or new | nothing or all | as above, and never the phone-only acts |
| agent, other client, main session | anything | card whole, whatever it claims |
| `life/carriesOut` not a list | junk | read as said nothing |

It hides buttons and grants nothing: `pickProblemOf` and each act's own route check as before.

## Proof

- Server tests for each row above through the tool, a `cardVersion` answer with "Not now" on a shaped card, and `ifNot`
  kept across an app update.
- One gate reads both apps' sources: their lists equal the server's, so a new act cannot ship without them.
- Offer test: no room, no card; room, one card.
- An iPhone build from before the encryption button against a computer with this change, in a simulator with made-up
  data: no Encrypt, the update line, its link opens Updates, nothing moves.

## Known limit

An app built after the encryption button but before this list can do it and doesn't say so. It shows the update line until
its next build.

## Milestones

- [x] Plan review · P01
- [x] Server, tests, docs · S01
- [x] iPhone, Mac and Android say what they can do · A01
- [x] Older iPhone checked against the new computer · V01
- [x] Landed in #6961 and #6963 · L01
