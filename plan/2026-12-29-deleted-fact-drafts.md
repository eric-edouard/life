# A draft goes with the fact it was written from [DRAFTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/deleted-fact-drafts
PRs: none yet

**Goal.** When the owner deletes a fact, a draft card recorded as resting on it can no longer be sent. It is withdrawn, its
asker may draw it again without the fact, and the deletion's preview counts it before he confirms.
Strict: memory deletion and sends. No new store, no migration, no new correction kind. Paths are under `apps/server/src/`.

## Causes

1. **Links are missed.** `dependentsOf` (`memory/corrections/deletions.ts:326`, `:356`) reaches a card by its id, its `subject` (one
   step) or a `life:` link in `context`, to what he named or a fact. The card's stored `matter`, a link to a reached unit and
   the draft's reply target are ignored. `planDeletion` never looks those cards up either (`memory/delete-from-memory.ts:500`).
2. **Preview and write differ.** The preview counts reached cards in every state, sent ones included (`delete-from-memory.ts:509`
   narrows only a saved line). The write withdraws only `open` ones (`memory/needs-owner/submit-owner-request.ts:106`), so a waiting or
   held card comes back later, sendable.
3. **A card can reopen with the fact.** `not sent:`, his Undo and a remainder card (`memory/owner-requests/owner-request-send.ts:82`,
   `:161`; `owner-request-after-answer.ts:161`) reopen or copy the draft without looking at deletions.
4. **A running turn still knows it.** `isSessionClearOfDeletions` stops an old session from resuming, but the turn already running can
   submit a new draft: `claim` (`agent-service/owner-requests/owner-request-asks.ts:488`) checks no deletion.
5. **The asker never hears.** `isWithdrawnForIt` (`memory/owner-requests/submitted-request-windows.ts:9`) leaves this withdrawal out, so nothing is redrawn.

## What a draft records

