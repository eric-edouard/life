# B-CARDS data changes

Derived stores only; nothing in `memory/`, the archive, `imports/` or `truth/` changes shape. No migration, no
backfill: each store is rebuilt from its JSONL on first open by the new code.

- `derived/memory/index.sqlite`: `user_version` 3 → 4.
  - `decision_cards.is_settled_raw` → `is_settled`: the one card fold's settlement (`isSettledOf`), no longer a SQL
    rule (a failed send's card now settles). `has_act` and `latest_seq` dropped (no reader).
  - `decision_cards.chat_key` → `channel`, `chat` (raw); the canonical chat key is applied at read, index
    `(channel, chat)`.
  - New `decision_acts (card, act, at)`, index `(at desc, card desc, act desc)`: the acts his answers did outside Life
    (`sent`, `added`, `ran`), kept by the card fold; read by `readCardActs`.
