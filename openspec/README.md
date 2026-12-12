# What can someone do with Life?

Reference for the first pass on 2026-12-12. Each area links to scenarios and the relevant source files.
A test link identifies a related check. It does not mean the test passed or that every branch is covered.

| Area                                                 | Journeys | Examples                                                                         |
| ---------------------------------------------------- | -------: | -------------------------------------------------------------------------------- |
| [Connect a device](specs/setup/spec.md)              |        5 | Set up a Mac, Set up Windows, Pair an iPhone                                     |
| [Ask Life](specs/thread/spec.md)                     |        6 | Ask with attachments, Dictate a question, Steer an answer                        |
| [Decide and send](specs/cards/spec.md)               |        5 | Review a draft, Recover a lost acknowledgement, Hold an offline answer           |
| [Find and read chats](specs/messaging/spec.md)       |        6 | Filter conversations, Open a linked chat, Find archived chats                    |
| [Act on messages](specs/chat-actions/spec.md)        |        6 | Reply to a photo, Forward a message, Change a reaction                           |
| [Record and identify voices](specs/voice/spec.md)    |        6 | Pair a pendant, Replace a pendant, Control recording from a watch                |
| [Use the Android client](specs/android/spec.md)      |        3 | Pair Android, Use the Android thread, Sync an Omi recording                      |
| [Bring data into Life](specs/sources/spec.md)        |        5 | Connect a messaging network, Import assistant chats, Read recorded conversations |
| [Find and correct memory](specs/memory/spec.md)      |        5 | Process a day, Search memory, Open a person                                      |
| [Work with agents](specs/agents/spec.md)             |        5 | Register an agent, Ask by voice, Follow ongoing work                             |
| [Manage commitments](specs/planning/spec.md)         |        3 | Change a to-do, Track an appointment, Review the past calendar                   |
| [Manage access and settings](specs/settings/spec.md) |        5 | Change a setting, Review paired apps, Review instructions                        |
| [Protect and recover data](specs/continuity/spec.md) |        4 | Back up Life, Restore Life, Control historical processing                        |

## Limits

The inventory starts with the main user journeys across clients and background work. Individual source integrations,
hardware recovery, permission failures, platform differences and configuration combinations still need a deeper pass.
The scenarios describe behaviour inferred from source, existing checks and guides. No pilot data was used.

Run `openspec validate --specs --strict` to check structure. The local Understand Anything domain graph is a snapshot.
Changes to the specs do not automatically update it.
