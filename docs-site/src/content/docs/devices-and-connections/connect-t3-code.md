---
title: Connect T3 Code
description: Let T3 Code threads ask you decisions through Life, and let Life start and steer threads in your T3 Code.
code:
  - apps/server/src/core/helper-environment.ts
  - apps/server/src/host/cli.ts
  - apps/server/src/host/http/event-poll.ts
  - apps/server/src/host/http/tools/event-tools.ts
  - apps/server/src/host/http/tools/owner-request-tools.ts
---

T3 Code threads can send their questions to Life as cards, wait for your answer and continue with it. Life can also start, read and steer threads in your T3 Code when you ask it to. You can set up either direction alone.

This is an advanced setup with terminal commands. It needs a Mac running a Life version later than 1.6.0, and your own [T3 Code](https://t3.codes). Run the commands on the Mac where Life runs, unless a step says otherwise. Life includes its own T3 Code server for its agents. It is separate from yours.

## Let threads ask you through Life

These steps use Claude Code as the provider in T3 Code.

1. Add Life's connector, with [your web address](connect-chatgpt-or-claude.md):

   ```sh
   claude mcp add --scope user --transport http life https://your-name.hostedbyme.app/mcp
   ```

2. Get a 6-character code that pairs the connector as an agent. `chief` is the name Life shows for it:

   ```sh
   /Applications/Life.app/Contents/Helpers/life pair chief
   ```

3. In Claude Code, run `/mcp`, pick **life** and enter the code on the page that opens. The code works once, for 5 minutes.
4. Start a new thread in T3 Code and ask it to send you a test card.

Use this code instead of the one from **Connect an app**. An app paired with that one acts as you and can answer its own cards. An app paired as an agent cannot answer cards, change settings or give work to Life's agents through the connector.

## Wake a thread when you answer

A thread that submits a card gets the card's ID, such as `dec_0123456789ab`. This command waits for that card, prints your answer as JSON and ends:

```sh
/Applications/Life.app/Contents/Helpers/life events wait dec_0123456789ab
```

It also ends when the card expires or is withdrawn, or when you ask for a change. If you answered before the command started, it prints the answer at once.

Claude Code continues a thread when its background command ends, so the thread can run this command in the background and stop until you answer. For a thread on another computer, run the command on Life's Mac over SSH.

## Let Life work in your T3 Code

This link lets Life's agents use the projects and threads in your T3 Code.

1. On the computer that runs your T3 Code, create a pairing code:

   ```sh
   t3 pair
   ```

2. On Life's Mac, link the two servers with the T3 Code version included in Life. Replace the address and the code. `http://127.0.0.1:3773` is the usual address when both run on the same Mac:

   ```sh
   cd /Applications/Life.app/Contents/Resources/t3
   ./bin/node dist/bin.mjs environment link http://127.0.0.1:3773 \
     --base-dir "$HOME/Library/Application Support/Life/state/agent-service/t3" \
     --pairing-code YOUR_CODE --access full-access
   ```

3. Ask Life which T3 Code threads are open.

The command prints the date the link ends, about 30 days later. Repeat both steps to renew it. For a link that only reads, use `--access read-only`.

## Run several threads through one

One coordinating thread can start the others, collect their questions and send you only the ones that need you. Give it instructions such as these, and change the rules to match your own:

```text
You coordinate the work in this project. I talk to you, not to the threads you start.

- Start a thread for each separate piece of work and follow it until it is done.
- Threads you start ask you, never me. Tell them so.
- Decide what is reversible or already settled. Record each decision and its reason in decisions.md.
- Ask me about money, anything irreversible, anything other people will see, and matters of taste or direction.
- Ask through Life with submit_request_for_owner: one question, the options, and the one you recommend.
- After each card, run this in the background and end your turn:
  /Applications/Life.app/Contents/Helpers/life events wait <card id>
  A Life update stops it: if it ends without an answer, run it again after a minute.
- When I overrule you or answer the same question twice, add the rule to decisions.md.
- When work ends, tell me what changed and what you decided for me.
```

## Privacy and security

- Reads: A paired thread reads your memory through Life's connector. A linked Life reads the projects and threads in your T3 Code.
- Stored: Life keeps cards and answers on its computer. A thread that receives an answer keeps a copy in its T3 Code server, on the computer that runs it. Each T3 Code server also keeps its side of the link.
- Leaves your computer: What a thread reads from Life, your answers included, goes to that thread's AI provider. What Life reads from your T3 Code goes to the provider of Life's agent. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You approve the connector with the code from `life pair`, and the link with the code from `t3 pair`. You answer cards in the Life app.
- Turn it off: Revoke the connector in **Settings**, **Security**, **Connected apps** in Life. Revoke the link in **Settings**, **Sharing & access** in T3 Code.
- Limits: A full-access link lets Life's agents run programs wherever your T3 Code runs, outside Life's tool checks and task spending limit. T3 Code threads also run programs as your computer user, so pairing as an agent does not stop a thread from reaching Life's files another way.

Next: [Connect another Life](connect-another-life.md).
