import { execSyncResult } from "../shared/script-cli";
import type { Zone } from "./folder-order";
import { MEMORY_ZONES, memoryZones } from "./folder-order";

// Zone order matters: narrow exceptions precede their containing layer.
const WHITESPACE = /\s+/u;
const words = (text: string): string[] => (text ? text.split(WHITESPACE) : []);
const AGENT_SERVICE_BASE = [
  ...MEMORY_ZONES,
  ...words(
    "core-pure core-clock core-io models sources todo-list payments personal records events agent-service-reads runtime-contract agent-service-store-writes wake-rule"
  ),
];
const AGENT_SERVICE_WITH_RUNTIMES: string[] = [
  ...AGENT_SERVICE_BASE,
  "agent-service-runtimes",
];
const AGENT_SERVICE_WITH_OWNER_REQUESTS: string[] = [
  ...AGENT_SERVICE_WITH_RUNTIMES,
  "agent-service-owner-requests",
];
const AGENT_SERVICE_WITH_ASSIGNMENTS: string[] = [
  ...AGENT_SERVICE_WITH_OWNER_REQUESTS,
  "agent-service-assignments",
];
const HOST_BASE = [
  ...MEMORY_ZONES,
  ...words(
    "core-pure core-clock core-io models sources todo-list payments personal records events agent-service-reads wire push-relay host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector"
  ),
];
const HOST_FULL: string[] = [
  ...HOST_BASE,
  ...words(
    "host-night host-messaging host-outputs host-backups host-matters host-entry host-http"
  ),
];
// The only boundary definition. Regenerate with bun scripts/gen/fallowrc.ts.
const zones: Zone[] = [
  [
    "core-tests",
    words("apps/server/src/core/**/*.test.ts"),
    words("core-clock core-pure core-io"),
  ],
  ["core-clock", words("apps/server/src/core/clock.ts"), words("")],
  [
    "core-io",
    words(
      `apps/server/src/core/add-ons.ts apps/server/src/core/agent-acts.ts apps/server/src/core/chat-file-token.ts apps/server/src/core/chrome.ts apps/server/src/core/codex-login.ts apps/server/src/core/developer-reporting.ts apps/server/src/core/embedder.ts apps/server/src/core/file-access.ts
apps/server/src/core/file-lines.ts apps/server/src/core/file-read-cache.ts apps/server/src/core/file-stamp.ts apps/server/src/core/file-trigger.ts apps/server/src/core/files.ts
apps/server/src/core/git.ts apps/server/src/core/gog.ts apps/server/src/core/hash.ts apps/server/src/core/helper-environment.ts apps/server/src/core/imessage-automation.ts
apps/server/src/core/jsonl.ts apps/server/src/core/lock.ts apps/server/src/core/log.ts apps/server/src/core/outputs.ts apps/server/src/core/paths.ts apps/server/src/core/pinned.ts
apps/server/src/core/platform.ts apps/server/src/core/proc.ts apps/server/src/core/process-start.ts apps/server/src/core/push-id.ts apps/server/src/core/replay.ts apps/server/src/core/secret.ts apps/server/src/core/settings.ts
apps/server/src/core/sqlite.ts apps/server/src/core/trace.ts`
    ),
    words("core-clock core-pure"),
  ],
  ["core-pure", words("apps/server/src/core/**"), words("core-clock")],
  [
    "records",
    words("apps/server/src/records/**"),
    words("core-pure core-clock core-io wire"),
  ],
  [
    "wire",
    words("apps/server/src/wire/**"),
    words("core-pure core-clock core-io"),
  ],
  ["push-relay", words("apps/push-relay/**"), words("")],
  // The voice server's one door into models/ (the owner's decision of 22 Dec 2026).
  [
    "voice-model-call",
    words("apps/server/src/models/voice-model-call*.ts"),
    words("core-pure core-clock core-io models"),
  ],
  [
    "models",
    words("apps/server/src/models/**"),
    words("core-pure core-clock core-io records wire"),
  ],
  [
    "sources",
    words("apps/server/src/sources/**"),
    words("core-pure core-clock core-io records wire push-relay"),
  ],
  [
    "todo-list",
    words("apps/server/src/todo-list/**"),
    words("core-pure core-clock core-io records wire"),
  ],
  [
    "payments",
    words("apps/server/src/payments/**"),
    words("core-pure core-clock core-io records wire"),
  ],
  ...memoryZones(),
  [
    "personal",
    words("apps/server/src/personal/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models sources todo-list payments records wire"
      ),
    ],
  ],
  [
    "events",
    words("apps/server/src/events/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models sources payments records wire"
      ),
    ],
  ],
  [
    "agent-service-reads",
    words("apps/server/src/agent-service-reads/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models sources todo-list payments personal records events wire"
      ),
    ],
  ],
  [
    "host-tests",
    words("apps/server/src/host/**/*.test.ts"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models sources todo-list payments personal records events agent-service-reads host-http host-entry wire push-relay host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "host-http",
    words("apps/server/src/host/http/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models sources todo-list payments personal records events agent-service-reads host-http wire push-relay host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "host-entry",
    words("apps/server/src/host/cli.ts apps/server/src/host/gateway.ts"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models sources todo-list payments personal records events agent-service-reads host-http wire push-relay host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  ["host-settings", words("apps/server/src/host/settings/**"), HOST_FULL],
  ["host-design", words("apps/server/src/host/design/**"), HOST_FULL],
  ["host-watcher", words("apps/server/src/host/watcher/**"), HOST_FULL],
  ["host-processes", words("apps/server/src/host/processes/**"), HOST_FULL],
  [
    "host-owner-requests",
    words("apps/server/src/host/owner-requests/**"),
    HOST_FULL,
  ],
  [
    "host-platform",
    words("apps/server/src/host/platform/**"),
    [
      ...HOST_BASE,
      ...words(
        "host-windows host-night host-messaging host-outputs host-backups host-matters host-entry host-http"
      ),
    ],
  ],
  ["host-setup", words("apps/server/src/host/setup/**"), HOST_FULL],
  ["host-agents", words("apps/server/src/host/agents/**"), HOST_FULL],
  ["host-status", words("apps/server/src/host/status/**"), HOST_FULL],
  ["host-acts", words("apps/server/src/host/acts/**"), HOST_FULL],
  ["host-search", words("apps/server/src/host/search/**"), HOST_FULL],
  [
    "host-integrations",
    words("apps/server/src/host/integrations/**"),
    HOST_FULL,
  ],
  ["host-connector", words("apps/server/src/host/connector/**"), HOST_FULL],
  [
    "host-commands",
    words("apps/server/src/host/commands/**"),
    [
      ...HOST_BASE,
      ...words(
        "host-commands host-night host-messaging host-outputs host-backups host-matters host-entry host-http"
      ),
    ],
  ],
  [
    "host-windows",
    words("apps/server/src/host/windows/**"),
    [
      ...HOST_BASE,
      ...words(
        "host-windows host-night host-messaging host-outputs host-backups host-matters host-entry host-http"
      ),
    ],
  ],
  ["host-night", words("apps/server/src/host/night/**"), HOST_FULL],
  ["host-messaging", words("apps/server/src/host/messaging/**"), HOST_FULL],
  ["host-outputs", words("apps/server/src/host/outputs/**"), HOST_FULL],
  ["host-backups", words("apps/server/src/host/backups/**"), HOST_FULL],
  ["host-matters", words("apps/server/src/host/matters/**"), HOST_FULL],
  [
    "agent-service-tests",
    words(
      "apps/server/src/agent-service/**/*.test.ts apps/server/src/agent-service/test-support/**"
    ),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-main-session agent-service-registered-agent-tools agent-service host-entry host-http wire push-relay host-settings host-design host-watcher host-processes host-owner-requests
host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters`
      ),
    ],
  ],
  [
    "runtime-contract",
    words("apps/server/src/agent-service/runtimes/contract.ts"),
    words("core-pure core-clock core-io"),
  ],
  [
    "agent-service-store-writes",
    words("apps/server/src/agent-service/store/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io records events agent-service-reads runtime-contract wire"
      ),
    ],
  ],
  [
    "wake-rule",
    words("apps/server/src/agent-service/wakes/wake-rule.ts"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io records events agent-service-reads agent-service-store-writes wire"
      ),
    ],
  ],
  [
    "agent-service-runtimes",
    words("apps/server/src/agent-service/runtimes/**"),
    [
      ...AGENT_SERVICE_BASE,
      ...words(
        "host-http wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-owner-requests",
    words("apps/server/src/agent-service/owner-requests/**"),
    [
      ...AGENT_SERVICE_WITH_RUNTIMES,
      ...words(
        "wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-assignments",
    words("apps/server/src/agent-service/assignments/**"),
    [
      ...AGENT_SERVICE_WITH_OWNER_REQUESTS,
      ...words(
        "wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-agent-turns",
    words("apps/server/src/agent-service/agent-turns/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        "wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-moves",
    words("apps/server/src/agent-service/moves/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        "agent-service-agent-turns wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-wakes",
    words("apps/server/src/agent-service/wakes/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        "agent-service-agent-turns agent-service-moves wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-main-session",
    words("apps/server/src/agent-service/main-session/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        `agent-service-agent-turns agent-service-moves agent-service-wakes wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search
host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters`
      ),
    ],
  ],
  [
    "agent-service-registered-agent-tools",
    words("apps/server/src/agent-service/registered-agent-tools/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-main-session host-http wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status
host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters`
      ),
    ],
  ],
  [
    "agent-service",
    words("apps/server/src/agent-service/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-main-session agent-service-registered-agent-tools host-entry host-http wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup
host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters`
      ),
    ],
  ],
  [
    "voice-tests",
    words(
      "apps/voice-server/**/*.test.ts packages/voice-db/**/*.test.ts apps/voice-server/**/fixtures/** apps/voice-server/src/test-support/**"
    ),
    words(
      "core-pure core-clock core-io push-relay sources voice-backup voice-cut voice-db voice-entry voice-intelligence voice-mac voice-naming voice-phone voice-push voice-reads voice-search voice-shared voice-speakers voice-store voice-thin-phone voice-transcribe voice-wiring voice-workers"
    ),
  ],
  [
    "voice-db",
    words("packages/voice-db/**"),
    words("core-pure core-clock core-io"),
  ],
  [
    "voice-shared",
    words("apps/voice-server/src/shared/**"),
    words("core-pure core-clock core-io voice-db"),
  ],
  [
    "voice-store",
    words("apps/voice-server/src/store/**"),
    words("core-pure core-clock core-io voice-db voice-shared"),
  ],
  [
    "voice-workers",
    words("apps/voice-server/src/worker-urls.ts"),
    words("voice-backup voice-naming voice-thin-phone"),
  ],
  [
    "voice-wiring",
    words("apps/voice-server/src/services.ts"),
    words(
      "push-relay voice-backup voice-db voice-intelligence voice-mac voice-naming voice-push voice-reads voice-search voice-shared voice-speakers voice-store voice-thin-phone voice-transcribe voice-workers"
    ),
  ],
  [
    "voice-entry",
    words("apps/voice-server/src/app.ts apps/voice-server/src/index.ts"),
    words(
      "core-pure core-clock core-io voice-model-call voice-backup voice-cut voice-db voice-naming voice-reads voice-routes voice-search voice-shared voice-store voice-wiring voice-workers"
    ),
  ],
  [
    "voice-phone",
    words("apps/voice-server/src/phone/**"),
    words("core-pure core-clock core-io voice-db voice-store"),
  ],
  [
    "voice-push",
    words("apps/voice-server/src/push/**"),
    words("push-relay voice-db voice-shared voice-store"),
  ],
  [
    "voice-mac",
    words("apps/voice-server/src/mac/**"),
    words("core-pure core-clock core-io voice-db voice-shared voice-store"),
  ],
  [
    "voice-cut",
    words("apps/voice-server/src/cut/**"),
    words("core-pure core-clock core-io voice-db voice-shared voice-store"),
  ],
  [
    "voice-thin-phone",
    words("apps/voice-server/src/thin-phone/**"),
    words(
      "core-pure core-clock core-io voice-cut voice-db voice-shared voice-store"
    ),
  ],
  [
    "voice-speakers",
    words("apps/voice-server/src/speakers/**"),
    words("core-pure core-clock core-io voice-db voice-shared voice-store"),
  ],
  [
    "voice-transcribe",
    words("apps/voice-server/src/transcribe/**"),
    words(
      "core-pure core-clock core-io voice-cut voice-db voice-mac voice-push voice-shared voice-store"
    ),
  ],
  [
    "voice-intelligence",
    words("apps/voice-server/src/intelligence/**"),
    words(
      "core-pure core-clock core-io voice-db voice-mac voice-push voice-shared voice-speakers voice-store voice-transcribe"
    ),
  ],
  [
    "voice-naming",
    words("apps/voice-server/src/naming/**"),
    words(
      "core-pure core-clock core-io voice-db voice-intelligence voice-mac voice-shared voice-speakers voice-store voice-transcribe"
    ),
  ],
  [
    "voice-search",
    words("apps/voice-server/src/search/**"),
    words(
      "core-pure core-clock core-io voice-db voice-shared voice-store voice-transcribe"
    ),
  ],
  [
    "voice-backup",
    words("apps/voice-server/src/backup/**"),
    words(
      "core-pure core-clock core-io voice-db voice-push voice-shared voice-store"
    ),
  ],
  [
    "voice-reads",
    words("apps/voice-server/src/reads/**"),
    words(
      "core-pure core-clock core-io voice-backup voice-db voice-intelligence voice-mac voice-naming voice-phone voice-push voice-shared voice-speakers voice-store voice-transcribe"
    ),
  ],
  [
    "voice-routes",
    words("apps/voice-server/src/routes/**"),
    words(
      "core-pure core-clock core-io push-relay voice-backup voice-cut voice-db voice-intelligence voice-mac voice-naming voice-phone voice-push voice-reads voice-shared voice-speakers voice-store voice-thin-phone voice-transcribe voice-voices voice-wiring"
    ),
  ],
  ["voice-voices", words("apps/voice-server/src/voices/**"), words("")],
  ["design", words("apps/design/**"), words("")],
];

const config = {
  $schema:
    "https://raw.githubusercontent.com/fallow-rs/fallow/main/schema.json",
  entry: [
    "scripts/**/*.ts",
    "scripts/gen/product-map.mjs",
    "scripts/gen/product-view/build.mjs",
    "scripts/gen/product-view/view-walk.js",
    "scripts/gen/product-view/view.js",
    "assets/**/*.css",
    "apps/web-relay/relay.ts",
    "apps/web-relay/cli.ts",
    "apps/push-relay/relay.ts",
    "apps/voice-server/fixtures/fake-restic.ts",
    "scripts/voice/*.ts",
    "apps/server/src/agent-service/runtimes/send-guard-hook.ts",
    "apps/server/src/agent-service/runtimes/t3/t3-tool-shim.ts",
    "apps/server/src/host/search/search-worker.ts",
    // Bun Worker entrypoints, loaded by URL from worker-urls.ts.
    "apps/voice-server/src/thin-phone/vad-worker.ts",
    "apps/voice-server/src/naming/voice-map-worker.ts",
    "apps/voice-server/src/backup/archive-copy-worker.ts",
    // Tool configs: bun fmt and bun lint load these (and lint's plugin) by path.
    "oxfmt.config.ts",
    "oxlint.config.ts",
    "rules/lint/life.ts",
    // Spawned by its race tests as a second process, by path.
    "apps/server/src/test-data/owner-requests-second-process.ts",
  ],
  ignoreUnresolvedImports: ["./tokens.css", "./cloud.js", "./plotly.js"],
  ignoreDependencies: [
    "@openai/codex",
    "fallow",
    "ultracite",
    "lucide-static",
    "playwright-core",
    "svgpath",
  ],
  ignorePatterns: [".claude/**", "docs/design/**", "docs/handoff/*.html"],
  health: { maxCyclomatic: 20, maxCognitive: 25, maxCrap: 350 },
  ignoreExportsUsedInFile: true,
  boundaries: {
    zones: zones.map(([name, patterns]) => ({ name, patterns })),
    rules: zones.map(([name, , allow]) => ({ from: name, allow })),
  },
  ignoreBinaries: ["pdfunite", "xcodegen"],
  rulePacks: ["rules/fallow/life.json"],
  typeAware: { enabled: true, require: "complete" },
  rules: { "private-type-leaks": "off" },
};
if (import.meta.main) {
  const target = new URL("../../.fallowrc.json", import.meta.url);
  await Bun.write(target, `${JSON.stringify(config, undefined, 2)}\n`);
  const result = execSyncResult(["bun", "fmt", target.pathname]);
  if (result.code !== 0) {
    throw new Error(result.stderr);
  }
}

export { config as fallowrcConfig };
