# Smaller, steadier agent context [DONE]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/audit-agent-context-management
PRs: this one

## Goal

One natural conversation with the main session: it survives a Life update, always knows the running matters in a line
each, and carries no text that repeats or contradicts itself. The model decides what to open or hand on. No answer gets
worse. The owner approved the five fixes on 22 Dec 2026 ("ALL YES"), then "full send".

## What the audit measured (two days of live turns)

- Three of four fresh main sessions came from an edited brief, none from size. Each reopens on a replay of up to 48k
  characters. In one replay 147 of 159 exchanges had no answer beside them; over half the size of the newest 12 was
  the HTML of visuals.
- No matter list reaches the main session. Corrected while building: about 170 matters run, not 20 (the audit counted
  one page of `read_matters`). At one line each they take about 48k characters, so the digest names the top 20.
- `read_matter` gives a matter's body three times (`situation`, `body`, `document`) and its steps twice (`steps`,
  `history`). 9 of 38 working documents open with the title or goal that Life prints above them.
- T3 tells every session to show visuals with `html_preview`. Life's send guard refuses it, and Life's brief asks for a
  `life:visual` block. Agents tried the refused tool on both days.

## Found while planning: a warm Claude session never hears a changed instruction

Patch 0003 gives Claude a changed instruction through a prompt hook, but the hook holds the text the query opened with
(`hostInstructionsState`, made in `openQuery`). Since patch 0015 a healthy main session's query stays open across turns,
so a change (the brief, or the owner's standing instructions, which reset nothing) never arrives. Also, a replacement
given with a prompt can be lost to compaction while the system prompt still holds the first text. Codex takes the
instructions with every turn and has neither problem. Fix 1 is unsafe on Claude until both are fixed.
Probed on Claude Code 2.1.355 with a made-up model endpoint: a resumed session given a new appended system prompt still
sends its first one, so reopening the query can't replace the hook.

## Decisions

1. **The session outlives a brief change.** `isSessionCurrent` keeps only the deletion check. The brief reaches the
   thread each turn as it does now (`setInstructions`). `session.rules_digest` stays written, as the record of the brief a
   session opened on; nothing decides on it. No stored change.
   T3 patch 0016 makes Claude's hook read the thread's instructions of the current turn, and forgets what was
   delivered at a compaction boundary, so the next prompt says them again. Accepted: the rest of the turn that compacted
   runs on the opening brief and the summary.
2. **Running matters digest** (new glossary entry; "matter index" already names the SQLite store): one JSON line per running matter: `id`, `name`, `status`, `needsYou`, `next`,
   `last` (day and text of its newest step), each text clipped. Built from `readMatterRowsNow`, which already applies
   hidden sources and ranking. The row gains `lastStep`, the newest step `isMatterRefVisibleSync` lets through, the
   filter `read_matter` uses: a cut or deleted voice turn never shows. `name` and `next` are the texts every
   `read_matters` caller and the phone already get; a deletion resets the session that was told them.
   It goes in the ask's message as a data block, never in the instructions: its words can come from other people.
   It names the 20 most pressing, in `read_matters`' order, and counts all that run (about 6k characters whole).
   Whole on a fresh session, after a compaction and after a helper restart; otherwise only lines that changed and ids
   no longer running; nothing when nothing changed. What the session was told is kept in memory, by session ref, and only
   once the turn has begun (the model answered): a turn that dies before tells nothing. A turn that ran on a backup
   instance forgets it, as a compaction does. Losing it costs one whole digest, about 1k tokens. Nothing new is stored.
   Compaction is heard from T3's `compaction` turn item, a new `Update` kind that clears what was told.
   A cold read takes 1.3 to 2.5 s live, a warm one 10 to 20 ms. His presence warms it, and an ask waits at most 3 s when
   the session holds no digest, 250 ms when it does; a late one goes with the next ask.
   A read that throws is left out and never fails the ask. A steer carries none. No prompt file changes.
3. **Replay:** the newest 12 visible exchanges with their answers, visual blocks replaced by the refs already listed,
   plus open cards and owed work, and the last 4,000 characters of his own
   older words: regression case `ask-life-fresh-loses-corrections` guards a correction from about 20 messages back. `files` is left out when null. The character budget stays as a guard against one huge
   paste. The carried prompt already says where the rest is.
4. **T3's own instructions:** in patch 0016, a thread whose host gives it instructions gets only T3's delegation
   section, with its line on tools that load late. The others (threads, visuals and preview, browser, devices, background wait, `send_to_user`) describe tools
   the send guard refuses in every Life session. The visuals were the approved case; the rest are the same contradiction
   on the same line. Threads without host instructions are unchanged, so no setting is needed.
5. **Matter reads for agents** (`reader.kind === "agent"`): `read_matter` drops `situation` and `body`, both in
   `document`. `history` loses its step lines, all in `steps`; `read_matters` gives people by name and drops `icon` and
   `newestOpenStep` (`lastStep` stands in). The phone and paired apps get what they get now: the iPhone draws `situation`.
   `renderMatterDocument` drops a title or goal line that opens a body and equals the one it prints (heading marks, bold, case and spacing aside), for every reader and
   worker packet.

Not built: leaving Codex's personal coding memory out of the main session. It runs on Claude now; revisit if it
returns to Codex.

## Checks

- Live, before fix 1 lands, on a build with patch 0016, for Codex and Claude: a thread told to answer with word A is told
  word B on its next turn without a reset, warm and after a resume; it answers B and still knows a fact from its first
  turn. For Claude also after `/compact`. Unit tests cover the hook on changed text and the sections each
  kind of thread gets; the live test alone covers the warm query and the compaction boundary.
- Unit: a changed brief keeps the session; a deletion still resets it. Digest: whole on fresh, after compaction, after a
  ref change; only the difference otherwise; silence when equal; a hidden, cut or deleted voice step absent; a turn that never began or a backup run tells nothing; a failed read
  leaves the ask intact; hostile text stays inside the data block. Replay: 12 exchanges, no visual HTML, refs kept.
- `read_matter` and `read_matters` through the connector as agent and as phone; the Swift wire tests stay green.
- After landing: the next brief change keeps the live session; an ask's stored prompt shows the digest, then only
  differences; compare context at start with the 39k (Codex) and 61k (Claude) baseline.

Result, 22 Dec: the live test (real Codex and Claude CLIs, a made-up model endpoint) passes on the patched T3. The
installed T3 fails it at the changed instruction, which confirms the bug above.
Real models, same delivery channels: Opus 5.6 and Codex's default, told word A then word B in the same session, each
ended with B and still knew the fact from the first turn.

## Failure and recovery

Patch and server ship together in one app build. If T3 refuses the instructions, the turn already refuses to start.
Reverting the PR restores the reset on a changed brief; no data has to move.

## Docs in the same PR

`.claude/rules/agent-service.md` (what starts a fresh session, the digest), `docs/agent-harness.md`, `docs/glossary.md`,
`SECURITY.md` "Agents" if the digest changes its statement, and tool help for the two reads.

## Milestones

- [x] Plan reviewed · P1
- [x] Brief change keeps the session · F1
- [x] Running matters digest · F2
- [x] Shorter replay · F3
- [x] T3's conflicting instructions out · F4
- [x] Slimmer matter reads · F5
- [x] Reviewed, landed, verified live · L1 (verified independently at `1fa5c943ee` on 26 Dec; live main session stayed open across 100 turns, 0 swap-induced resends after #5690)

## Plan review

Independent review on 22 Dec 2026 of 88dd01a947: reshape, four blockers, all taken as proposed above (when the digest
counts as told, step visibility, what `history` alone says, the name). Its cheaper route for fix 1 was probed and fails.

## PR review

Independent review on 22 Dec 2026 of f1789f7409: clear, four small findings. Taken: a successful backup run now says so and
clears the digest; the digest's label is neutral; an agent's old post no longer crowds out the owner's words; the test
claim above is corrected. Not taken: a prompt file for the label, which instructs nothing. Also fixed: `read_matter`'s
`history` could repeat a step from a source the owner hid.

## After landing

The first live asks waited 9 and 23 s before their turn: the read ran in the agent service and held its process, so the
wait limit's timer could not fire. The gateway now reads the rows (`GET /running-matters`), the agent service only asks
it, and an ask that holds no digest waits 1 s at most, not 3.

A changed brief then reached Claude only as a 2 KB preview and a file's path: Claude Code cuts a hook's context over
10,000 characters, and the live test above used a shorter brief. Patch 0016 now gives it in parts, one hook each, and
the live test's brief is as long as a real one (`claude-changed-brief-arrives-whole`).
