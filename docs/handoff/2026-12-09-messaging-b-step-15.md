# Messaging B, step 15: after Life.app runs B

Do this only once the live checkout is at B's merge and Life.app was restarted on it (its `bun life validate` accepts
`languages`). Full rules: `docs/plans/2026-12-08-chats-tab/spec.md` §6.1.

1. From the live checkout (never a worktree), find his 8 Dec words in that session's transcript (the session id and
   line numbers are in §6.1). If they are not there, write nothing: the morning mail asks him to say it himself.
2. Run the 19 `bun life change-directory-entry` writes, one at a time:
   - his entry: `languages: ["en", "fr"]`, `said` his line quoted in §6.1, verbatim;
   - each of the 18 contacts with `language: x`: `languages: [x]`, `said` "sure OK".
3. `bun life validate`; quote its run in B's wrap-up. No `language` key left means PR D can delete the parse-only fold
   and close its `debt` issue.
4. The morning mail says the writes were made, then asks him to pair his phone again (§5.1, §13).
