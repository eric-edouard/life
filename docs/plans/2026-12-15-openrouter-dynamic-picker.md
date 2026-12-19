# Plan: Dynamic OpenRouter Model & Speed Picker in Settings → AI

Date: 2026-12-15
Branch: `t3/openrouter-dynamic-picker`

## Goal

Let the owner pick their OpenRouter model and speed tier directly from Settings → AI (iOS/Mac/CLI/Ask Life) with dynamic OpenRouter catalog discovery, live price/host captions, and zero custom SwiftUI screens.

## Design

### 1. Settings schema (`apps/server/src/core/settings.ts`)

Add an optional strict `openrouter` block to `Settings`:

```ts
openrouter: z
  .object({
    model: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[~a-z0-9][a-z0-9._:/-]*$/i)
      .optional(),
    speed: z.enum(["balanced", "cheapest", "fastest"]).optional(),
  })
  .strict()
  .optional(),
```

- `openrouter.model` unset (`null`) → pinned default (`deepseek/deepseek-v4.1-flash-1214`).
- `openrouter.speed` unset (`null`) → `"balanced"` (fp8 ZDR hosts cheapest-first for memory/background; fast ZDR hosts falling back to balanced for interactive `pi`).

### 2. Settings definitions (`apps/server/src/wire/settings/setting-rows.json`, `setting-definitions.ts`, `CatalogMetadata.swift`)

- Add `openrouter.model` and `openrouter.speed` in `section: "ai"`, `rules: ["leaves"]`, `hasLiveDefault: true`.
- Static fallback `choices` in `setting-rows.json`:
  - `openrouter.model`: `Flash 1214 (default)` (`null`), `Auto-latest` (`~deepseek/deepseek-flash-latest`).
  - `openrouter.speed`: `Balanced (fp8)` (`"balanced"`), `Cheapest` (`"cheapest"`), `Fastest` (`"fastest"`).
- Add both keys to `MUST_LEAVE` in `scripts/gates/settings-complete.test.ts` and regenerate `apps/ios/Life/DesignSystem/Catalog/CatalogMetadata.swift` via `bun scripts/gen/catalog-metadata.ts`.
- Keep pill labels compact so `ChoicePills` in `SettingRow.swift` wraps cleanly; put price + host details in `caption`.

### 3. Live OpenRouter discovery (`apps/server/src/models/providers/openrouter-catalog.ts`)

- Public GETs (no API key, no user data, 5s timeout, 1-hour in-memory TTL using `clock()`):
  - `https://openrouter.ai/api/v1/models`
  - `https://openrouter.ai/api/v1/endpoints/zdr`
  - `https://openrouter.ai/api/v1/models/<slug>/endpoints` (for the active/selected model)
- Privacy comment at the fetch + `SECURITY.md` note: public catalog GET to `openrouter.ai` (already listed host; zero user data, zero key; only fetched when reading Settings → AI or resolving live hosts when `engine === "openrouter"`).
- **Strict Life-safety filter** for discovered models:
  - Present in ZDR endpoints (or `~deepseek/deepseek-flash-latest` / `~deepseek/deepseek-pro-latest` whose underlying target has ZDR endpoints)
  - `input_modalities` includes `"text"` and `"image"`
  - `supported_parameters` includes `"reasoning"`
  - `context_length >= 512_000`
  - Scoped to curated DeepSeek V4+ families (`deepseek/deepseek-v4*`, `~deepseek/deepseek-flash-latest`, `~deepseek/deepseek-pro-latest`), capped to top 5 choices (newest first) so pills stay scannable.
- **Dynamic ZDR host selection** (`hostsForOpenRouter(model, speed, routeSpeed)`):
  - Filters endpoints to ZDR + `status === 0` + `context_length >= 512_000` + `"reasoning"` supported.
  - Sorts by blended cost `(3 * prompt + completion) / 4`:
    - `balanced`: fp8 ZDR hosts (top 3), falling back to cheapest ZDR if a model has no fp8.
    - `cheapest`: all ZDR hosts (top 3).
    - `fastest`: priority/fast ZDR hosts (`/fast`, `/ultrafast`, or `service_tier === "priority"`, top 3) followed by `balanced` fallback.
  - Offline / fetch-failure fallback: always falls back to static `OPENROUTER_CHEAP_HOSTS` / `OPENROUTER_FAST_HOSTS` (never throws or blocks).
- **Important nuance on `changeSetting` validation**: validate `openrouter.model` syntactically via Zod (no network call required to save, so offline resets/changes work), and warn/reject only on invalid format.

### 4. Settings view enrichment (`apps/server/src/host/settings/settings-gate.ts`)

- In `readSettingsView`, when `openrouter.model` or `openrouter.speed` is requested and `current.engine === "openrouter"` (or `current.backfillEngine === "openrouter"`), fetch the cached OpenRouter catalog (best-effort, never fails `readSettingsView` offline):
  - Enrich `openrouter.model`'s `choices` with live discovered models (always preserving the currently saved value if not in the top 5 so the UI never loses selection).
  - Enrich `openrouter.model` and `openrouter.speed` `caption` with live pricing and resolved ZDR hosts (e.g. `deepinfra/fp8, morph/fp8 · $0.10 in / $0.29 out per 1M`).

### 5. Runtime routing (`apps/server/src/models/providers/api-engines.ts`, `llm.ts`)

- `llmFor(tier, engine)` reads `settings().openrouter` for working tiers (`deep`, `fast`, `instant`, `main`):
  - **`judge` stays pinned** to `OPENROUTER_DEEPSEEK` so eval baselines never drift.
  - Background memory tiers use `openrouter.speed ?? "balanced"` hosts; fallback stays `allmodels:deepseek/deepseek-v4.1-flash-abliterated@refuseless,hopper`.
  - If dynamic host cache is cold on a synchronous `llmFor` call, use static vetted defaults (`deepinfra/fp8,morph/fp8`) and warm the cache in the background (or resolve synchronously from cached catalog if warm) so `llmFor` stays synchronous and never breaks callers!
- `piRouteOf(speed)` reads `settings().openrouter`:
  - Uses configured model (default `deepseek/deepseek-v4.1-flash-1214`).
  - For `speed === "fast"` (interactive), uses `fastest` ZDR hosts for the chosen model; for `speed === "cheap"` (background), uses `openrouter.speed ?? "balanced"` hosts.

## Verification

1. Unit tests for `openrouter-catalog.ts` (mocked fetch: ZDR + image + reasoning + 512k filtering, blended cost ranking for `balanced`/`cheapest`/`fastest`, `~`-latest resolution, offline fallback, 1h TTL via `clock()`).
2. `settings-gate.test.ts`: live choices & captions enriched when `engine === "openrouter"`, preserved custom saved value, offline fallback, `leaves` rule enforcement.
3. `llm.test.ts` + `pi-runtime-spawn.test.ts`: `openrouter.model` and `openrouter.speed` affect working tiers and `piRouteOf`, while `judge` stays pinned.
4. Gates: `bun test scripts/gates/settings-complete.test.ts scripts/gates/imports.test.ts scripts/gates/what-leaves.test.ts`, `tsc --noEmit`, and the old linter on touched files.
