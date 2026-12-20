# voice-quiet

A small Mac helper. When you talk to the Mac (FluidVoice, Wispr Flow, Handy, Superwhisper,
the voice input of Claude, ChatGPT or Codex, Claude Code's `/voice`), the Pendant hears it too.
The helper tells the voice server when each dictation happened, and the phone leaves that audio out of
transcription. Dictation the phone already transcribed (the Mac was offline) is hidden from transcripts and search.

How it works: macOS knows which process has the microphone open. The helper watches that flag for every process
using audio and, whenever the set capturing changes, sends it on its socket; before the Mac sleeps it says so. That
is all it decides: the server's rules (`apps/voice-server/src/mac/quiet-dictation.ts`, `docs/voice/sync.md`) turn those facts into quiet
ranges. Only dictation apps count; calls (FaceTime, WhatsApp, a browser) are conversations. Each dictation becomes a
quiet range as soon as its flag turns off, padded 1 s before and 0.5 s after (back-to-back dictations within 1.5 s
overlap naturally, while longer pauses stay open), one over 10 minutes or cut by sleep is dropped,
and a flag still on after 10 minutes stops holding the phone back. The server names only dictation apps and counts
the others; the helper's log (`capturing: …`) names every app it sees, so a missing dictation app shows up there. It
needs no microphone permission. A cancelled dictation counts like any other: the flag can't tell them apart. Core
Audio says when a process's flag or an input device's running flag changes; a read of every flag every 500 ms backs it
up, since per-process listeners miss DirectCoreAudio clients.

Events the server hasn't acked wait in `~/Library/Application Support/Life/voice-quiet/outbox.json`, each with its
`seq`, and go again, in order, on every new socket and every 10 s heartbeat, until the ack comes: a sensor never loses
one. Each socket waits for the server's welcome (the last seq it applied); a file no welcome has numbered yet (a lost
one) goes above it, so it never reads as a resend. A server that can't apply one holds the phone back from there
until one applies. One it refuses as invalid is logged (`the server refused event …`) and dropped, and the capture set
follows at once; the server keeps the span from the block to it as a quiet range of unknown source. If the log shows the same event refused again and
again, stop the helper, delete that event from `outbox.json`, and start it: the hold clears once the next good event
applies.

It keeps one WebSocket open to the server, with the Mac's token, for events and model calls, at protocol 3; a server
of another protocol refuses it (the log says `426`), so update both together. Each socket starts with the outbox,
then a hello. The hello and a heartbeat every 10 s each carry the helper's time and the last event it sent; the server
vouches for the Mac up to the last of them whose events it applied, or up to a dictation not yet a range, and a closed
socket (sleep, offline, crash) freezes it there. On waking it opens a new one. A ping
every 30 s finds a dead socket (it vouches for nothing); it reconnects after 1 s, doubling up to a minute, and at once when the network comes
back. Most drops are the server restarting, back within seconds. The server transcribes a block only once the Mac
vouched for it, so dictated audio never reaches a provider. If it hasn't heard from the Mac for 2 hours (it is off,
or the helper is removed), it goes on without it.

The server also uses the socket to run its model calls (the voices read) on your selected ChatGPT or Claude
subscription. ChatGPT uses Codex with GPT-6.1 Sol at the effort the server asks (medium). Linked ChatGPT sign-ins use Life’s private
`~/Library/Application Support/Life/codex`. Existing separate logins keep `voice-quiet/codex` until linked. Both exclude personal engineering
rules, skills, plugins or tools. Codex runs with `--ephemeral --ignore-user-config --ignore-rules`, a read-only
sandbox, disabled tools and web search, and the server's JSON schema.

When Claude is selected, for each `llm` message the helper runs Claude Code in an empty temp folder, with no tools, settings or MCP
servers:

```sh
claude -p --model <model> --system-prompt <system> --tools "" --strict-mcp-config --setting-sources "" \
  --no-session-persistence --output-format json --json-schema <schema>   # prompt on stdin
```

