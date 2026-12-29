# Life Chat Speed Guard — Plan (29 Dec 2026)

Stop slow Life chat builds from ever reaching the phone while keeping merges to `main` fast.

## 1. Measure & Thresholds

- **Primary measure:** retired hardware CPU instructions (`ri_instructions` via macOS `proc_pid_rusage(RUSAGE_INFO_V4)`) of the `Life.app` simulator process (`UIKitApplication:com.ericedouard.life[`) over a fixed interaction window on a generated heavy chat. Logged alongside `ri_cpu_time_qos_user_interactive` (main-thread CPU ms) and `wallMs`.
- **Why retired instructions over wall-clock / FPS / `xctrace`:**
  - Immune to machine load, run-queue starvation, thermal throttling, and P-core/E-core frequency scaling on a busy build host.
  - Zero attach overhead (< 1 ms before/after snapshot) and zero `.trace` / ktrace files.
- **Naming slow functions:** one short 3 s `/usr/bin/sample <pid> 3 20 -mayDie` (50 Hz) runs mid-scroll to list the heaviest `(in Life)` frames on `com.apple.main-thread`. On `0fc8f24eea` it names the exact `#6447` culprits (`ThreadView.body.getter`, `ThreadRequests.threadRows`, `RequestThreadItem.latestRef`, `ThreadRequests.remainderChild`, `ThreadRequests.knownCards.getter`), matching the real device profile.
- **Threshold:** `400,000M` (400 B) retired instructions (median of runs; 1 run in `phone-archive.ts`, or median of 3 when calibrating).
  - **Quiet-host 3-version × 5-run benchmark:**
    - `0fc8f24eea` (slow, `#6447`): `883B–1,121B` (median `1,052B`; main CPU `80.0s–102.1s`) → **5/5 flagged**.
    - `0fc8f24eea` + `#6507` (fast): `131B–239B` (median `139B`; main CPU `15.3s–27.4s`) → **0/5 flagged**.
    - `4dfe43b172` (before `#6447`): `138B–257B` (median `154B`; main CPU `16.0s–28.8s`) → **0/5 flagged**.
  - **Busy-host acceptance round (load averages 11.6–85.1):**
    - `0fc8f24eea` (slow, `#6447`, 2 runs): `747B`, `1,013B` (main CPU `45.9s`, `61.3s`) → **2/2 flagged**.
    - `0fc8f24eea` + `#6507` (fast, 2 runs at load `78.8 / 85.1 / 68.2`): `249B`, `271B` (main CPU `19.0s`, `18.3s`) → **0/2 flagged**.
  - Across all 19 runs (quiet + busy host), worst fast (`271B`) to best slow (`747B`) is a **2.75× gap** (**7.6×** on quiet medians), flagging **7/7** slow runs and **0/12** fast runs. Notice `mainCpuMs` halved between hosts (`94.5s` vs `45.9s–61.3s`) while `ri_instructions` stayed in the same band, confirming hardware retired instructions beat CPU time across machines.

## 2. Where Each Part Plugs In

1. **Part 1 — Generated heavy chat (`scripts/e2e/heavy-chat.ts`):**
   - Pure code generator (no giant JSON committed): 300 known cards of mixed kinds/states (`needs_you`, `settled`, `later`, `dismissed`), 20 `remainderOf` chains, ~20 `replacedBy` chains, ≥ 8 open drafts, 200 turns with long Markdown answers and 4 `life:visual` blocks, plus a paced streaming reply (`pace: 0.06`). Made-up people only.
   - Materializes into a scratch dir for `-e2eScenario` / `-e2eFixtures`, usable by any `LifeE2E` flow on iOS; Android mirrors the same generator shape in Kotlin for `MadeUpLife`.
