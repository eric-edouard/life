# Should Life ship Bun 1.5 AOT?

**Wait.** Keep the existing standalone bundles on both hosts. The shared helper must be able to run the send guard and tool bridge. Bun 1.5.0's experimental AOT executable omits the Bun CLI those scripts use. The gateway is the first candidate to retest once that dependency is gone.

## Mac results

Mac arm64, Bun 1.5.0, source revision `ba8beb9151`. Medians across three runs per build. A is the shipped packaging recipe and B is AOT. The snapshot occupied 4,639,112 KiB. One SQLite document attachment could not be backed up and was excluded. All 12 Life archive databases and both selected chat state databases were copied. The separate Messages and WhatsApp app stores were unavailable.

| Gateway metric | A · bundle | B · AOT |
| --- | ---: | ---: |
| Fresh process to ready | 4634 ms | 1090 ms |
| Idle CPU, five minutes | 0.18 s | 0.07 s |
| Idle CPU, one core | 0.060 % | 0.023 % |
| Steady RSS | 138.1 MiB | 56.2 MiB |
| Peak RSS | 202.4 MiB | 140.6 MiB |
| HTTP p50 | 67.3 µs | 60.8 µs |
| HTTP p95 | 314.4 µs | 373.0 µs |
| CPU per request | 50.00 µs | 32.50 µs |
| Helper size | 157.07 MB | 104.56 MB |
| Helper build | 0.338 s | 7.399 s |

Peak RSS fell 31% and idle CPU fell 61%, saving just 0.11 CPU seconds per five minutes. Steady RSS fell 59% by median, but varied widely even within each build as macOS reclaimed pages. All six gateways completed with empty stderr. Load averages moved from 238.19 / 128.77 / 244.35 to 83.36 / 90.26 / 190.48 over 300.02 seconds. The installed gateway used much more memory. The watcher and agent service each used over four times the installed gateway’s CPU. A gateway-only AOT package would leave those processes unchanged.

The shared Mac was busy. Startup includes process launch, sandbox setup, first-use OS checks and the first local response. Each pair favored AOT for startup, but the size of the gain varied widely. Request CPU and latency changed direction between pairs. These six samples do not establish a reliable speedup under load.

| Run | Load averages (1 / 5 / 15 min) | Ready ms | p50 µs | p95 µs | CPU µs/request | Idle s | Steady / peak MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 bundle | 125.48 / 96.66 / 240.03 | 1183 | 58.3 | 137.7 | 36.25 | 0.18 | 65.1 / 213.7 |
| 2 aot | 127.60 / 97.58 / 239.51 | 1090 | 104.2 | 489.0 | 56.25 | 0.07 | 56.0 / 140.6 |
| 3 aot | 126.19 / 97.79 / 238.75 | 3098 | 47.2 | 373.0 | 32.50 | 0.06 | 56.2 / 130.7 |
| 4 bundle | 133.62 / 99.80 / 238.64 | 4897 | 138.9 | 1137.3 | 77.50 | 0.13 | 138.1 / 191.6 |
| 5 bundle | 224.01 / 122.34 / 243.48 | 4634 | 67.3 | 314.4 | 50.00 | 0.21 | 183.8 / 202.4 |
| 6 aot | 234.90 / 126.28 / 244.16 | 965 | 60.8 | 125.9 | 25.00 | 0.08 | 134.8 / 141.1 |

### Installed app during the same window

Read-only ps samples of existing processes. The installed gateway also had real clients and integrations available. Its workload differs from the offline replay. These readings give context only. Peak here is the largest sample in the window.

| Process | CPU seconds | CPU % of one core | Median RSS MiB | Sampled peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Life | 0.19 | 0.063 | 35.0 | 35.3 |
| archive | 1.74 | 0.580 | 94.4 | 99.3 |
| gateway | 7.95 | 2.650 | 685.0 | 807.0 |
| watch | 36.66 | 12.219 | 1574.5 | 1799.2 |
| chat-sync | 4.99 | 1.663 | 241.6 | 263.7 |
| agent-service | 36.67 | 12.222 | 217.9 | 237.2 |
| voice-server | 13.89 | 4.630 | 228.9 | 273.2 |

## What runs all day

