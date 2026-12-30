---
title: Agents
description: How to start, steer and stop agents, their access levels, and what Life's tool checks do not block.
code:
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/agent-service/runtimes/isolated-access.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/server/src/host/settings/isolated-access-preflight.ts
  - apps/server/src/host/agents/change-registered-agent.ts
  - apps/server/src/agent-service/main-session/first-message-on-open.ts
  - apps/server/src/host/life-thread/first-message.ts
  - apps/ios/Life/Root/AgentWorkList.swift
  - apps/ios/Life/Root/MainSessionPill.swift
  - apps/ios/Life/Settings/AgentPage.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/agents/*.kt
---

Tell Ask Life what you want done, or tap Start on a matter card. Life runs agents on your computer to research, prepare drafts and work on tasks, and you can stop any agent at any time.

Ask Life may also speak first. When you open the phone app, it may show one short message about what matters now, at most once a day, with references to the records it uses.

## Give work and stop an agent

- Start work: ask in Ask Life, or tap Start on a matter card. Life can also wake agents for open matters unless you restrict automation.
- Steer or stop Ask Life: send a follow-up while it is working, or tap Stop.
- Follow work and switch models: while background agents run, the pill at the top of the **Life** tab shows up to three progress rings and a short step, or how many are working. Tap it to see running and recently finished agents, view status blocks from enabled plugins, or change Ask Life's AI provider, model and thinking effort inline.
- Manage agents: ask Life to add or rename an agent, or to move a matter or an agent to another AI.
- Know when one can't run: Life tells you once, in the chat and with a notification, when an agent can't run or a move you asked for fails, and why. An agent gets about ten minutes to recover first.
- Stop a background agent: open its agent page in the Life app (iPhone, Android or Mac), tap **Stop** and confirm. Tap **Start again** later to resume it, or change its AI, model and thinking effort from the same page.

## Access levels and Isolated mode

**Access for new agent work** in **Settings**, **AI usage**, **Agent AI** defaults to **Full Access**. Only a tap in a paired app can switch it to **Isolated** or back.

| Mode or origin | Access level |
| --- | --- |
| **Full Access** (work started by you or people you know) | Programs, files and apps as your computer user |
| **Isolated** (supported OpenRouter models through Pi) | Fresh OS-sandboxed worker, private workspace, approved Life lookups only; no shell, arbitrary files, delegation or command plugins |
| An unknown sender, another Life, or a reminder check | Read only: your memory, with no shell, files or web |

In **Isolated**, incompatible work waits for a compatible OpenRouter selection or an explicit return to **Full Access**. Previously started work can continue on this or another computer and must be stopped separately. On Mac, **Isolated** uses a deny-by-default Seatbelt profile; on Windows, it runs in an AppContainer with zero capabilities.

Before each tool call, Life checks what that agent may do. An agent you gave work through Ask Life can change your to-dos, settings, memory, people, preferences and chat marks, and start or stop other agents. Each change needs an exact quote of what you asked in that work, and waits until the agent has read any newer message you sent it. An agent cannot send messages through Life without your approval, change the rules for when Life sends on your request, pair or remove devices, or enable plugins. Ask Life can send a message when you ask it to.

In **Full Access**, this check is not a sandbox. An agent runs programs as your computer user and can run scripts that read your files, contact external services or send through another app on your computer. See [Agent limits and approvals](../privacy-and-security/agent-limits-and-approvals.md).

## Privacy and security

- Reads: Memory context, matters, attachments, and on full-access turns any files or apps your computer user can reach.
- Stored: Agent work history and a log of commands and paths (without contents) stay on your computer. Backups include Life's conversation and task records, and leave out the agent programs' own files.
- Leaves your computer: Prompts, results and opened files go to your chosen AI provider. A full-access agent can contact any website or service. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You approve drafts, website sign-ins, unlocking, administrator commands and spending-limit extensions. Background work can run without asking unless restricted.
- Turn it off: Switch off **Automatic work** in **Settings**, **Automation**, **Agents and apps**, or stop an agent from its page.
- Limits: Tool checks block Life's built-in actions, not arbitrary programs or scripts run on a full-access turn.

How it works: [Message triage and agent start](../how-its-built/agents/from-message-to-work.md).

Next: [Automation level](automation-level.md).
