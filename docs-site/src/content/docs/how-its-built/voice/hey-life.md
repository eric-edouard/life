---
title: Hey Life
description: How does Life know who asked, where the request ended and that it was asked once?
---

Two paths carry the same words. The live path sends them seconds after the owner stops. The recording path is slower and covers what the live path missed. Life matches them by time, never by text.

<!-- visual: hey-life -->

The times after the request ends are an example. They depend on the network and the computer.

## Which process does what

| Process | Job | What it passes on |
| --- | --- | --- |
| Phone app | Scores the wake, finds the silence, sends | `ask_life` with `wakeStart`, `speechStart`, `closed` and `isPartlyUnconfirmed` |
| Voice server | Writes live words, checks the voice, transcribes the recording | Checked words, or a reason code |
| Life server | Asks the fast model, matches the two paths, starts the work | One row in `thread_entry` for each request or follow-up |

## The limits

| Rule | Value |
| --- | --- |
| Wake score | 0.94 by default, from 0.50 to 0.99 |
| Silence that ends a request | 1.2 s, after 0.5 s of voice or more |
| Fast model's answer | 3 s. A late or missing answer changes nothing |
| Wait for the voice check | 12 s |
| Follow-up | 15 s after the last voice, and 120 s after the first wake at most |

The fast model reads only the first request, never a follow-up. After a close, nothing joins without a new “Hey Life”.

## When the owner turns to someone else

The owner can start talking to another person without a pause. The fast model therefore names the last line that is still meant for Life. When two answers in a row name the same line, with speech after it, the request closes there and the later lines are left out. For example, “when is dinner with Mia” is sent, and “Sam, did you feed the cat” is not.

## When the voice is not confirmed

The phone sends nothing and says it is waiting for the recording. The recording has its own voice check. If a speaker is still unknown, Life waits up to 40 seconds, then refuses and shows why.

By default, only “Hey Life” must be in the owner's voice. Other people's words are cut. Uncertain words stay and mark the request. The strict setting, and every follow-up, refuses them all.

## Cancel

- **× before the request is sent:** cancels it. The computer keeps a mark, so the recording cannot start it.
- **× after:** drops only the words said since. The request goes on.
- **Said aloud:** two model answers in a row cancel it.

## What waits for Send

A message to someone else can go at once when the owner asked for it. The usual approval rules apply: for example, Life asks when it is not sure who the message is for. A spoken request also waits for a tap on Send when:

- the request closed because the owner turned to someone else, so a “no, don't” said next was not heard
- some words may be another person's
- Life cannot tell which request asked for it

## In the code

- `apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift`: the order of the live path
- `apps/server/src/host/status/hey-life-request-end.ts`: the fast model's question
- `apps/voice-server/src/naming/hey-life-verified.ts`: the voice check
- `apps/server/src/agent-service/main-session/thread-entries.ts`: the match by time

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security).

More detail: [Hey Life](../../reference/how-it-works/hey-life.md) and [Speaker recognition](../../reference/how-it-works/speakers.md).
