---
title: How it works
description: The 35 mechanism pages, grouped by area.
code:
  - docs-site/src/content/docs/reference/how-it-works/*.md
---

These 35 pages trace Life's internal mechanisms step by step: what inputs each mechanism takes, where each step runs, and what outputs it writes.

## Voice

| Mechanism | What it explains |
| --- | --- |
| [Hey Life](how-it-works/hey-life.md) | Detects “Hey Life” on the pendant, transcribes via the Transcription fast track and Full recording transcription, and runs one request. |
| [Dictation](how-it-works/dictation.md) | Transcribes speech into iPhone app text fields on device, falling back to the paired host when confidence is low. |
| [Recording transcription](how-it-works/transcription.md) | Transfers pendant audio to the phone, selects speech, transcribes locally or via cloud, and stores timed conversations with speakers. |
| [Pendant connection](how-it-works/pendant-link.md) | Connects the iPhone to a Limitless or Omi pendant over Bluetooth, drains stored audio safely, and recovers stalled links. |
| [Speaker identification](how-it-works/speakers.md) | Separates voices in recordings, matches them against confirmed speaker profiles locally, and asks the owner to name unknown speakers. |

## Memory

| Mechanism | What it explains |
| --- | --- |
| [Fact extraction](how-it-works/facts.md) | Reads the day's conversations with a model and stores short facts; code keeps a fact only if its quote is found in the source. |
| [Message collection](how-it-works/messages-in.md) | Collects messages from six chat bridges, Gmail, iMessage, and Apple Mail. Bridges and Gmail are copied into local archives that preserve edits and deletions; iMessage and Apple Mail are read in place. |
| [Chat file processing](how-it-works/chat-files.md) | Extracts searchable text from chat photos, documents, and voice notes once per file and attaches it to the message. |
| [Identity matching](how-it-works/identity.md) | Maps phone numbers, chat handles, email addresses, and voices to one person using a fixed trust order, and scores closeness. |
| [Page and situation generation](how-it-works/pages.md) | Generates cited person and area pages nightly and short current situations every 30 minutes, checking every source in code. |
| [Deletion and correction](how-it-works/deletion.md) | Hides what the owner deletes everywhere in Life by adding one record; original words remain in the source app, archive, and backups. |
| [History import into memory](how-it-works/history.md) | Imports older messages and exported archives into memory one week at a time, newest month first, within owner-set limits. |

## Decisions and actions

| Mechanism | What it explains |
| --- | --- |
| [Message triage and agent start](how-it-works/attention.md) | Classifies messages and recordings with a tool-free model, then decides agent starts, access, and cost limits in code. |
| [Matter tracking](how-it-works/matters.md) | Tracks open outcomes for the owner from verified source quotes and updates or closes them until resolved. |
| [Question answering](how-it-works/answer.md) | Processes a typed or spoken question on the phone into an answer with validated components and source links. |
| [Agent turns and waits](how-it-works/agent-work.md) | Runs agent work in separate turns; between turns no model runs while code waits for an event, a date, or the owner. |
| [Notification timing](how-it-works/notification-timing.md) | Decides with deterministic rules whether and when an owner request triggers a phone notification: now, later, or never. |
| [Draft approval and sending](how-it-works/approved-send.md) | Sends one draft into one chat after the owner or a connected assistant approves the exact version shown, once, and never repeats it. |
| [Writing style profiles](how-it-works/writing-style.md) | Builds per-person and per-chat writing style profiles for drafts, and translates outgoing and incoming messages in other languages. |
| [Calendar events from plans](how-it-works/calendar-plans.md) | Turns a confirmed plan from chat or email into a Google Calendar event, and keeps owner-deleted events deleted. |
| [To-do list](how-it-works/to-do-list.md) | Syncs to-do items with Apple Reminders or Google Tasks and attributes each change to Life or the owner. |
| [Website sign-in](how-it-works/website-sign-in.md) | Lets the owner sign in to a website for one task so the agent can read that site without receiving the password. |
| [Published pages](how-it-works/published-pages.md) | Lets an agent create a web page that the owner's computer serves at a stable link once the owner asks to publish it. |

## Security and privacy

| Mechanism | What it explains |
| --- | --- |
| [Security and privacy](how-it-works/security.md) | Maps where the owner's data is stored, every path out of the computer, and the protection on each path. |
| [Agent permissions](how-it-works/agent-limits.md) | Assigns each turn full or read-only access, prevents agents from writing as the owner to Life, and states what it cannot prevent. |
| [Notification privacy](how-it-works/notification-privacy.md) | Uses opaque IDs for ordinary pushes and encrypts Live Activity content for each paired iPhone. |
| [Screen text capture](how-it-works/screen-words.md) | Stores new text from the front window locally, skips private windows, and reads it only for the owner's own requests (off by default). |
| [Signed, verifiable releases](how-it-works/releases.md) | Builds, signs, attests, and publishes releases from verified commits so users and the app can verify each file. |

## Connection and operation

| Mechanism | What it explains |
| --- | --- |
| [Encrypted phone connection](how-it-works/private-connection.md) | Connects the phone to the owner's computer from any network over an encrypted link that only a paired phone can open. |
| [Assistant access](how-it-works/assistant-access.md) | Exposes Life to approved external assistants (Claude, ChatGPT, and others) over a public address with end-to-end TLS. |
| [Computer control](how-it-works/screen-control.md) | Streams the computer screen to a paired phone over the encrypted link and relays input while an indicator stays visible. |
| [Process supervision and recovery](how-it-works/keep-running.md) | Supervises Life's background processes, restarts crashed services with backoff, manages sleep, and resumes from saved positions. |
| [AI accounts and models](how-it-works/ai-models.md) | Routes model calls to the owner's chosen AI provider, enforces spending and usage limits, and handles provider failures. |
| [App updates](how-it-works/updates.md) | Installs a new version, copies each store before converting it, and never puts an old app back on converted data. |
| [Encrypted backups and restore](how-it-works/backups.md) | Encrypts a daily copy of Life on the computer, stores it in the owner's chosen folder, and restores it elsewhere. |

## Next steps

- [MCP tools](mcp-tools.md): inspect the tools the host exposes to phones, agents, and connected assistants
- [Architecture](architecture.md): see the processes, ports, and code layout behind these mechanisms
- [Memory files](memory-files.md): review the stored records each pipeline step reads and writes
