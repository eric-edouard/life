---
title: Install a plugin
description: Review a plugin's manifest, install it from a local folder, set its secrets and settings, and remove it.
code:
  - apps/server/src/plugins/**
---

Local plugins are separate from the Life plugin for Claude. They add data sources, read-only tools, card actions, annotations, event listeners or payment trackers from a local folder on your computer. Life does not download plugins over the network. Every plugin stays off until you approve or turn it on, including a folder placed directly in `$LIFE_STATE_DIR/plugins/`.

## Review a plugin first

Before installing, read the plugin's `plugin.json` manifest and code:

- Command: what Life starts as a separate process on your computer.
- Capabilities: which features it adds (sources, tools, actions, events, annotations, payments, chat or live voice). A `live_voice` plugin receives microphone audio, your recent Life messages and those that come meanwhile, Life's answers and up to five names that sound like one you said during a conversation.
- Permissions: which memory scopes it asks to read, whether it uses a data folder, which secrets it asks for and which network hosts it declares. Declared network hosts are informational; the OS does not block other hosts.

## Install and approve

Run plugin commands on your computer (registered agents cannot run plugin write commands):

```bash
bun life plugin install <folder>
bun life plugin status
```

1. Installing without `--yes` leaves the plugin disabled in pending approval and sends a 24-hour approval card to your phone. The card lists what the plugin receives, does and connects to. Tap **Add plugin** to approve it, or pass `--yes` to enable it from the terminal without a phone card.
2. Life starts the approved plugin automatically.

To replace an installed plugin that has the same id, add `--force`.

When a plugin proposes an action, Life sends a card to your phone or Mac. Code runs the action once after you tap **Allow** in your Life app, and does not retry it. A connected assistant such as ChatGPT or Claude cannot approve a plugin or its action card.

## Manage secrets

Life passes a small set of basic environment variables and the secrets listed in `permissions.secrets`. Store secrets per plugin using the CLI:

```bash
printf '%s' "$MY_TOKEN" | bun life plugin secret set <id> <KEY> --stdin
bun life plugin secret list <id>
bun life plugin secret unset <id> <KEY>
```

You can also pass the value as a final argument instead of `--stdin`, though `--stdin` avoids putting secrets in shell history. Key names must be uppercase letters, digits and underscores starting with a letter (`[A-Z][A-Z0-9_]{0,63}`). Secrets are stored in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (mode 0700/0600, excluded from backups and exports) and deleted automatically when you remove the plugin.

## Configure in Settings

Open **Settings**, **Security**, **Plugins** on iPhone, Mac or Android (next to **Connected apps**). The page lists every folder in Life's plugins folder:

- **New plugins** placed directly in `$LIFE_STATE_DIR/plugins/` appear as **New, turned off** with a **Review** button. Tap **Review** to see what the plugin reads, what hosts it talks to, whether it asks before running actions, and any missing secrets, then tap **Turn on**.
- **Approved plugins** show a switch to turn them on or off live (`plugin.<id>._enabled`). A plugin waiting on a phone approval card shows **Waiting for approval** until you approve its card or run `bun life plugin enable <id> --yes`. Only one `live_voice` plugin and one `chat` plugin may be enabled at a time.
- **Broken plugins** (missing or invalid `plugin.json`, or symlinked folders) appear as **Can't run** with the reason.
- For plugins that read messages (`chat`/`messages` memory scope or `message.received` event), limit chat access in **Chats it sees** (`plugin.<id>._chats`), a comma-separated list of chat refs (leave blank for all non-hidden chats).
- Edit any custom fields declared in the plugin's manifest (`settings`). On a `live_voice` plugin, a `voice` field opens the plugin's voice list and plays a spoken sample for each voice.

Plugin settings require a tap in Settings or typed CLI input (`bun life settings set plugin.<id>.<key> <value> --said "..."`). Spoken requests and agents cannot change them. Turning a plugin on requires confirmation in the Life app or `--yes` on your computer's command line, and widening **Chats it sees** requires the Life app or the command line, not a connected assistant.

## Disable, re-enable or remove

```bash
bun life plugin disable <id>
bun life plugin enable <id>        # sends a phone approval card (add --yes to enable directly)
bun life plugin remove <id>        # add --purge-data to also delete its data and settings folder
```

You can also disable or re-enable a plugin from **Settings**, **Security**, **Plugins** in the Life app on iPhone, Mac or Android (turning a plugin on requires confirmation in the Life app or `--yes` on the command line, not a connected assistant).

## When changes take effect

Life checks every three seconds for installs, approvals, settings and secrets. Turning a plugin off or replacing it blocks its next call immediately. Life cannot undo work already done outside Life. An approval or action card for a previous installation cannot authorize its replacement.

Leave just one payments plugin on to read transactions. If several are on, Life reads none. You can still choose the apps you pay with independently.

## Privacy and security

- Reads: Declared memory scopes (up to 64 KiB per read, respecting hidden sources, deletions and **Allowed chats**), plus any local files your computer user can access.
- Stored: Plugin code lives in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings and annotations live in `$LIFE_STATE_DIR/plugin-data/<id>/`; plugin secrets live in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` and are excluded from backups and exports.
- Leaves your computer: Life does not fetch plugins, but plugin code can contact any network host.
- Who approves: You, on the command line or in **Settings**, **Security**, **Plugins** in your Life app on your phone or Mac. A folder placed directly in `$LIFE_STATE_DIR/plugins/` never runs until you turn it on. A connected assistant cannot approve plugins, turn them on, or approve plugin action cards.
- Turn it off: Switch off in **Settings**, **Security**, **Plugins**, or run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`.
- Limits: Plugins are not sandboxed. Plugins run as your computer user and can read files or contact the network beyond what the manifest declares.

How it works: [Plugin system](../how-its-built/agents/plugins.md). Build a plugin: [Plugin API](../reference/plugin-api.md).

Next: [Back up and restore](../maintenance/back-up-and-restore.md).
