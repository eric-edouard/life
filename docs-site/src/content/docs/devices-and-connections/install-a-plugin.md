---
title: Install a plugin
description: Review a plugin's manifest, install it from a local folder, set its secrets and settings, and remove it.
---

Plugins add data sources, read-only tools, card actions, annotations, event listeners or payment trackers from a local folder on your computer. Life does not download plugins over the network. Plugins installed or enabled with the CLI stay disabled until you approve them, though a valid folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next start without a card.

## Review a plugin first

Before installing, read the plugin's `plugin.json` manifest and code:

- Mode: runs inside Life's process (`entry`) or as a separate subprocess (`command`) on your computer.
- Capabilities: which features it adds (sources, tools, actions, events, annotations or payments).
- Permissions: which memory scopes it asks to read, whether it uses a data folder, which secrets it asks for and which network hosts it declares. Declared network hosts are informational; the OS does not block other hosts.

## Install and approve

Run plugin commands on your computer (registered agents cannot run plugin write commands):

```bash
bun life plugin install <folder>
bun life plugin status
```

1. Installing without `--yes` leaves the plugin disabled in pending approval and sends a 24-hour approval card to your phone. Tap **Allow** to approve it, or pass `--yes` to enable it from the terminal without a phone card.
2. Add `--force` to overwrite an already-installed plugin folder with the same ID.
3. Restart Life so running services load the approved plugin.

When a plugin proposes an action, Life sends a card to your phone. Code runs the action once after you tap **Allow**, and does not retry it. An assistant you connected with owner access, such as ChatGPT or Claude, can also approve a plugin or its action card in your name.

## Manage secrets

Subprocess plugins only receive environment variables listed in `permissions.secrets`. Store secrets per plugin using the CLI:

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

Life loads plugins once at process startup and does not hot-reload them.

- Requires restarting Life: installing, approving or enabling a plugin; unloading a disabled or removed plugin's process, tools, actions, source, payments backend or event listener; changing a plugin's custom manifest settings; setting or unsetting plugin secrets. One-shot CLI runs and the next nightly run pick up changes on their next start.
- Takes effect right away: changing **Allowed chats** (`plugin.<id>._chats`). Disabling or removing a plugin also hides its annotations and blocks its 1-tap annotation actions right away, and removing a plugin cancels any pending action cards for it.

## Privacy and security

- Reads: Declared memory scopes (up to 64 KiB per read, respecting hidden sources, deletions and **Allowed chats**), plus any local files your computer user can access.
- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`; plugin secrets live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` and are excluded from backups and exports.
- Leaves your computer: Life does not fetch plugins, but plugin code can contact any network host.
- Who approves: You, on the command line, on the approval card, and on each action card (a folder placed directly in `$LIFE_STATE_DIR/plugins/` can run at the next start without a card). A connected assistant with owner access can answer these cards in your name.
- Turn it off: Disable in **Settings**, **Computer**, **Connection and setup**, **Plugins**, or run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`, then restart Life.
- Limits: Plugins are not sandboxed. Both in-process and subprocess plugins run as your computer user and can read files or contact the network beyond what the manifest declares.

How it works: [Plugin system](../how-its-built/agents/plugins.md). Build a plugin: [Plugin API](../reference/plugin-api.md).

Next: [Back up and restore](../maintenance/back-up-and-restore.md).
