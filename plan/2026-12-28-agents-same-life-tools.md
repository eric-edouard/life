# Agents get the main session's Life tools [REVIEWING]

Created: 2026-12-28
Branch: t3/worker-life-tools

## Goal

An agent the main session starts can do in Life what the main session can, on the owner's words. Today it has his whole
computer but cannot tick a to-do. The owner's ruling of 28 Dec 2026: no separate permission levels for agents Life starts.
His yes covers the twelve shared writes only the main session lists, "as long as the agent quotes the words you gave it for
that task". Work a stranger's message alone started stays read-only, and sending does not change.

Success: he asks for work, the main session hands it to an agent, and that agent ticks the to-do, corrects the memory or
starts another agent itself. An agent with no words of his, or words he gave other work, is refused.

## What the code does now

- `SharedWrite.allowedAgentRoles` lists who gets a write. `change_setting` already lists `worker`, checked by
  `assignmentWordsOf`: `said` must be a verbatim quote of `assignment.said`.
- `assignment.said` is set only by a start on a matter. Words handed over with `forward_owner_ask_to_agent` (the usual way)
  and a new agent's starting words are not in it. So a worker is refused on most real work, `change_setting` included.
- `readForwardedOwnerAsk` reads one told ask as its assignment may: received here, on the current subject, not superseded,
  not deleted. `isTappedEntry` tells words Life wrote and he only tapped.

## Change

1. Add `worker` to eleven writes: `change_todo_item`, `correct_memory`, `delete_from_memory`, `save_owner_words_to_memory`,
   `change_directory_entry`, `apply_owner_instruction`, `change_registered_agent`, `remove_or_restore_life_appointment`,
   `change_local_chat_state`, `change_design`, `open_mac_setup_step`. No new tool, tier or setting.
2. `revoke_paired_app` stays with the main session. It needs words typed in the current message, and even the main session is
   refused on earlier ones. An agent only ever holds earlier words, so listing it would offer a tool that always refuses.
3. The worker's words are its assignment's starting words (as its turn reads them, `assignmentForTurn`) and every told ask
   `readForwardedOwnerAsk` lets it read. The quote stays verbatim. A new agent's start stores his words on its assignment.
4. A deletion (`consent`) never rests on words he only tapped, as for the main session.
5. `correct_memory` on a whole matter: allowed on a checked `said`. A paired agent on the connector has no `said`, so it stays
   refused.
6. Records name the agent: chat marks `from: "agent"`, the to-do ledger's why. An agent it starts gets his words with their
   thread entry, so the new agent can quote them too and its result reaches him.
7. A worker cannot change the main session or another standing role through `change_registered_agent`.
8. Update the rules, `SECURITY.md`, glossary, docs site, tool lists and digests that say "the main session alone".

## Kept in code, left to the model

Code keeps: the quote is his and belongs to this work, read-only turns get none of this, deletions preview first, sends only
through a card or his explicit ask of the main session, `bun life` writes refused in a shell. The model judges whether his
words ask for this change. No keyword check, per-tool allowlist or extra confirmation. A wide ask ("handle my inbox") lets the
agent act widely, as it does for the main session.

## Proof

Through the agent tool server with a real store, not by calling `run` alone:

- a handed ask lets a worker tick a to-do and correct a matter; a differently worded ask changes a chat mark
- refused: no words; words of another assignment; words of an earlier subject; a deleted ask; a paraphrase; tapped words for a
  deletion; a paired agent on a whole matter
- a `reads` turn lists none of the eleven; `sendNow` still refuses a worker
- an agent started by an agent can quote the same words
- existing `change_setting` cases still pass, typed-only refusal included

After landing: one real ask on the owner's instance.

## Milestones

- [ ] Plan review · P01
- [ ] Worker words, eleven tools, cases · P02
- [ ] Rules, security, glossary, public docs · P03
- [ ] Independent review and landing · P04
