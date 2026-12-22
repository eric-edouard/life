# Remove the Mac dictation helper (voice-quiet) [REVIEWING]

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

- Delete `apps/voice-quiet`, its launchd job, packaging, signing, CI and docs. An upgrade unloads the installed job and removes its outbox. Keep `voice-quiet/secrets.json` and the linked Codex home where they are if another reader needs them, and move them in the same change if none of the released versions' rollback needs the old path.
- Delete the socket, protocol, `mac_watch`, the watermark (`vouchedThrough`, `heldBack`'s Mac part, `macAway`) and the dictation app lists.
- Keep phone playback and phone dictation ranges: the phone reports those itself.
- Keep every stored Mac quiet range as it is. Past dictation stays out, so nothing old is transcribed or billed. Only audio captured after the update is read.
- The voice server runs its call itself with Life's existing runner (`apps/server/src/models`: verified Codex, isolated home, no tools, empty folder), not a second copy. This widens the rule that the voice server uses only Life's `core/` to `models/`. The model stays Sonnet, or Sol at medium effort: a separate owner choice.
- Claude calls use Life's own Claude login. The separate `claudeToken` goes.
- Keep the queue of at most 4 calls, the timeout, and the wait on a signed-out or limited engine.
- Idle sleep: the app's own never-sleep setting is the one control. Check what a Mac without it does before removing the hold.
- Prompt: an order the owner gives an AI or agent is that agent's work, not the owner's to-do. A dictated message's promise still counts.

## Evidence

- 14 days of the owner's use: 13.3 hours of Mac dictation, about an hour a day of extra transcription.
- Seven made-up recordings through the current episodes prompt (Haiku three times, Sol low twice, Opus once): orders to a coding agent stayed at importance 0 or 1 in 11 of 12 readings, a dictated message's promise was kept 6 of 6. "Write an email to the supplier" became the owner's to-do at 3 in 4 of 6: the prompt line above.

## Risks to settle

- Privacy: dictated words now reach the owner's chosen transcriber and model. `SECURITY.md`, `docs/voice/SECURITY.md` and the privacy words change in the same PR, and a dictated secret is transcribed like a spoken one.
- Shipped phones read `mac` state and quiet ranges from the feed: old builds must still decode it.
- Voice database migration: forward only, with its backup, through the data migration gate.
- Rollback to the previous Life.app after `mac_watch` is dropped.

## Checks

- A pendant block recorded during Mac dictation is transcribed at once, with the helper gone.
- A stored Mac range from before the update still hides its words, and its audio is not sent.
- A voices call runs end to end on Claude and on ChatGPT with made-up turns, with no tools.
- An upgrade from the previous build removes the running helper job.
- The episodes cases above, with the prompt change.

## Milestones

- [ ] Plan cleared · Q01
- [ ] Voice server runs its own call · Q02
- [ ] Dictation, watermark and helper removed · Q03
- [ ] Prompt, privacy words and docs · Q04
- [ ] Upgrade proven, reviewed and landed · Q05
