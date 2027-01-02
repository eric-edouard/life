---
title: Install a plugin
description: Review a plugin's manifest, install it from a local folder, set its secrets and settings, and remove it.
code:
  - apps/server/src/plugins/**
---

Local plugins add data sources, read-only tools, card actions, annotations, event listeners, or payment trackers from a local folder on your computer. Life does not download plugins over the network, and every plugin stays off until you approve or turn it on, including a folder placed directly in `$LIFE_STATE_DIR/plugins/`.

> **Note:** Local plugins are separate from the Life plugin for Claude.

## Review a plugin first

Before installing, read the plugin's `plugin.json` manifest and code:

- **Command**: What Life starts as a separate process on your computer.
- **Capabilities**: Which features it adds (sources, tools, actions, events, annotations, payments, or chat).
- **Permissions**: Which memory scopes it asks to read, whether it uses a data folder, which secrets it asks for, and which network hosts it declares. Declared network hosts are informational; the OS does not block other hosts.

## Install and approve

Run plugin commands on your computer (registered agents cannot run plugin write commands):

```bash
bun life plugin install <folder>
bun life plugin status
```

1. Installing without `--yes` leaves the plugin disabled in pending approval and sends a 24-hour approval card to your phone listing what the plugin receives, does, and connects to.
2. Tap **Add plugin** on the card to approve it, or pass `--yes` to enable it from the terminal without a phone card.
3. Life starts the approved plugin automatically.

To replace an installed plugin that has the same id, pass `--force`.

When a plugin proposes an action, Life sends a card to your phone or Mac. Code runs the action once after you tap **Allow** in your Life app, and does not retry it. A connected assistant such as ChatGPT or Claude cannot approve a plugin or its action card.

## Manage secrets

Life passes a small set of basic environment variables along with the secrets listed in `permissions.secrets`. Store secrets per plugin using the CLI:

```bash
printf '%s' "$MY_TOKEN" | bun life plugin secret set <id> <KEY> --stdin
bun life plugin secret list <id>
bun life plugin secret unset <id> <KEY>
```

You can also pass the value as a final argument instead of `--stdin`, though `--stdin` avoids putting secrets in shell history.

- **Key format**: Key names must be uppercase letters, digits, and underscores starting with a letter (`[A-Z][A-Z0-9_]{0,63}`).
- **Storage**: Secrets are stored in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` (mode `0700`/`0600`, excluded from backups and exports) and deleted automatically when you remove the plugin.

## Configure in Settings

Open **Settings → Security → Plugins** on iPhone, Mac, or Android (next to **Connected apps**). The page lists every folder in Life's plugins folder:

- **New plugins**: Folders placed directly in `$LIFE_STATE_DIR/plugins/` appear as **New, turned off** with a **Review** button. Tap **Review** to see what the plugin reads, which hosts it contacts, whether it asks before running actions, and any missing secrets, then tap **Turn on**.
- **Approved plugins**: Show a switch to turn them on or off live (`plugin.<id>._enabled`). A plugin waiting on a phone approval card shows **Waiting for approval** until you approve its card or run `bun life plugin enable <id> --yes`. Only one `chat` plugin may be enabled at a time.
- **Broken plugins**: Plugins with a missing or invalid `plugin.json`, or symlinked folders, appear as **Can't run** with the reason.
- **Chat access**: For plugins that read messages (`chat`/`messages` memory scope or `message.received` event), limit chat access in **Chats it sees** (`plugin.<id>._chats`), a comma-separated list of chat refs (leave blank for all non-hidden chats).
- **Custom settings**: Edit any custom fields declared in the plugin's manifest (`settings`).

> **Note:** Plugin settings require a tap in **Settings** or typed CLI input (`bun life settings set plugin.<id>.<key> <value> --said "..."`). Spoken requests and agents cannot change them. Turning a plugin on or widening **Chats it sees** requires the Life app or the command line (`--yes` to enable), not a connected assistant.

## Disable, re-enable, or remove

```bash
bun life plugin disable <id>
bun life plugin enable <id>        # sends a phone approval card (add --yes to enable directly)
bun life plugin remove <id>        # add --purge-data to also delete its data and settings folder
```

You can also disable or re-enable a plugin in **Settings → Security → Plugins** on iPhone, Mac, or Android. Turning a plugin on requires confirmation in the Life app or `--yes` on the command line, not a connected assistant.

## When changes take effect

- **Check interval**: Life checks every three seconds for installs, approvals, settings, and secrets.
- **Immediate cutoff**: Turning a plugin off or replacing it blocks its next call immediately. Life cannot undo work already done outside Life, and an approval or action card for a previous installation cannot authorize its replacement.
- **Payments plugins**: Leave only one payments plugin on to read transactions. If several are on, Life reads none. You can still choose the apps you pay with independently.

## Privacy and security

- Reads: Declared memory scopes (up to 64 KiB per read, respecting hidden sources, deletions, and **Allowed chats**), plus any local files your computer user can access.
- Stored: Plugin code is stored in `$LIFE_STATE_DIR/plugins/<id>/`; plugin data, settings, and annotations are stored in `$LIFE_STATE_DIR/plugin-data/<id>/`; plugin secrets are stored in `$LIFE_STATE_DIR/plugin-secrets/<id>.json` and excluded from backups and exports.
- Leaves your computer: Life does not fetch plugins, but plugin code can contact any network host.
- Who approves: You, on the command line or in **Settings → Security → Plugins** in your Life app on your phone or Mac. A folder placed directly in `$LIFE_STATE_DIR/plugins/` never runs until you turn it on. A connected assistant cannot approve plugins, turn them on, or approve plugin action cards.
- Turn it off: Switch off in **Settings → Security → Plugins**, or run `bun life plugin disable <id>` or `bun life plugin remove <id> --purge-data`.
- Limits: Plugins are not sandboxed. Plugins run as your computer user and can read files or contact the network beyond what the manifest declares.

## Next steps

- [Plugin system](../how-its-built/agents/plugins.md): learn how Life loads and runs local plugins
- [Plugin API](../reference/plugin-api.md): build a plugin using the manifest and protocol reference
- [Back up and restore](../maintenance/back-up-and-restore.md): back up your Life data and restore it on another computer
