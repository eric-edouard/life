# GitHub Reference Plugin

A zero-dependency Life plugin (`id: "github-example"`, distinct from Life's built-in `github` source) that syncs GitHub notifications, exposes read-only MCP tools (`github_example_notifications`, `github_example_open_prs`), and drafts card-gated issue comments (`github_example_comment_issue`) using the `gh` CLI.

## Prerequisites

- [GitHub CLI (`gh`)](https://cli.github.com/) installed and authenticated (`gh auth login`), or `GH_TOKEN` stored via `bun life plugin secret set github-example GH_TOKEN --stdin` (or set in the environment).

## Quick start

```bash
# Install and enable immediately (omit --yes to send a phone approval card instead)
bun life plugin install examples/plugins/github --yes

# Optional: store GH_TOKEN privately in SECRET_DIRS.pluginSecrets (excluded from backups)
bun life plugin secret set github-example GH_TOKEN --stdin

# Check installed status and declared permissions
bun life plugin status

# Configure declarative settings (also editable in Settings -> Plugins, alongside _enabled and _chats)
bun life settings set plugin.github-example.repo octocat/hello-world --said "set default GitHub repo"
bun life settings set plugin.github-example.maxItems 20 --said "set GitHub maxItems"
bun life settings set plugin.github-example.includeRead false --said "set GitHub includeRead"

# Remove the plugin and its persisted settings/data (secrets are removed automatically)
bun life plugin remove github-example --purge-data
```

## How it works

### `plugin.json`

Declares the plugin's identity, subprocess command (`["bun", "server.ts"]`), capabilities (`["source", "tools", "actions"]`), permissions (`dataDir`, `network`, `secrets`), and declarative `settings` (`repo`, `maxItems`, `includeRead`). Life scrubs the subprocess environment to a small allowlist plus any env vars listed in `permissions.secrets`.

### Stdio JSON-RPC 2.0 protocol (`server.ts`)

Life talks to the subprocess over newline-delimited JSON-RPC 2.0 on stdin/stdout:

| Method | Purpose |
| --- | --- |
| `initialize` | Receives `{ dataDir, id, settings }`; returns `id`, `name`, `source` descriptor, `tools` metadata, and `actions` metadata. |
| `source.sync` | Fetches GitHub notifications via `gh api` and returns `{ events: SourceEvent[] }` with `source: "github-example"`. |
| `tools.call` | Runs read-only `notifications` or `open_prs` (falling back to `settings.repo`) and returns structured JSON. |
| `actions.propose` | Validates `comment_issue` input and returns a read-only `PluginActionProposal` card draft (`{ confirmLabel, details, summary, title }`) without executing any write. |

## Building your own plugin

Copy this folder, change `id`, `name`, and `command` in `plugin.json`, and speak the same newline-delimited JSON-RPC 2.0 protocol on stdin/stdout from any language (TypeScript/Bun, Python, Go, Rust, etc.).
