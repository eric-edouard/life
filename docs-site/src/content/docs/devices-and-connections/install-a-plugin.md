---
title: Install a plugin
description: Review a plugin's manifest, install it from a local folder and remove it.
---

Plugins add data sources, read-only tools, card actions, annotations or payment trackers from a local folder on your computer. Life does not download plugins over the network. Plugins installed with the CLI stay disabled until you approve them, though a valid folder placed directly in the plugins folder can run at the next start without a card.

## Review a plugin first

Before installing, read the plugin's manifest and code:

- Mode: runs inside Life's process or as a separate subprocess on your computer.
- Capabilities: which features it adds (sources, tools, actions, events, annotations or payments).
- Permissions: which memory areas it asks to read, whether it uses a data folder, which secrets it asks for and which network hosts it declares. Declared network hosts are informational; the OS does not block other hosts.

## Install and approve

Run these commands on your computer (agents cannot run plugin commands):

1. Install from a local folder: `bun life plugin install <folder>`
2. Review the approval card on your phone and tap **Allow** to enable it. (Passing `--yes` enables it without the phone card.)
3. Check installed plugins with `bun life plugin status`.
4. Adjust plugin settings or allowed chats in **Settings**.

When a plugin proposes an action, Life sends a card to your phone. Code runs the action once after you tap **Allow**, and does not retry it. An assistant you connected, such as ChatGPT or Claude, can also report that you approved a plugin or its action.

## Disable or remove

Turn a plugin off in **Settings** or run `bun life plugin disable <id>`. Remove it with `bun life plugin remove <id>`, adding `--purge-data` to delete its stored data folder.

## Privacy and security

- Reads: Declared memory areas (up to 64 KB per read, respecting hidden sources and chat allowlists), plus any local files your computer user can access.
- Stored: Plugin code, settings, data and secrets stay on your computer. Plugin secrets are excluded from backups.
- Leaves your computer: Life does not fetch plugins, but plugin code can contact any network host.
- Who approves: You, on the command line, on the approval card, and on each action card (a folder placed directly in the plugins folder can run at the next start without a card). A connected assistant can answer these cards in your name.
- Turn it off: Disable in **Settings**, or run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`.
- Limits: Plugins are not sandboxed. Both in-process and subprocess plugins run as your computer user and can read files or contact the network beyond what the manifest declares.

Next: [Back up and restore](../maintenance/back-up-and-restore.md).
