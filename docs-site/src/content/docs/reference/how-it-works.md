---
title: How it works
description: The 35 mechanism pages, grouped by area.
code:
  - docs-site/src/content/docs/reference/how-it-works/*.md
---

Each page describes one mechanism step by step: what goes in, where each step runs and what comes out.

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
| [Fact extraction](how-it-works/facts.md) | Reads the day's conversations with a model and stores short facts. Code keeps a fact only if its quote is found in the source. |
| [Message collection](how-it-works/messages-in.md) | Collects messages from six chat bridges, Gmail, iMessage and Apple Mail. Bridges and Gmail are copied into local archives that preserve edits and deletions; iMessage and Apple Mail are read where they are. |
| [Chat file processing](how-it-works/chat-files.md) | Extracts searchable text from chat photos, documents and voice notes once per file and attaches it to the message. |
| [Identity matching](how-it-works/identity.md) | Maps phone numbers, chat handles, email addresses and voices to one person using a fixed trust order, and scores closeness. |
| [Page and situation generation](how-it-works/pages.md) | Generates cited person and area pages nightly and short current situations every 30 minutes, checking every source in code. |
| [Deletion and correction](how-it-works/deletion.md) | Hides what the owner deletes everywhere in Life, by adding one record. The original words stay in the source app, archive and backups. |
| [History import into memory](how-it-works/history.md) | Imports older messages and exported archives into memory one week at a time, newest month first, within owner-set limits. |

## Decisions and actions

| Mechanism | What it explains |
| --- | --- |
| [Message triage and agent start](how-it-works/attention.md) | Classifies messages and recordings with a tool-free model, then decides agent starts, access and cost limits in code. |
| [Matter tracking](how-it-works/matters.md) | Tracks open outcomes for the owner from verified source quotes and updates or closes them until resolved. |
| [Question answering](how-it-works/answer.md) | Processes a typed or spoken question on the phone into an answer with validated components and source links. |
| [Agent turns and waits](how-it-works/agent-work.md) | Runs agent work in separate turns. Between turns no model runs; code waits for an event, a date or the owner. |
| [Notification timing](how-it-works/notification-timing.md) | Decides with deterministic rules whether and when an owner request triggers a phone notification: now, later or never. |
| [Draft approval and sending](how-it-works/approved-send.md) | Sends one draft into one chat after the owner or a connected assistant approves the exact version shown, once, and never repeats it. |
| [Writing style profiles](how-it-works/writing-style.md) | Builds per-person and per-chat writing style profiles for drafts, and translates outgoing and incoming messages in other languages. |
| [Calendar events from plans](how-it-works/calendar-plans.md) | Turns a confirmed plan from chat or email into a Google Calendar event, and keeps owner-deleted events deleted. |
| [To-do list](how-it-works/to-do-list.md) | Syncs to-do items with Apple Reminders or Google Tasks and attributes each change to Life or the owner. |
| [Website sign-in](how-it-works/website-sign-in.md) | The owner signs in to a website for one task. The agent can then read that site and is never given the password. |
| [Published pages](how-it-works/published-pages.md) | An agent makes a web page, the owner asks to publish it, and the owner's own computer serves it at a stable link. |

## Security and privacy

| Mechanism | What it explains |
| --- | --- |
| [Security and privacy](how-it-works/security.md) | Where the owner's data is stored, every kind of path out of the computer, and the protection on each path. |
| [Agent permissions](how-it-works/agent-limits.md) | Gives each turn full or read-only access, keeps agents from writing as the owner to Life, and states what it cannot prevent. |
| [Notification privacy](how-it-works/notification-privacy.md) | Sends only opaque IDs in standard pushes so the phone fetches text over an encrypted link; iPhone Live Activities send plain text. |
| [Screen text capture](how-it-works/screen-words.md) | Stores new text from the front window locally and skips private windows. Read only for the owner's own requests. Off by default. |
| [Signed, verifiable releases](how-it-works/releases.md) | Builds, signs, attests and publishes releases from verified commits, and lets users or the app verify each file. |

## Connection and operation

| Mechanism | What it explains |
| --- | --- |
| [Encrypted phone connection](how-it-works/private-connection.md) | The phone reaches the owner’s computer from any network over an encrypted link that only a paired phone can open. |
| [Assistant access](how-it-works/assistant-access.md) | Exposes Life to approved external assistants (Claude, ChatGPT and others) over a public address with end-to-end TLS. |
| [Computer control](how-it-works/screen-control.md) | Streams the computer screen to a paired phone over the encrypted link and relays input while an indicator stays visible. |
| [Process supervision and recovery](how-it-works/keep-running.md) | Supervises Life's background processes, restarts crashed services with backoff, manages sleep and resumes from saved positions. |
| [AI accounts and models](how-it-works/ai-models.md) | Routes model calls to the owner's chosen AI provider, enforces spending and usage limits, and handles provider failures. |
| [App updates](how-it-works/updates.md) | Installs a new version, copies each store before converting it, and never puts an old app back on converted data. |
| [Encrypted backups and restore](how-it-works/backups.md) | Encrypts a daily copy of Life on the computer, stores it in a folder the owner chose, and restores it elsewhere. |

Next: [MCP tools](mcp-tools.md).
