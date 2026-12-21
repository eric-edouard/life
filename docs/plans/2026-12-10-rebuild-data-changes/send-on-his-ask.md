# Send on his ask (21 Dec 2026)

Stored-shape changes, all additive (no conversion):

- `requests-for-owner.jsonl` `answered.via` gains `"ask"`: the main session's own card answered at once on his explicit ask.
  Older lines keep `connector` or `session`.
- An owner card asked with `sendNow` gets its silent `delivered` line in the same append (as typed cards do).
- `instructions.jsonl` code effects gain `send-on-ask` and `ask-before-send`. No existing line carries them.
