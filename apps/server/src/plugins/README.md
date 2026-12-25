# Plugins

Owner-installed local plugins loaded at boot from `$LIFE_STATE_DIR/plugins/<id>/`.

## Layout

Each plugin lives in its own immediate subdirectory named after its `PluginId`:

- `plugin.json` — manifest validated by `PluginManifest` (`contract.ts`): `{ id, name, entry }`.
- `<entry>` — ES module exporting a `LifePlugin` (`payments`, `source`) as `default` or `plugin`.

## Files

| File | What it does |
| --- | --- |
| `contract.ts` | `PluginManifest` schema, `PluginSource`, and `LifePlugin` interface. |
| `loader.ts` | Scans `$LIFE_STATE_DIR/plugins`, enforces path containment, registers capabilities, skips errors cleanly. |

## Security boundary

- `manifest.id` must match the folder name and exported `plugin.id`.
- `realpathSync` + `pathInside` block `../` traversal and symlink escapes.
- Built-in backends (`money`) and built-in sources cannot be overwritten; plugin payment payloads are parsed through `Payment`/`PaymentsSync` and plugin source events are parsed through `SourceEvent` with `event.source === plugin.id` enforced at the boundary.
- Plugins run in Life's process from owner-controlled local files only; Life never fetches plugins over the network.
