---
title: Install a plugin
description: Review a plugin's manifest, install it from a local folder, set its secrets and settings, and remove it.
code:
  - apps/server/src/plugins/**
  - apps/server/src/host/http/answer-speech-routes.ts
  - examples/plugins/gemini-voice/**
---

Local plugins are separate from the Life plugin for Claude. They add data sources, read-only tools, card actions, annotations, event listeners, voices or payment trackers from a local folder on your computer. Life does not download plugins over the network. Plugins installed or enabled with the CLI stay disabled until you approve them, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next start without a card.

For a folder placed by hand, run `bun life plugin enable <id>` to give it the installation id required for actions.

## Review a plugin first

Before installing, read the plugin's `plugin.json` manifest and code:

- Command: what Life starts as a separate process on your computer.
- Capabilities: which features it adds (sources, tools, actions, events, annotations, voices or payments).
- Permissions: which memory scopes it asks to read, whether it uses a data folder, which secrets it asks for and which network hosts it declares. Declared network hosts are informational; the OS does not block other hosts.

## Install and approve

Run plugin commands on your computer (registered agents cannot run plugin write commands):

```bash
bun life plugin install <folder>
bun life plugin status
```

1. Installing without `--yes` leaves the plugin disabled in pending approval and sends a 24-hour approval card to your phone. Tap **Allow** to approve it, or pass `--yes` to enable it from the terminal without a phone card.
2. Life starts the approved plugin automatically.

To replace an installed plugin that has the same id, add `--force`.

When a plugin proposes an action, Life sends a card to your phone. Code runs the action once after you tap **Allow**, and does not retry it. An assistant you connected with owner access, such as ChatGPT or Claude, can also approve a plugin or its action card in your name.

## Manage secrets

Life passes a small set of basic environment variables and the secrets listed in `permissions.secrets`. Store secrets per plugin using the CLI:

```bash
printf '%s' "$MY_TOKEN" | bun life plugin secret set <id> <KEY> --stdin
bun life plugin secret list <id>
bun life plugin secret unset <id> <KEY>
```

You can also pass the value as a final argument instead of `--stdin`, though `--stdin` avoids putting secrets in shell history. Key names must be uppercase letters, digits and underscores starting with a letter (`[A-Z][A-Z0-9_]{0,63}`). Secrets are stored in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (mode 0700/0600, excluded from backups and exports) and deleted automatically when you remove the plugin.

## Configure in Settings

Once at least one valid plugin is installed, open **Settings**, **Computer**, **Connection and setup**, **Plugins** on iPhone, Mac or Android:

- Turn a plugin on or off with its switch (`plugin.<id>._enabled`). A plugin still waiting on approval cannot be switched on here until you approve its card or run `bun life plugin enable <id> --yes`.
- Limit chat access in **Allowed chats** (`plugin.<id>._chats`), a comma-separated list of chat refs (leave blank for all non-hidden chats). This restricts `chat` and `messages` memory reads and `message.received` events.
- Edit any custom fields declared in the plugin's manifest (`settings`).

Plugin settings require a tap in Settings or typed CLI input (`bun life settings set plugin.<id>.<key> <value> --said "..."`). Spoken requests and agents cannot change them.

## Disable, re-enable or remove

```bash
bun life plugin disable <id>
bun life plugin enable <id>        # sends a phone approval card (add --yes to enable directly)
bun life plugin remove <id>        # add --purge-data to also delete its data and settings folder
```

You can also disable or re-enable an approved plugin from **Settings**, **Computer**, **Connection and setup**, **Plugins**.

## When changes take effect

Life checks every three seconds for installs, approvals, settings and secrets. Turning a plugin off or replacing it blocks its next call immediately. Life cannot undo work already done outside Life. An approval or action card for a previous installation cannot authorize its replacement.

Leave just one payments plugin on to read transactions. If several are on, Life reads none. You can still choose the apps you pay with independently.

## Hear answers

The optional [Gemini Live voice](https://github.com/eric-edouard/life/tree/main/examples/plugins/gemini-voice) uses your Gemini API key. Google may charge for use. Leave just one voice plugin on. With two or more, Life sends answers to none of them.

## Privacy and security

- Reads: Declared memory scopes (up to 64 KiB per read, respecting hidden sources, deletions and **Allowed chats**), plus any local files your computer user can access.
- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`; plugin secrets live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` and are excluded from backups and exports.
- Leaves your computer: The Gemini voice sends Google only the words of the answer, which can include private details. It never sends your recording. Disable the plugin to stop sharing. Life does not fetch plugins, but plugin code can contact any network host.
- Who approves: You, on the command line, on the approval card, and on each action card (a folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next start without a card). A connected assistant with owner access can answer these cards in your name.
- Turn it off: Disable in **Settings**, **Computer**, **Connection and setup**, **Plugins**, or run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`.
- Limits: Plugins are not sandboxed. Plugins run as your computer user and can read files or contact the network beyond what the manifest declares.

How it works: [Plugin system](../how-its-built/agents/plugins.md). Build a plugin: [Plugin API](../reference/plugin-api.md).

Next: [Back up and restore](../maintenance/back-up-and-restore.md).