- [Life.app's Swift supervisor](../../../apps/mac/Sources/LifeAppCore/Supervisor.swift) starts the packaged helper. [The Mac list](../../../apps/server/src/host/platform/host-platform-mac.ts) is `archive`, `gateway`, `watch`, `chat-sync` and optionally `agent-service`. The nightly command runs periodically. The [helper build](../../../scripts/packaging/helper.ts) already uses `bun build --compile --minify` with dotenv and bunfig autoload off. One binary contains `life-entry.ts` and the search worker. The latter runs in worker threads on demand.
- [Windows](../../../scripts/packaging/windows.ts) cross-builds the same entries into `life.exe`. With no arguments that executable is also the supervisor and local setup server. It runs archive, gateway, watch and optional agent service, plus voice when configured. There is no Mac chat-sync job there.
- [Voice](../../../apps/server/src/host/processes/voice.ts) uses launchd on Mac and the Windows supervisor on PC. The `voice run` wrapper hands off to the child. [The separate Bun voice server](../../../apps/voice-server/scripts/build-server.ts) bundles VAD, voice-map and archive-copy workers, migrations and ONNX assets. The other voice jobs use native or Python programs. Embedded T3 runs on bundled Node. Its stdio tool bridges can live for a session. The guard hooks run per tool call.

## Compatibility

[The hook launcher](../../../apps/server/src/agent-service/runtimes/send-guard-env.ts) and [tool bridges](../../../apps/server/src/agent-service/runtimes/t3/t3-runtime.ts) invoke the helper with a JS path and `BUN_BE_BUN=1`. [Bun's compatibility notes](https://bun.com/docs/compiler/compatibility) require a non-AOT build for that mode. With that environment the actual AOT helper refused a harmless external script before it ran (exit 70), reporting that the executable lacks the Bun command line. The bundle printed the expected marker and exited zero. This breaks both launch contracts. No agent was started.

All eight individual `bun check --no-script --aot --explain=json <entry>` commands exited zero. The table gives the compiler’s static cause counts, including dependencies. Shared code appears in multiple rows. These counts are neither observed calls nor a runtime profile.

| Entry | Causes | Highest ranked example |
| --- | ---: | --- |
| life-entry | 25,456 | Object spread changes the shape of the assignment positions object |
| search-worker | 5,689 | Building a bridged source descriptor |
| send-guard-hook | 864 | Command parsing callback |
| t3-tool-shim | 30 | Response body read |
| Voice index | 46,972 | Deleting a schema property in voices-call |
| vad-worker | 2,208 | Passing inputs into the model |
| voice-map-worker | 2,436 | Same schema change |
| archive-copy-worker | 1,120 | Message handler called from outside the bundle |

The helper build warned about nine variable regex patterns, optional iroh targets and a computed import, node-forge workers and a reflect-metadata assignment. An isolated Mac arm64 AOT probe loaded the installed iroh addon and found both Endpoint and SecretKey with network and checkout access denied. The 131.5 MB voice executable also built, with the three worker entries, migrations and ONNX assets. Its warnings included unresolved worker paths, dynamic ONNX and audio imports and writes to built-ins in the embedded Plotly browser asset. The warnings alone do not prove those paths fail. The voice executable was never started.

A separate small Mac AOT executable returned 42 from each of direct eval, new Function, an in-memory bun:sqlite query, a literal dynamic import, a file imported with `type: "file"` and a node:worker_threads worker passed as an extra entry. The compiler still warned TS100082 about resolving the worker path. This tests the primitives only. The gateway had no pairing key, so the gateway’s relay and paired phone path remain unverified. Keep the explicit worker entries and test actual searches, ONNX loading and embedded files from an installed app without a checkout. Computed imports of unbundled code need separate examination. Avoid enabling arbitrary disk code loading as a blanket fix.

## Scope and rerun

On a Mac with Bun 1.5.0 and the local installation, from a checkout with frozen dependencies installed, run

```sh
tools/heavy.sh bun scripts/bench/bun-compile-bench.ts --private-copy
```

This explicitly reads private data. Keep the output local. Add `--smoke` for one short pair. The script makes a private temporary snapshot of the data tree (excluding Git metadata, symlinks and SQLite sidecars), the two chat state databases and Life’s SQLite archives. SQLite uses read-only source connections and `.backup`. Each copy is then switched to rollback journaling. An initial run with WAL-mode copies failed to warm the chat list in both builds and was discarded. A focused reproduction failed with WAL and loaded four messaging sources with rollback journaling. Other files use independent copies with copy-on-write where available. Each gateway gets its own clone of memory, truth, state and archives. Bulk documents and imports are shared read-only from the snapshot. Database backups are individually consistent, taken in succession. The state copy retains only the source selection from settings, a reserved example connector origin and the chat databases. macOS denied read-only SQLite access to the separate Messages and WhatsApp app stores. The run excluded those two sources. This understates a full chat workload. No live keys, credentials, agents or action settings are installed. Each child has its own home, machine directory, state, data and high loopback ports. The macOS sandbox denies outbound connections, Apple events, reads under /Users, writes outside the private instance and execution beyond the helper and Git. Only the gateway runs. The script removes its temporary tree on completion.

The script prints each run as JSON alongside uptime. Take the middle of the three results for each variant and metric. Builds and request batches run serially in AB BA AB order. Both use the normal helper entry points and flags with reporting disabled. The candidate uses `bun compile`. Ready means a fresh process, both listener announcements and the first authenticated local handoff response. Disk caches are left warm. Each process warms the real chat fold at startup and handles 80 warm-up requests, then 8,000 sequential loopback requests split equally between authenticated local handoff reads, issuer metadata, resource metadata and unauthenticated MCP challenges. Status codes and successful JSON bodies are checked. No connector pairing, authenticated MCP tool calls, live traffic replay, models or sends. These timings describe light HTTP work with the real dataset resident. They cannot predict search, ingestion or inference costs.

After the serial batches all six processes idle together for five minutes under the same load. CPU is the delta of process CPU time from ps (0.01 s resolution), excluding children. One fully busy core is 100%. Steady RSS is the median of five-second samples. Peak is the kernel high-water mark over each child lifetime. Shared pages count in each RSS. Avoid summing them to estimate physical savings.

## Adoption cost

A flag change builds the candidate. Shipping it requires moving both external scripts to explicit executable entry points or retaining a separate runtime, then proving tool access and guard refusals end to end. A second gateway-only executable duplicates runtime and packaging work. Voice has independent worker and asset risks and no measured benefit here.

Before switching, validate diagnostic stacks, build IDs and crash symbolication with a deliberate test failure. AOT debugger support needs an inspector-enabled build. Recheck hardened runtime entitlements, nested helper signatures, notarization and clean-machine launches. Windows still needs a native install, tray/setup, worker paths, phone addon, update and restart checks. None of those release checks ran. Revisit after compiler stabilization and a measured win on repeated real operations.
