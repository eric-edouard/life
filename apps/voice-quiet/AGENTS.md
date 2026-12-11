# apps/voice-quiet

A LaunchAgent on the owner's Mac, a sensor and a runner: it reports on its socket which processes have the microphone
on and when the Mac sleeps, and runs the server's model calls with Codex or `claude -p` on the selected subscription,
reporting their raw output. `README.md` explains how it works and how to install it. The tested logic is in
`QuietCore`; test it with `swift test --package-path apps/voice-quiet --scratch-path .build/voice-quiet`. Its log is
`~/Library/Logs/com.ericedouard.life.voice-quiet.log` (Life's launchd job), and `bun run events mac` reads it
alongside the server's events.

Rules live on the server, once: which apps are dictation and how events become quiet ranges (`apps/voice-server/src/mac/quiet-dictation.ts`), what
a CLI's output means and the call's timeout (`mac-llm.ts`). The helper keeps only what must run on the machine: the
Core Audio and sleep readings, the outbox until acked, and the empty folder and no-tools flags every call runs with. The socket protocol is `macProtocol` here and
`MAC_PROTOCOL` on the server; change both together. Its token opens only its socket.

`Summaries` is the helper's sign-in to ChatGPT or Claude, shared with its `--setup-*` flags, tested. Everything
else it needs it reads from Life.app's voice job (`apps/server/src/host/processes/voice.ts`), which owns the server's
environment, the secrets file and every launchd job.
