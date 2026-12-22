# Remove the Mac dictation helper (voice-quiet) [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/nuke-voice-quiet

## Goal

The owner's decision of 22 Dec 2026: stop leaving Mac dictation out of the pendant's recordings, and stop calling the rest "quiet". Success: `apps/voice-quiet` no longer exists, pendant audio never waits for the Mac's word, Mac dictation is transcribed and read like any speech, and each conversation still gets its voices read.

## What it does today

1. Reports which apps hold the microphone. The voice server turns that into quiet ranges, and holds audio until the Mac vouches for the time (up to 2 hours of silence).
2. Runs the voice server's one remaining model call over a socket: who each voice is (`intelligence/voices-call.ts`): live, phone, media or announcement, whether it talks with the owner, the name heard. Memory (`unit-words.ts`), its voice naming and the naming queue use the answer. Titles and recaps ended with prompt version 12.
3. Holds off idle sleep on power.

The socket dates from a server on another machine. Both now run on one Mac.

## Approach

Two PRs, in order. An independent review on 22 Dec blocked the first draft; its six findings are settled here.

### PR 1: the voice server runs its own call

- One small function in `apps/server/src/models` runs a structured call: system, prompt, JSON schema, engine, model, effort. It is built from the parts that exist (`codexVoiceArgsOf`, `resolveManagedCodex`, `verifyCodexBinary`, `duringCodexUse`, `withCodexCatalog`) and the Claude flags the helper uses now. It does not use `askOnce`, `llmFor` or `readEngine`.
- It returns the raw output, and the voice server's `macAnswer` keeps reading it. So signed out and limit reached still mean wait. A Codex update in progress (`CodexBusyError`) and a missing Claude or Codex program also mean wait, under the `auth` reason so the wire stays unchanged.
- It runs in its own temporary folder, removed at the end, so no transcript text stays on disk.
- `.fallowrc.json` lets the server's entry file import this one entry of `models`. The voice rules name the exception.
- Engine: always voice's own switch (`switches().engine`: claude or codex), never Life's engine. An OpenRouter Life never sends voices to a paid API.
- Codex sign-in: the same home as today (`voiceCodexHome`: the linked one, else the existing `voice-quiet/codex`). No login moves.
- Claude: Life's own login (`readClaudeLoginDir`, else the default login). `claudeToken`, its command and its status go. Find the program where the helper looked (`~/.local/bin`, Homebrew), because launchd's PATH has neither.
- Keep the queue of 4, the timeout and the hold after a sign-out or limit. Delete the late answers and calls left from an earlier socket: a restarted server simply asks again.
- Start point: some installs never had this call working (Claude without the separate token, and Windows), so their whole archive is due. An additive nullable column on `processing_switches` is set to the time of the migration only where no run was ever valid. Where it is set, only conversations that end after it are read, in both the new-words and the waiting branch of `runDue`. Null is no bound: an install where the call works owes nothing less. v0.17.0 ignores the column.
- A timeout kills the whole process group.
- Windows: stays without this call in this change, by an explicit platform check now that no socket implies it. Its own PR can turn it on.
- The helper still reports dictation, and ignores model calls because none is sent.

### PR 2: the helper and dictation exclusion go

- From PR 1's review: on SIGTERM the voice server ends its running model calls before it exits.
- Delete `apps/voice-quiet`, its job, packaging, signing, CI, health map and docs, the socket and protocol, the watermark in every reader (cutter, claims, Hey Life previews, button presses, thin-phone labels, voice excerpts, owner-voice clips) and the dictation app lists.
- Stop the retired `quiet` job by name in `voiceStart`, `voiceStop` and before the early return of `voice start --refresh`, so a Mac that has only that job is cleaned too. Then remove `outbox.json`, `codex-runtime` and `claude-usage.json`. `secrets.json` and `codex` stay: other tokens and the login live there.
- Keep stored Mac ranges and `touchesQuiet`, so past dictation stays unread and unbilled. A dictation still open at the update, or one waiting in the deleted outbox, has no range and will be read: minutes at most, accepted.
- Keep phone playback and phone dictation ranges, `POST /quiet-ranges`, `quietRanges` and `macAway` on the wire for shipped phones. `macAway` still means the engine is signed out or at its limit.
- Leave `mac_watch` in place, unused, so a v0.17.0 reinstalled by hand can still open the database (any voice migration already rules out an automatic rollback). A later release drops it.
- Sleep: while never sleep is wanted (the default) but the admin grant is missing, Life's watcher holds idle sleep on power with one `caffeinate -i -w <watcher pid>` child, so it never outlives the watcher. It is released on battery at any level, on heat, on Sleep now and at quit, and is decided before `reconcileNeverSleep`'s early return for a missing grant. An explicit off lets the Mac sleep, as setup promises; the helper ignored that.
- Name: the ranges that remain are "skipped audio" in docs and code comments touched here. Stored and wire names stay.
- `SECURITY.md`, `docs/voice/SECURITY.md`, the voice rules and the phone's words about the Mac holding speech back change in this PR.

### Beside them

- Prompt: an order the owner gives an AI is that AI's work, not the owner's to-do. A dictated message's promise still counts. This bumps the episodes prompt version, which needs the owner's yes. It should land before PR 2.
- One release later: drop `mac_watch`.

## Evidence

- 14 days of the owner's use: 13.3 hours of Mac dictation, about an hour a day of extra transcription.
- Seven made-up recordings through the current episodes prompt (Haiku three times, Sol low twice, Opus once): orders to a coding agent stayed at importance 0 or 1 in 11 of 12 readings, a dictated message's promise was kept 6 of 6. "Write an email to the supplier" became the owner's to-do at 3 in 4 of 6: the prompt line above.

## Checks

- PR 1: a voices call runs end to end on Claude and on ChatGPT with made-up turns, under launchd's PATH, with no tools, and leaves no file behind.
- PR 1: a signed-out or limited engine leaves the run waiting, and so does a missing program. A run left waiting before the update resumes after it where the call had worked. An archive with unread conversations from before the start point makes no call.
- PR 2: a pendant block recorded during Mac dictation is transcribed at once. A stored Mac range still hides its words and its audio is never sent.
- PR 2: an upgrade removes the old job, also on a Mac that has only that job.
- PR 2: v0.17.0 opens the database again after the update.
- PR 2: a Mac without the grant stays awake on power, and an explicit off lets it sleep.
- Shipped phones decode the feed.

## Milestones

- [x] Plan cleared · Q01
- [x] Voice server runs its own call · Q02
- [ ] Prompt line, on the owner's yes · Q03
- [x] Helper and dictation exclusion removed · Q04
- [ ] Upgrade proven, reviewed and landed · Q05
