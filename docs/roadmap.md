# Roadmap

Explanation: what Life builds next, in order, and what is parked. No dates. Each item gets its own plan in
`docs/plans/` when it starts.

Life builds a memory from the sources the owner connects. The phone connects to the computer that stores
that memory. See [the installation guides](use/install.md) for what each host can do today.

## Before the live app

In this order: each one makes the next one simpler.

1. Small leftovers: the one-time settings migration removed now that it has run; Life.app built and tested by
   `bun run check`, which skips `apps/mac` today; the report's mail key and sender name made the install's own.
2. One registry of the night's steps: each step's name, its switch, whether it may stop the night, and its run, so a
   step that fails no longer stops the whole night.
3. Scaling to ten years of data: a night reads a bounded span; the exchange counts are kept per month; a portrait is
   built from its last version plus what is new; search and `read_day` are served from the index; verdicts are split
   by month; digests hold refs, not names, so a rename re-reads nothing; the status check reads a file.
4. Typed reads for his apps, through the connector (no second API, `docs/architecture.md`, "Pages"): matters, the
   open requests and his agents are JSON (18 Nov 2026); a day and a person are still prose for a model. One of the two
   things called "status reads" gets a new name.
5. Later: `memory/` split into zones (the readers apart from the model steps), and AGENTS.md cut to the rules that
   protect data.

## The pilot

Windows and macOS are first-class hosts; iOS and Android are first-class phone apps. Pair either
[a Windows PC](use/windows.md) or [a Mac](use/install.md#on-your-mac) with
[Life on iPhone](use/install.md#on-your-iphone) or [Life on Android](use/android.md).
Track installation, provider sign-in, pairing and restart separately on each host in the
[pilot checklist](plans/2026-12-06-pilot-go-live-checklist.md).

Active Windows work includes [local transcription](../plan/2026-12-18-windows-local-speech.md),
[Ask Life with the embedded agent service](../plan/2026-12-18-windows-t3-pilot.md) and
[distribution and updates](releasing.md#windows-builds). Tag builds publish Windows unsigned, and installed PCs update themselves from the release feed.

The hosted connector relay and public App Store review have separate release checks.

## Parked

Each picks up from where it stopped.

- Portraits rebuilt from their last version plus what is new (also part of scaling, above).
- Years and what repeats with a person, read from the months; the owner as the one observed (months, hours and money
  against the goals); forecasts, logged privately and scored later. Each starts with a set of question cases.
- Making memory easier to find: a short first page for each subject, and Life answering a question with its own reads.
- Naming voices from context: it runs, hidden, and is shown once its likely guesses are wrong less than once in 100.
- Relationship readings: stored, their switch hidden until something shows them.
- The backfill of older months through the models, after the scaling work.
- Labels in prompts that still name the owner by a pronoun (issue 558), each at its step's next prompt version.
- A server version, structured logging, and people reconciled by each
  source's own identifiers (handles, phones, emails) rather than voice.
