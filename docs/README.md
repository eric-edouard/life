# Life's documentation

Reference: the main pages, by what you want to do. Start with the [README](../README.md) for what Life is.

Use Life:

- Install Life on [Windows](use/windows.md), [Mac](use/install.md#on-your-mac), [iPhone](use/install.md#on-your-iphone) and [Android](use/android.md).
- [Examples](examples.md): questions to ask, with full answers.
- [Connect your assistant](use/connect.md): ChatGPT, Claude, Claude Code and any MCP client.
- [See your computer from your iPhone](use/computer-screen.md): its screen, your taps and your keyboard.
- [Unlock your Mac from your iPhone](use/unlock.md): one tap behind Face ID.
- [Set up voice](use/voice.md): a pendant, your conversations, and "hey Life".
- [Messaging on your iPhone](use/messaging.md): what a message's menu does, and where it falls short.
- [Set up bridges](use/bridges.md): LINE, Instagram, Messenger, LinkedIn and Telegram.
- [Your agents](use/agent.md): agents Life starts and wakes for you.
- [Plugins](use/plugins.md): extend Life with local stdio JSON-RPC plugins (sources, payments, read-only MCP tools, card-gated actions).
- [The email report, and settings with no screen yet](use/settings.md): code, older months, add-ons, past AI chats.
- [Back up and restore](use/backup.md), [move to a new computer](use/move.md),
  [use your own Google client](use/google.md).
- [Privacy and security](SECURITY.md): [what leaves your computer](security/what-leaves.md#what-leaves-the-mac), and how to report a vulnerability.
- [What comes next](roadmap.md).

How Life works:

- [Glossary](glossary.md): every name Life uses for a concept, with what it means.
- [Data architecture](data-architecture.md) follows a message through capture, memory and action.
- [Architecture](architecture.md): the pipeline, the stack, voice and Life, why memory stays local, and
  [what is locked](architecture.md#the-locks).
- The code's folders, one page each: [the server](../apps/server/src/README.md), which links to its parts,
  [the voice server](../apps/voice-server/src/README.md), [the iPhone app](../apps/ios/Life/README.md), and
  [the Android app](../apps/android/README.md) ([its rules](../apps/android/AGENTS.md)).
- [The public docs](https://hostedbyme.app/docs), written in `docs-site/`: every feature and [every mechanism, step by step](../docs-site/src/content/docs/reference/how-it-works.md).
- Specs: [OpenSpec](../openspec/README.md).
- [What the app shows, and when](product.md).
- [Onboarding](onboarding.md): live, moved and retired setup steps across Mac, Windows, iPhone and Android.
- [Sources](sources.md): what each source reads and how.
- [Voice](voice/README.md): the pendant, the phone and the voice server.
- [Schema](SCHEMA.md): every file in the memory.
- [Onboarding grid](onboarding.md): what each setup step shows, on every computer and phone.
- [Prompts](prompts.md): every prompt Life sends a model or an agent.
- [How Life runs its agents](agent-harness.md): sessions, waits, alerts.
- [The agent, the connector and actions](tasks.md), and the connector's [status reads](status-reads.md).
- [Operations](operations.md): schedule, services, backups, measuring, the read commands.
- [Helpers](helpers.md): the existing helper for each job in the server, before you add one.

How it looks: [the brand](brand.md), and [the archive of designs](design/README.md).

Later: [the backlog](backlog.md) of parked ideas, and [rethinking the memory](rethinking-memory.md) when a stronger model
comes out.

Plans: active plans live in [`plan/`](../plan), named by date. [`docs/plans/`](plans) is legacy/archived (historical
plans and studies, kept in place). A dated plan stays as it was written, so trust the live docs above over it.

Develop: start with [how code moves](workflow.md), from a worktree to his devices and production. The commands are
in [Contributing](../CONTRIBUTING.md#what-you-can-run) and [the checks](health/gates.md), the rules in [AGENTS.md](../AGENTS.md); also
[landing and publishing](builders.md), [writing docs](STYLE.md),
[building the Mac app](../apps/mac/README.md), [releasing](releasing.md) and the README's pictures
([`assets/readme/shots/README.md`](../assets/readme/shots/README.md)).