| Known on the card | Used as a link |
|---|---|
| `subject`, `life:` links in `context`, `matter`, `onMessage`, `replacesMessage`, `forwards.message` | yes |
| `recent` (the chat's last messages, stamped on every draft) | no: shown beside the draft, not proof it was used |
| `sourceVersions` | no: a digest, it names nothing |
| what the writer read through tools and did not link | not recorded |

An unlinked draft (some of the main session's, direct tasks', paired apps') **is never withdrawn by matching words**. The preview
lists the pending ones as `unlinkedDrafts` (ids), says they were not checked, and the model can read them and tell him. He can name
one to delete it. The `context` help will ask writers to link the records a draft's words came from, and say why.

## Decisions

- **D1 · Reach.** A card is reached by any "yes" link above, to a named ref, a reached fact, message or unit. By `matter` (merges
  followed): he named the matter, or a reached matter event (`matterEventsReachedOf`) is no newer than the card. A later event cannot have fed it.
  One extra redraw is the accepted cost. Lookup by matter uses the index's existing column.
- **D2 · His typed cards** are his own words: only naming one reaches it. A draft of an agent's that he edited is still reached, and counted.
- **D3 · Same count.** `reaches.cards` holds only what will be withdrawn. Inside `deletion-confirm.lock` → `owner-requests.lock` the
  reached cards are read again. A different set writes nothing and returns a new preview. A repeat of a deletion that already stands stays a success.
- **D4 · Never sendable again.** The `deleted` correction's existing `shown` list also gets `draft:<card id>` for every reached card, whatever
  its state (a new `shownKeyOf` key). `ownReadOf` (`submitted-requests.ts:74`) reads such a card, or a remainder of one, as withdrawn
  (`STEP_DELETED`) whenever it would otherwise be pending, dated at the later of the deletion and the reopening.
- **D5 · Running turn.** Inside `claim`, a worker's card is refused if he deleted anything since the turn began (`hasDeletedSince`), with the
  existing "End this turn" wording. Its next session starts fresh, on records read with the deletion applied.
- **D6 · Redraw.** `STEP_DELETED` joins `isWithdrawnForIt`, so the asker wakes. That event leaves out `question` and `onSilence` (`events/events.ts:520`),
  which may quote the fact. The packet also drops the agent's own wait `Reason` (`agent-service/assignments/packet-records.ts:252`) when he deleted anything since it was
  written. The matter document and card list already apply deletions (`visibleCardsOf`, `:365`).
- **D7 · Shown nowhere.** `isHiddenByDeletion` (`submitted-request-state.ts:399`) is also true for a `STEP_DELETED` withdrawal, as `docs/product.md` already promises.
- **D8 · Preview words.** `delete_from_memory` tells the model to say how many drafts go before he confirms. The confirmation card for a connected
  assistant adds "This also withdraws N cards." If the set changed by his tap, nothing is deleted and he is told: today
  `settlePendingDeletion` (`host/acts/pending-deletions.ts:227`) reports `deleted: true` for a mere preview.

## Every card that reaches the rule

| State when the deletion holds the lock | Result |
|---|---|
| open, waiting, held, sent back; past its deadline; hand-edited | withdrawn and counted |
| answered Send, queued or in flight | **his Send wins**: not counted, not stopped; D4 applies if it reopens |
| sent, or `may have gone:` | never touched |
| partly sent | what went stays; its remainder card cannot be sent |
| answered otherwise, seen done, already withdrawn | unchanged; D4 applies on Undo |
| his typed card; an unlinked draft; a source newer than the card | stays |

**Race.** The first line written under `owner-requests.lock` wins. Send first: it goes, and the confirm returns a new preview without that card.
Deletion first: his tap is refused as no longer open.

## Files

`memory/corrections/deletions.ts`, `memory/delete-from-memory.ts`, `memory/needs-owner/submit-owner-request.ts`, `memory/owner-requests/{owner-request-store,submitted-requests,submitted-request-state,submitted-request-windows}.ts`,
`agent-service/owner-requests/owner-request-asks.ts`, `agent-service/assignments/packet-records.ts`, `events/events.ts`, `host/acts/pending-deletions.ts`, `host/owner-requests/answer-result.ts`,
`host/http/tools/memory-correction-tools.ts`, the `context` help. Docs: glossary (deletion), product, `memory.md`, `acts-and-sends.md`.

## Tests: fail before, pass after

- Reach: a card on an older source of its matter, on a merged matter, linked to a unit, replying to the deleted message.
- Count: with one open, one waiting, one held and one sent card reached, the preview says 3, 3 are withdrawn, and none returns.
- Race: Send then deletion; deletion then Send; Send between preview and confirm gives a new preview and writes nothing.
- Reopening: `not sent:`, Undo and a remainder card are not sendable.
- Agent: a submit from a turn begun before the deletion is refused and the next turn's accepted; the wake and packet hold none of the deleted words.
- Shown: no `STEP_DELETED` card in the thread; the confirmation card gives the count; a changed set tells him nothing was deleted.
- Must pass before and after: typed card, sent card, newer source, unrelated card and same-words unlinked card stay; two concurrent confirms both succeed with one line.
  The unlinked card is newly listed. `personal/deletion-hides-derived.test.ts` gets the new key's case.

## Apps

- iPhone: no code change. The card leaves the thread, its chat and notifications. A saved line's sheet already says "This also withdraws N cards."
- Mac app: the same shared code and words as iPhone.
- Android: no code change. `MemoryReceipt.kt` has the same sentence.
- To verify while building: a card page open on screen during the deletion closes with the existing closed state on all three.

## Risks

- A writer that used a fact without linking it: listed, not caught. The help text improves this, code cannot prove it.
- D1 can withdraw a draft on a large matter that never used the deleted source. The preview shows it and the asker redraws.
- D5 refuses a worker's draft after any deletion, related or not. Cost: one more turn.
- The main session is not refused (it acts on his words in that turn), so a `sendNow` in the very turn he deletes could still carry the fact. **Reviewer: accept or refuse it too?**
- Files an agent wrote in its own folder, sources and backups keep the words, as today.

## Milestones

- [ ] Plan review · D01
- [ ] Reach, count, lock and reopening, with tests · D02
- [ ] Running turn, wake and packet, with tests · D03
- [ ] Preview words, hiding and docs · D04
- [ ] Independent PR review and landing · D05

## Owner's call

Should pending drafts with no recorded source be withdrawn on any deletion, or only listed? **Default: only listed.**
