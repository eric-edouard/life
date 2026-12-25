# core/

Reference: Life's foundation layer — zero imports from higher server folders.

Everything above this folder (plus `apps/voice-server`) builds on these shared primitives.

| Area | Key files | What it does |
| --- | --- | --- |
| Paths & platform | `paths.ts`, `path-inside.ts`, `platform.ts`, `windows-powershell.ts`, `life-processes.ts` | Resolved repo/state/archive roots, macOS vs Windows checks, process table. |
| Files, JSONL & SQLite | `files.ts`, `file-lines.ts`, `file-read-cache.ts`, `file-trigger.ts`, `json.ts`, `jsonl.ts`, `sqlite.ts`, `lock.ts` | Atomic writes, streaming JSONL, cached reads, file locks, SQLite opener. |
| Settings, secrets & git | `settings.ts`, `preferences.ts`, `add-ons.ts`, `outputs.ts`, `secret.ts`, `env-secret.ts`, `git.ts`, `restic.ts` | Strict `settings.json` reader, Keychain/env secrets, git and restic wrappers. |
| Time, text & search | `clock.ts`, `time-zone.ts`, `distance.ts`, `clip-words.ts`, `fold-text.ts`, `html-text.ts`, `fusion.ts`, `markdown-frontmatter.ts` | Instants/days/zones, text clipping/folding, HTML-to-text, reciprocal rank fusion. |
| Logging, tracing & safety | `log.ts`, `log-line.ts`, `trace.ts`, `redact.ts`, `data-tag.ts`, `write-allowlists.ts`, `refused.ts`, `pre-prompt-refusal.ts` | Structured logs, trace IDs, redaction, untrusted data tags, send-guard allowlists. |
| Models, tools & CLIs | `engine.ts`, `model-selection.ts`, `embedder.ts`, `prices.ts`, `proc.ts`, `cli-env.ts`, `gog.ts`, `chrome.ts`, `codex-login.ts` | Model/engine schemas, pricing, child process runner, helper CLI environments. |
| Agents & replay | `agent-role.ts`, `agent-lifecycle.ts`, `agent-acts.ts`, `agent-tool-wire.ts`, `wake-words.ts`, `replay.ts`, `session-exchanges.ts` | Shared agent types/wire paths, wake-word matching, deterministic replay helpers. |

## Where to start

- Before writing a new helper, check `docs/helpers.md` to see if one already exists here.
- Changing or adding a setting: `settings.ts` (strict schema, cached per process).
- Paths and state roots: `paths.ts`. Locks and process table: `lock.ts`, `life-processes.ts`.
- Platform differences: `platform.ts`.
