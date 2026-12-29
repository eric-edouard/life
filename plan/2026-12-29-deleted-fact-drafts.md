# A draft goes with the fact it was written from [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/deleted-fact-drafts

**Goal.** When the owner deletes a fact, a draft card recorded as resting on it can no longer be sent, and the
deletion's preview says so before he confirms. Strict: memory deletion and sends. No new store, index, migration or
correction kind. Paths are under `apps/server/src/`.

## Causes

1. A card's matter, unit links and reply target were ignored, and the preview never looked those cards up.
2. The preview counted sent cards; the write withdrew only open ones, so a waiting or held card came back sendable.
3. `not sent:`, Undo and a remainder card reopened a draft without looking at deletions.
4. A turn already running could submit a new draft with the fact, and its asker never heard of the withdrawal.

## Decisions

- **Reach** (`cardsReachedOf`, pure, over the cards already read). A card is reached by its `subject`, `life:` links,
  `onMessage`, `replacesMessage`, `forwards.message`, `answersAsk`, or its matter when the **deleted source** is no newer
  than the card. `revises`, `merges` and `remainderOf` are the same draft, through the whole chain. His typed cards go only by name.
- **Never by matching words.** An open draft that recorded no source stays, is listed in `unlinkedDrafts` (outside the digest) and counted where he confirms.
- **Same count.** Open, waiting, held and sent-back cards are withdrawn. The set is read again under
  `deletion-confirm.lock` → `owner-requests.lock`: changed, nothing is written and a new preview returns. A repeat reads as already deleted.
- **Never sendable again.** The correction's `shown` gets `draft:<card>`; the read makes a reopened one withdrawn.
- **Workers.** `claim` refuses a card from a turn begun before a deletion and queues one wake in a fresh session.
  `STEP_DELETED` wakes the asker and is never steered into an older turn. One rule withholds `Reason`, `assignment.said` and the matter's waits from the packet.
- **The main session** wakes only on his words, so its own withdrawn card is not redrawn. Its `sendNow` in a turn begun
  before a deletion is **held**: the card stays open for his Send, checked until `send-started` (his ruling of 29 Dec 2026).
- **What he sees.** The server writes `cardLines`, shown as they are by the shared iPhone and Mac dialog, Android's and the
  confirmation card: cards withdrawn, whether he edited one, a message already being sent, drafts Life can't tell about.
  A tap on a confirmation card whose set changed is refused in `answer()` (`host/owner-requests/answer-result.ts`); a change
  after that is refused by `settlePendingDeletionByTap`. Both say nothing was deleted.

**Race.** The first line under `owner-requests.lock` wins. Send first: it goes and the preview names it. Deletion first: his tap finds the card closed.

## Proof

`cards-reached-by-deletion`, `delete-drafts`, `deleted-mid-turn` (real tick), `deleted-send-hold`, `pending-deletions`,
`delete-saved-line`, `deletion-hides-derived` tests; the shared wire fixture on Swift and Kotlin; pictures on iPhone, Mac and Android.

## Risks

- A writer that used a fact without linking it is listed, not caught. Asking writers to link needs a new
  `ask-pages` prompt version: the owner's call.
- A draft on a large matter may go though it never used the source. A worker is refused after any deletion: one more turn.
- Files an agent wrote, sources and backups keep the words, as today.

## Milestones

- [x] Plan review · D01
- [x] Reach, count, lock and reopening · D02
- [x] Running turn, wake, packet and send hold · D03
- [ ] Words on three apps, with pictures · D04
- [ ] Independent PR review and landing · D05