2. **Part 2 — Pre-offer phone speed check (`scripts/release/phone-speed-check.ts` + `apps/ios/LifeE2E/ChatSpeedTests.swift`):**
   - Called from `scripts/release/phone-archive.ts` right after `phone-launch-check.ts`, sharing the same `Release` simulator build (`ENABLE_TESTABILITY=YES`, `DEBUG` E2E harness compiled in) and ephemeral simulator.
   - Fixed script: load heavy chat → 2 slow scrolls up, 1 slow down → 2 fast flicks up, 2 fast down → open & dismiss keyboard → send prompt & wait for streamed answer to complete.
   - Never blocks landing on `main`. Follows `phone-launch-check.ts`'s exit contract: exit `65` = commit too slow (fails offer, prints slowest `Life` functions), exit `75` = simulator/profiler unavailable (release waits, never passes silently).
3. **Part 3 — Real-phone freeze alarm (`scripts/release/crash-watch.ts`):**
   - **Root cause of zero `kind = 'hang'` rows:** `HealthReporter.swift`, `DiagnosticUpload.swift`, and `storeDiagnostic` are all wired correctly (`crash`: 291, `cpu_exception`: 48, `disk_write_exception`: 29). Apple's MetricKit counts every hang **> 250 ms** in the daily `HangTimeMetric` histogram (`metrics["hangs"]`: 5–54/day), but only emits a `HangDiagnostic` (`kind = 'hang'`) for sustained freezes **≥ 1 second** (subject to OS sampling and never with a debugger attached). The `#6447` freezes peaked at **0.94 s** — felt painfully, counted in daily `metrics["hangs"]`, but just under MetricKit's 1 s diagnostic cutoff. Meanwhile `diagnostics-recent.ts` strips `kind === "metrics"`, so `crash-watch.ts` never sees them.
   - **Fix:** Keep watching `kind = 'hang'` diagnostics, and extend `crash-watch.ts` to also inspect daily `metrics` rows already stored in `archive.sqlite` (`metrics["hangs"]` and `metrics["foregroundSeconds"]`): alarm when the delivered build's hang rate jumps above baseline (e.g. `≥ 10 hangs/hr` and `≥ 2×` the 14-day median across earlier builds, with `foregroundSeconds ≥ 600`). Zero new data leaves the phone (already covered by `SECURITY.md`).
4. **Part 4 — Rule & acceptance criteria:**
   - Add one rule to `.claude/rules/surfaces.md` and one line to `docs/design/thread-scroll-acceptance.md`: row-drawing code only looks up prepared data; any search, sort, or list rebuild happens once when data arrives; chat changes quote `phone-speed-check.ts` as proof.
   - No fragile regex linter; machine enforcement is `phone-speed-check.ts` + O(N) scaling unit tests (`ThreadActionableSliceTests`).

## 3. Android

- **Heavy chat:** port `heavy-chat.ts`'s exact shape to a small Kotlin generator under `apps/android/app/src/androidTest/` fed into `MadeUpLife`.
- **Speed check in `.github/workflows/android.yml`:** GitHub's `ubuntu-24.04` emulator runs software rendering (`swiftshader_indirect`) with animations off, so frame timings (`FrameMetrics`) are not reliable there. Instead, cover Android with (a) a deterministic O(N) scaling unit test on thread/card preparation in `testDebugUnitTest` (300 vs 1200 cards) and (b) an instrumented heavy-chat scroll test in `e2e` checking main-thread CPU time (`Debug.threadCpuTimeNanos()`) / Compose recomposition count if noise stays bounded.

## 4. Runtime & What This Will Not Catch

- **Runtime:** ~45–60 s on top of `phone-launch-check.ts` when sharing the `Release` simulator build and booted simulator (total launch + speed gate ~2–4 min warm, under the 5 min budget).
- **Will not catch:**
  - GPU, compositor, or CoreAnimation hitches that burn little main-thread CPU.
  - Real-hardware-only effects: 120 Hz ProMotion timing, thermal throttling, Metal/WebKit GPU shader stalls, or real-device memory pressure.
  - Slowdowns on screens outside the main Life chat (Messaging, Search, Settings, Matter pages) or regressions that only trigger with > 300 cards / real user attachments.
  - Small regressions (e.g. +20% CPU) that stay under the `400B` instruction ceiling (deliberately set with headroom to guarantee zero false positives on busy hosts).
