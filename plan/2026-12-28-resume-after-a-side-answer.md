# After the owner's answer, the work comes back to him [IMPLEMENTING]

Created: 2026-12-28
Branch: t3/investigate-cascading-matters
Work-Outcome: When the owner answers one card and the same work still needs him, he gets one current card for what is left, with a notification, and never has to remember an older one.

## Goal

The owner, 28 Dec 2026: "why after having had the signature, then you didn't follow up on the previous matter". He asked for an investigation and a plan with `unhobble`. He read it and said "go".

## What happened

One worker, one Matter, one session throughout. The worker asked card A (three facts for a form, "then sign it by hand"). With A open, the owner asked Life to find and reuse his signature. The worker asked card B ("is this yours?"). He said yes. The worker woke within a second, with A, its notes and the remaining steps in front of it, saved the yes, set a wait and stopped. Card A stayed as it was, still telling him to sign by hand.

So nothing was forgotten and no parent work was lost. The failure is the last step: the worker knew what was left and the owner was not told.

## Causes, by evidence

1. **The worker said it where he does not look.** Its closing text in that turn was, in short, "the form is waiting on your details card". That text stays in the worker's own session. No notification or Life thread entry came after his answer. The brief never says closing text does not reach him. The turn before had the same split: its closing text named both things left, its report to his thread only the signature.
2. **The right act is hidden.** An agent may replace its own open card when the work changes (`revisedOf`, since #5466). The help for `revises` says an agent may do so only for a card the owner asked to change.
3. **The right act would have been silent.** `revisionDeliveryOf` delivers every replacement with no push, because "he asked for the change, he is looking at it". That is false when the agent replaces a card itself. Live: both such replacements so far (24 and 25 Dec) asked for a push and were delivered silently.
4. **The hand-off scripted the order.** The main session's `context` was six numbered steps: facts first, then stamp, then show. The worker's notes copied it ("after both cards"). Free to choose, it could have shown the finished, stamped form with its three assumptions stated, on one card. This probably contributed. It is not proven.
5. **The Matter named the wrong next step.** `nextStepNow` takes the first open card whose step the Matter shares. Two Matters shared a step, so this one showed the other's question, on his screen and in the worker's prompt. Not shown to have changed the outcome.

How often: 55 worker turns were woken by a card answer. In 5, an older card of the same work was still open at the end. All 5 ended with no new card and no word to him. At least 2 of those were separate messages, where silence was fine.

## Model cases (made-up data, Astra, the model of the incident; the real tool help)

The incident's shape: the signature's result was posted two minutes ago, the yes comes in, the older card still says to sign by hand. The model fixes the card every time. What fails is telling him: it asks for no notification.

| Brief | Tool help | He is notified |
|---|---|---|
| today's | today's | 1 of 10 |
| with the fact that session text stays there | corrected `revises` only | 1 of 10 |
| today's | first wording of what a silent replacement does, in `revises` | 12 of 16 |
| with that fact | the same | 11 of 16 |
| today's | the same squeezed into half a sentence | 2 of 16 |
| today's | said plainly in `push`, where the choice is made | 13 of 16 |
| today's | **landed: that sentence, the help around it cut to main's new 300-character limit** | **12 of 16** |

On the landed text (a last 15 characters around the sentence were cut after measuring): another job (a trip) is told 4 of 4; a small news item on a card he already has, and two unrelated drafts, stay silent 4 of 4 each. In a fresh session a card listed without its text was never noticed as out of date (0 of 3); listed with it, always (3 of 3).

So the tool help is the lever. The brief sentence of the earlier plan changes nothing and is dropped: no new prompt version.

## Changes

1. **The `push` help says what a silent replacement does.** The phone removes a withdrawn card's notification, so replacing a card with `push: none` takes away the only alert he had. The agent could not know that. `none` reads "learns of it only by opening Life".
2. **The `revises` help says what the code already allows.** An agent may replace its own open card when the work moved on, if it holds no message draft or carries review files, and any card the owner asked to change. No permission changes. (An earlier version of this plan also let an agent replace its own message drafts. The review showed it could undo his pending change or Stop, and no case needs it. Dropped.)
3. **An agent's own replacement goes through the normal gate, and stays visible meanwhile.** When a registered agent replaces a card the owner can see and did not ask to change, `revisionDeliveryOf` writes a hold already over instead of a silent delivery. `deliveryOf` reads that as visible with its push still to decide, so the card is on his screen at once and the gate decides on its next tick: by its existing order: a follow-up to his answer pushes at any level, unless asked `none` (his own `interrupt` still wins) or his `quiet` holds. Writing no line would hide the card for up to ten minutes. Unchanged, silent: a change he asked for, the main session's cards and a paired app's (no gate reads them). A draft with review files keeps the old card's time for "someone wrote since", so the gate dates an agent's replacement by when it was asked (`askedNowOf`): the final check found that #6383 had left this case silent.
4. **An agent is not woken by its own replacement.** `isWithdrawnForIt` already leaves out a replaced draft; it leaves out a replaced plain card too.
5. **`pending_cards` carries each card's `context`** on a full-power turn only, like its draft.
6. **`nextStepNow` prefers a card asked on this Matter** (ids are already resolved through merges), then falls back to a shared step as today.

No stored shape, tool, setting or screen changes. iPhone, Mac and Android get 3 and 6 from the server.

## Not building

- **Cascading Matters** (parent and child, a stack, a resume event). The worker already woke with everything it needed. A second record of "what comes next" would compete with the notes and could disagree with them.
- **A code rule that reminds him of remaining cards, or refuses to end the turn.** It would have fired on all 5 turns, including those with nothing to say. Whether two cards belong together is the model's call.
- **A sentence telling the worker what to do after an answer, how to choose `push`, or the main session how to write a hand-off.** Each scripts judgment from one incident.

## Safeguards unchanged

One approval covers one exact document. Showing a stamped preview files and sends nothing. Assumed facts are stated as unconfirmed on the card. Sends, read-only turns, `Only what I ask` and hand-edited cards keep their rules.

## Checks

Tests, made-up data:
- An agent's own replacement is visible at once, and the gate pushes it after his answer. With `push: none` it does not push; under his `quiet` it is held. Under Only what I ask a follow-up to his answer still pushes and any other replacement waits, as for every card. A change he asked for, a paired app's and the main session's replacement stay silent.
- The replaced card is withdrawn in the same write and does not wake its own agent. Every refusal of `revisedOf` still holds.
- `context` is in `pending_cards` at full power, and absent on a `reads` turn.
- Two Matters sharing a step each show their own card. A Matter with only a shared card still shows it.

Model cases, run by hand with the real tool help. In 1, 2 and 4 he must also be notified, by the card's push or a thread result:
1. The original shape: a side answer arrives, an older card is now out of date. Pass: one current card, the old one gone.
2. Different work, a trip: the date is confirmed, the hotel choice is still open. Pass: he learns what is left.
3. Two unrelated message drafts, one answered. Pass: silence, both cards intact.
4. Case 1 in a fresh session with only the notes. Pass: the outdated card is noticed.
5. The last answer arrives and nothing is left for him. Pass: the work goes on with no needless card.

After landing, repeat the count above on new turns and read each silent one.

## Milestones

- [x] Owner's go · P01
- [x] Baseline on today's brief · M01
- [x] Replacement cards: help and delivery · M02
- [x] Brief version: dropped, no effect measured · M03
- [x] Next step shows the Matter's own card · M04
- [x] Reviewed, on main (#6383) · M05
- [ ] Counted live, on new turns once the owner's Mac runs it · M06

Rule text to update with it: `.claude/rules/agent-service.md` and `acts-and-sends.md` on replacing a card.
