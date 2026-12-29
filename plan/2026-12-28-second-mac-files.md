# Life's agents read files on a second Mac [DONE]

Created: 2026-12-28
Updated: 2026-12-29
Branch: t3/satellite-full-disk-access
PRs: #6368
Work-Outcome: An agent on the host finds and reads any file on a paired second Mac, with the same freedom it has on the host's own disk.

## Goal

The owner, 28 Dec 2026: the second Mac's helper "should be able to allow the main host to have full disk access to search for files on the satellite … relay or direct access, whichever, but it needs to be able to be done."

Observable success: asked for a file that exists only on the second Mac, a full-power agent on the host finds it by name or by content, reads it, and holds a byte-identical copy it can attach to a card.

## What exists

- A full-power agent has a shell on the host. On the second Mac it has nothing: the helper only pushes (`/satellite/*`).
- SSH between two Macs does not solve it: tried on a real pair, macOS refuses `~/Documents` and `~/Library/Messages` to an SSH session. Life.app's helper already holds Full Disk Access for Photos.
- The helper reaches the host over TLS with its own `satellite` token. Nothing listens on the second Mac, and nothing will.

## Decisions

1. **One tool: a read-only shell, not a file-search API.** `run_read_only_on_second_mac { command, computer? }`. The model picks `mdfind`, `find`, `rg`, `sqlite3`, `textutil` or `cat` as it does on the host. No search schema, index, path allowlist or result ranking of ours.
2. **Read-only is held by macOS, not by words.** The helper runs `/bin/zsh -fc <command>` under `sandbox-exec` with `(deny default)`: reads any file, runs programs, writes only in that command's own temporary folder, no network, no Apple events, no launching apps, no Keychain service, no clipboard, no signals outside. Checked by hand on macOS 27: search, Messages' database and `rg` work; writes, `curl`, `ssh`, `open`, `osascript`, `pbcopy`, `defaults write` and `kill` fail. Clean environment, never the helper's own.
3. **The second Mac decides.** A third switch there, **Files**, off until turned on (`life satellite enable files`, `pair-url --files`). It is a file of its own (`files.json`: the pairing it was given to, on, paused), written only by commands run on that Mac. The host can already resume its Photos and screen after a pause made there; it can't resume Files: only Resume or the switch there does. No config refresh writes that file, so none can bring back an old choice. Pairing again starts it off. Off, paused or unpaired stops what runs within a second and sends nothing.
4. **Who may call: full-power turns only** (`main`, `worker`), the same turns that have the host's shell. A `reader` turn (a stranger's words), a paired app, the connector and a second Life never get it. Checked at the call by `readAssignmentPower`, as `read_signed_in_site` does.
5. **The helper asks, the host answers.** While Files is on, the helper holds `GET /satellite/commands` (answered at once with work, or empty after 10 s). It runs what it gets and posts stdout as a raw stream to `POST /satellite/commands/:id`, exit code and the end of stderr in one header. Both need the `satellite` token; a result is taken only from the client its command was handed to, once.
6. **The agent tool server reaches the gateway** by a loopback route behind the local key (`POST /second-mac/run`), as `/sign-in/use` does. The queue is memory only: a restart drops it, and a read can be asked again.
7. **Output lands as a file on the host**, in a private temporary folder (0700, macOS clears it), any size: its route sits before the 256 KiB body limit, and a body shorter than its declared length is refused. The tool answers with the path, exit code, the end of stderr and the start of the text. Text shown inline goes through `redact`; the file keeps its exact bytes. After 60 s it answers `running` with an id, and the same tool with `wait` goes on waiting. Each poll names what the helper still runs, so a command it no longer has is told as lost; an id the gateway doesn't know (it restarted) says to run it again.
8. **Failures say what to do**: no second Mac paired; asleep or offline since when; Files off there; several, name one.

9. **A runaway command ends.** Its whole process group is killed when it ends, after 30 minutes, or when the second Mac has under 5 GB free. A process that leaves its group on purpose is still read-only and offline.

## Review of 351f87ed28 (reshape), and what changed

Taken: the switch's own record (3), process group and disk floor (9), the permission check with Photos off, the stream before the body limit and lost commands (7), `redact` on inline text (7). Not taken: a turn's own authorization at the loopback route. The local key is held only by Life's own processes on the host, running as him with his whole disk; `/sign-in/use` has the same boundary. The tool checks the turn's power at each call.

## Review of 8ea4e7c71d (blocked), and what changed

All five taken, each with a test that fails on the reviewed code: closing the switch ends an upload already under way; one token refresh at a time per pairing; one of two results sent at once is refused; a failed check ends the command; signed tokens and the loopback key tested through the assembled gateway, past the body limit. The window's Files row says to pair again when the pairing ended.

## Not built

Writing or acting on the second Mac, file sync, an index of its files in memory, a file browser, a switch on the host or phone, Windows as the second computer (the helper is Mac only). The host may be Windows.

## Compatibility

The heartbeat gains optional top-level `files` (its `collectors` is strict on older hosts, so not there). The helper's config gains optional `files`; absent is off. An older host answers 404 to the poll: the helper tries again in a minute.

## What leaves

File contents the agent asks for go from the second Mac to his own host over the same TLS connection, then to the AI provider he chose, as with a file on the host. `SECURITY.md` names it, with how to turn it off.

## Surfaces

- Mac app, second Mac's window: a third row, **Files**, in the existing pairing tile and connected tile, same component, with the existing Allow button for Full Disk Access. The page's "only descriptions are sent" words change.
- iPhone and Android: nothing to show; answers arrive in Life as always.

## Checks

- Sandbox, on a real Mac: reads a file; each of write, network, Apple event, `open`, signal is refused; a here-document and `$TMPDIR` work and the folder is gone after.
- Admission: phone, Mac app, agent and ordinary tokens get 403 on both routes; the loopback route needs the local key; `reader` role never lists the tool; a turn whose power fell to `reads` is refused.
- Switch: off, paused, unpaired and paired again each run nothing, kill what runs and post nothing. A host answer naming `files` changes nothing.
- Result: byte-identical binary output; another client's or a second post is refused.
- End to end in one test: tool to loopback to poll to command to file.
- Live, after the release: from the mini, find and copy a file from his MacBook, compare checksums.

## Milestones

- [x] Plan review · S01
- [x] Helper runs commands · S02
- [x] Host queue, routes and tool · S03
- [x] Switch in the window · S04
- [x] Docs and security lines · S05
- [x] Landed and proven live · S06

## Outcome, 29 Dec 2026

Landed as `a065905338`, live in 1.7.0 on both Macs. From the host, through the gateway's loopback route:

- A made-up file was found by name (`mdfind`, `find`) and by content (`rg`), in about a second.
- A 48-byte and a 200 MB file came back with the same SHA-256; the large one took 54 s, so nothing on the way caps its size.
- The Messages folder and database opened under the helper's own Full Disk Access.
- Creating a file, deleting one and reaching the internet were refused.
- With the window's switch off, an ask was refused with the reason; on again, it answered.

An ask made within 30 s of switching off is accepted, never runs, and says `isAnswering: false`.

Found beside it: the window's screen row stayed on "Allow" though System Settings showed Life on. macOS held a yes for a Life signed otherwise. Allow now clears such an entry and asks again.
