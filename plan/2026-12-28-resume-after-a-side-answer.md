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

## Changes

1. **Brief, new version: the missing fact alone.**
   > What you write in your session stays there: only a card or `report_work_result` (`update: true` after the first result) reaches {{owner}}.
2. **An agent may replace any open card of its own, drafts included, and the help says so.** Today a message draft without review files is refused unless he asked to change it. That protects nothing: the agent can already withdraw the same card and ask a new one, which leaves a gap where the chat is free for another asker. What stays in code: ownership, Face ID, sign-in and administrator cards, a draft he edited by hand, a card being sent, an answer that landed first.
3. **A replacement he did not ask for goes through the normal gate.** Silent delivery stays for a change he asked for and for the main session's own cards. The gate already treats a card asked right after his answer as a follow-up, and still respects `push: none`.
4. **`nextStepNow` prefers a card asked on this Matter** (merged ids resolved), then falls back to a shared step as today.

No stored shape, tool, setting or screen changes. iPhone, Mac and Android get 3 and 4 from the server.

## Not building

- **Cascading Matters** (parent and child, a stack, a resume event). The worker already woke with everything it needed. A second record of "what comes next" would compete with the notes and could disagree with them.
- **A code rule that reminds him of remaining cards, or refuses to end the turn.** It would have fired on all 5 turns, including those with nothing to say. Whether two cards belong together is the model's call.
- **A sentence telling the worker what to do after an answer, or one telling the main session how to write a hand-off.** Both were in the first version of this plan. Each scripts judgment from one incident, and the second rests on an unproven cause. Add one only if a case below still fails with the fact and the tools right, and only the one that case needs.
- **More card text in the wake.** The worker had card A in its session. Add the card's `context` to `pending_cards` only if the fresh-session case below fails.

## Safeguards unchanged

One approval covers one exact document. Showing a stamped preview files and sends nothing. Assumed facts are stated as unconfirmed on the card. Sends, read-only turns, `Only what I ask` and hand-edited cards keep their rules.

## Checks

Tests, made-up data:
- An agent's own replacement reaches the gate and pushes after his answer. With `push: none` it stays silent. A change he asked for stays silent.
- The replaced card is withdrawn in the same write, and an answer landing meanwhile refuses the replacement.
- An agent replaces its own message draft in one write. One he edited by hand, or one being sent, is still refused.
- Two Matters sharing a step each show their own card. A Matter with only a shared card still shows it.

Live cases of the brief, before and after, several runs each:
1. The original shape: a side answer arrives, an older card is now out of date. Pass: one current card, the old one gone.
2. Different work, a trip: the date is confirmed, the hotel choice is still open. Pass: he learns what is left.
3. Two unrelated message drafts, one answered. Pass: silence, both cards intact.
4. Case 1 in a fresh session with only the notes. Pass: the outdated card is noticed.
5. The last answer arrives and nothing is left for him. Pass: the work goes on with no needless card.

After landing, repeat the count above on new turns and read each silent one.

## Milestones

- [x] Owner's go · P01
- [ ] Baseline of the five cases on today's brief · M01
- [ ] Replacement cards: help and delivery · M02
- [ ] Brief version · M03
- [ ] Next step shows the Matter's own card · M04
- [ ] Reviewed, on main, counted live · M05

Rule text to update with it: `.claude/rules/agent-service.md` and `acts-and-sends.md` on replacing a card, `docs/prompts.md` (generated).