Those flags are the helper's own, whatever the server asks. It runs each call it gets (the server sends at most 4 at
once) and kills it at the call's timeout (170 s). It sends back the CLI's raw output and exit status, and the server
reads what it means (an answer, or `auth`, `limit`, `timeout`, `failed`). The output goes back on the socket that sent
the call; if it closed, calls under way go on and their output goes out on the next socket, where the server keeps it.
Each call writes one line to the log.

On power, the helper holds off idle sleep (an `IOPMAssertion`), so summaries run while you are away from the Mac. The
screen still sleeps, and closing the lid still sleeps the Mac. On battery, macOS decides. `pmset -g assertions` lists
it as "voice: summaries run while the Mac is on power".

## Install

The helper ships in Life.app (`Contents/Helpers/voice-quiet`) and runs as Life's own launchd job
(`apps/server/src/host/processes/voice.ts`), which passes it `VOICE_URL` and `VOICE_CODEX_ROOT`. To try one from a checkout:

```sh
swift build -c release
.build/release/voice-quiet --list
```

It needs the Mac's token (`macToken`) and its sign-in (`claudeToken`) in
`~/Library/Application Support/Life/voice-quiet/secrets.json`, mode 0600, which Life writes: no Keychain, so nothing
asks for a password.

```sh
claude setup-token                                   # once a year
~/.local/bin/voice-quiet --setup-claude-token      # before Life writes the file; else edit claudeToken
```

Run it again when the log says `auth`. Until then, the server's model calls wait. There is no API fallback. For
ChatGPT, enable Codex in Life's Settings; Life installs its managed copy under `VOICE_CODEX_ROOT`, and the helper
independently verifies `active.json`, the binary's SHA-256 digest and OpenAI's Apple signature before every login or
call, keeping its dedicated login and no API key.

## Check

- `.build/release/voice-quiet --list` shows every app using audio and whether it is capturing. Dictate while it
  runs and your app should read `capturing`.
- `tail -f ~/Library/Logs/com.ericedouard.life.voice-quiet.log` shows one line each time the processes capturing
  change, and one line per model call: its id, time and exit status. What each meant is on the server: `bun run
  events mac` (`mac.event`, `quiet_range.stored`, `mac.llm`, `mac.llm_error`). Plugging in or unplugging writes
  "on power: idle sleep held off" or "on battery: idle sleep allowed".

To add another dictation app, add its bundle id (as `--list` prints it, or as the log names it) to
`DICTATION_APPS` in `apps/voice-server/src/mac/quiet-dictation.ts`; a command-line tool goes by its process name. Only the server changes.

The helper lifecycle, durable outbox and socket run in `QuietCore/Helper.swift`; `Audio.swift` owns listener wiring and flag scans, and `ModelRunner.swift` owns model dispatch, execution and replies. The executable
loads its configuration and attaches sleep and power notifications. QuietCore tests drive a socket double through
welcome, event delivery, acknowledgement and sleep/wake without connecting to the server.

## Concurrency

QuietCore keeps its original FIFO `Helper.queue`; Core Audio, socket delegates, network events, timers and model completions all enter that queue. Splitting Audio and ModelRunner does not change their executor or event order. The exact unchecked list is:

| File                                     | Escape                    | Ownership                                                           |
| ---------------------------------------- | ------------------------- | ------------------------------------------------------------------- |
| `Sources/QuietCore/Helper.swift`         | one `@unchecked Sendable` | NSObject delegate; all mutable state belongs to Helper.queue        |
| `Sources/voice-quiet/StayAwake.swift`    | one `nonisolated(unsafe)` | power assertion belongs to the main run loop                        |
| `Tests/QuietCoreTests/HelperTests.swift` | one `@unchecked Sendable` | TestSocket is driven by the test and the helper queue one at a time |

The swift-toolchain gate rejects additional escapes or missing local reasons. The FIFO regression covers capture edges and the persisted/sent event sequence; existing transport tests cover late sleep completions after wake.
