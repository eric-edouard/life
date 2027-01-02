import { execSyncResult } from "../shared/script-cli";
import type { Zone } from "./folder-order";
import {
  HOST_ZONES,
  hostZones,
  MEMORY_ZONES,
  memoryZones,
} from "./folder-order";

// Zone order matters: narrow exceptions precede their containing layer.
const WHITESPACE = /\s+/u;
const words = (text: string): string[] => (text ? text.split(WHITESPACE) : []);
const AGENT_SERVICE_BASE = [
  ...MEMORY_ZONES,
  ...words(
    "core-pure core-clock core-io models voice-server phone-push sources todo-list payments personal records events agent-service-reads agent-service-contracts agent-service-store-writes"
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
const WEB_RELAY_WIRE_HOSTS = new Set(
  words("host-backups host-connector host-http host-windows host-tests")
);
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
apps/server/src/core/git.ts apps/server/src/core/gog.ts apps/server/src/core/hash.ts apps/server/src/core/helper-environment.ts apps/server/src/core/host-lease.ts apps/server/src/core/host-update-dir.ts apps/server/src/core/imessage-automation.ts
apps/server/src/core/jsonl.ts apps/server/src/core/live-voice-providers.ts apps/server/src/core/lock.ts apps/server/src/core/log.ts apps/server/src/core/notification-sounds.ts apps/server/src/core/outputs.ts apps/server/src/core/paths.ts apps/server/src/core/pi-login.ts apps/server/src/core/pinned.ts
apps/server/src/core/platform.ts apps/server/src/core/proc.ts apps/server/src/core/process-start.ts apps/server/src/core/push-id.ts apps/server/src/core/replay.ts apps/server/src/core/restic-locks.ts apps/server/src/core/secret.ts apps/server/src/core/settings.ts
apps/server/src/core/sqlite.ts apps/server/src/core/trace.ts apps/server/src/core/windows-powershell.ts`
    ),
    words("core-clock core-pure"),
  ],
  ["core-pure", words("apps/server/src/core/**"), words("core-clock")],
  [
    "records-tests",
    words("apps/server/src/records/**/*.test.ts"),
    words("core-pure core-clock core-io records wire"),
  ],
  [
    "records",
    words("apps/server/src/records/**"),
    words("core-pure core-clock wire"),
  ],
  ["wire", words("apps/server/src/wire/**"), words("core-pure core-clock")],
  ["push-relay", words("apps/push-relay/**"), words("")],
  ["web-relay-wire", words("apps/web-relay/wire.ts"), words("")],
  ["web-relay", words("apps/web-relay/**"), words("web-relay-wire")],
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
    "voice-server-tests",
    words("apps/server/src/voice-server/**/*.test.ts"),
    words(
      "core-pure core-clock core-io records wire push-relay voice-server voice-server-db sources"
    ),
  ],
  // The voice store's database: a file outside `voice-server/` holds a `Store`, which runs no SQL.
  [
    "voice-server-db",
    words("apps/server/src/voice-server/voice-store-db.ts"),
    words(""),
  ],
  [
    "voice-server",
    words("apps/server/src/voice-server/**"),
    words("core-pure core-clock core-io records wire voice-server-db"),
  ],
  [
    "phone-push",
    words("apps/server/src/phone-push/**"),
    words("core-pure core-clock core-io records wire push-relay voice-server"),
  ],
  [
    "sources",
    words("apps/server/src/sources/**"),
    words("core-pure core-clock core-io records wire voice-server"),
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
  [
    "plugins",
    words("apps/server/src/plugins/**"),
    words(
      "core-pure core-clock core-io wire records sources payments memory-units"
    ),
  ],
  ...memoryZones(),
  [
    "personal",
    words("apps/server/src/personal/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models voice-server sources todo-list payments records wire"
      ),
    ],
  ],
  [
    "events",
    words("apps/server/src/events/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models voice-server sources payments records wire"
      ),
    ],
  ],
  [
    "agent-service-reads",
    words("apps/server/src/agent-service-reads/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io models voice-server sources todo-list payments personal records events wire"
      ),
    ],
  ],
  ...hostZones().map(([name, patterns, allow]): Zone => [
    name,
    patterns,
    WEB_RELAY_WIRE_HOSTS.has(name) ? [...allow, "web-relay-wire"] : allow,
  ]),
  [
    "agent-service-tests",
    words(
      "apps/server/src/agent-service/**/*.test.ts apps/server/src/agent-service/test-support/**"
    ),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...HOST_ZONES,
      ...words(
        "agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-main-session agent-service-registered-agent-tools agent-service host-entry host-http wire push-relay"
      ),
    ],
  ],
  [
    "agent-service-contracts",
    words("apps/server/src/agent-service/contracts/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io records events agent-service-reads wire"
      ),
    ],
  ],
  [
    "agent-service-store-writes",
    words("apps/server/src/agent-service/store/**"),
    [
      ...MEMORY_ZONES,
      ...words(
        "core-pure core-clock core-io records events agent-service-reads agent-service-contracts wire"
      ),
    ],
  ],
  [
    "agent-service-runtimes",
    words("apps/server/src/agent-service/runtimes/**"),
    [...AGENT_SERVICE_BASE, ...words("host-connector host-platform wire")],
  ],
  [
    "agent-service-owner-requests",
    words("apps/server/src/agent-service/owner-requests/**"),
    [
      ...AGENT_SERVICE_WITH_RUNTIMES,
      ...words("host-acts host-health host-owner-requests wire"),
    ],
  ],
  [
    "agent-service-assignments",
    words("apps/server/src/agent-service/assignments/**"),
    [
      ...AGENT_SERVICE_WITH_OWNER_REQUESTS,
      ...words(
        "host-acts host-matters host-messaging host-owner-requests wire"
      ),
    ],
  ],
  [
    "agent-service-agent-turns",
    words("apps/server/src/agent-service/agent-turns/**"),
    [...AGENT_SERVICE_WITH_ASSIGNMENTS, ...words("host-owner-requests wire")],
  ],
  [
    "agent-service-moves",
    words("apps/server/src/agent-service/moves/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words("agent-service-agent-turns host-acts wire"),
    ],
  ],
  [
    "agent-service-wakes",
    words("apps/server/src/agent-service/wakes/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        "agent-service-agent-turns agent-service-moves host-health host-matters wire"
      ),
    ],
  ],
  [
    "agent-service-main-session",
    words("apps/server/src/agent-service/main-session/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...HOST_ZONES,
      ...words(
        "agent-service-agent-turns agent-service-moves agent-service-wakes wire"
      ),
    ],
  ],
  [
    "agent-service-registered-agent-tools",
    words("apps/server/src/agent-service/registered-agent-tools/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...HOST_ZONES,
      ...words(
        "agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-main-session host-http wire"
      ),
    ],
  ],
  [
    "agent-service",
    words("apps/server/src/agent-service/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...HOST_ZONES,
      ...words(
        "agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-main-session agent-service-registered-agent-tools host-entry host-http wire"
      ),
    ],
  ],
  [
    "voice-tests",
    words(
      "apps/voice-server/**/*.test.ts packages/voice-db/**/*.test.ts apps/voice-server/**/fixtures/** apps/voice-server/src/test-support/**"
    ),
    words(
      "core-pure core-clock core-io push-relay voice-server voice-backup voice-cut voice-db voice-entry voice-intelligence voice-mac voice-keeping voice-naming voice-phone voice-push voice-reads voice-search voice-shared voice-speakers voice-store voice-thin-phone voice-transcribe voice-wake voice-wiring voice-workers"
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
      "push-relay voice-backup voice-db voice-intelligence voice-mac voice-keeping voice-naming voice-push voice-reads voice-search voice-shared voice-speakers voice-store voice-thin-phone voice-transcribe voice-wake voice-workers"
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
    "voice-keeping",
    words("apps/voice-server/src/keeping/**"),
    words(
      "core-pure core-clock voice-cut voice-db voice-shared voice-speakers voice-store voice-transcribe"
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
    "voice-wake",
    words("apps/voice-server/src/wake/**"),
    words(
      "core-clock core-io voice-db voice-shared voice-store voice-transcribe"
    ),
  ],
  [
    "voice-reads",
    words("apps/voice-server/src/reads/**"),
    words(
      "core-pure core-clock core-io voice-backup voice-db voice-intelligence voice-mac voice-naming voice-phone voice-push voice-shared voice-speakers voice-store voice-transcribe voice-wake"
    ),
  ],
  [
    "voice-routes",
    words("apps/voice-server/src/routes/**"),
    words(
      "core-pure core-clock core-io push-relay voice-backup voice-cut voice-db voice-intelligence voice-mac voice-naming voice-phone voice-push voice-reads voice-shared voice-speakers voice-store voice-thin-phone voice-transcribe voice-voices voice-wake voice-wiring"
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
    "assets/**/*.css",
    "apps/web-relay/relay.ts",
    "apps/web-relay/cli.ts",
    "apps/push-relay/relay.ts",
    "apps/voice-server/fixtures/fake-restic.ts",
    "scripts/voice/*.ts",
    "apps/server/src/agent-service/runtimes/send-guard-hook.ts",
    "apps/server/src/host/search/search-worker.ts",
    // Bun Worker entrypoints, loaded by URL from worker-urls.ts.
    "apps/voice-server/src/thin-phone/vad-worker.ts",
    "apps/voice-server/src/naming/voice-map-worker.ts",
    "apps/voice-server/src/backup/archive-copy-worker.ts",
    "apps/voice-server/src/backup/archive-health-worker.ts",
    // Tool configs: bun fmt and bun lint load these (and lint's plugin) by path.
    "oxfmt.config.ts",
    "oxlint.config.ts",
    "rules/lint/life.ts",
    // Spawned by its race tests as a second process, by path.
    "apps/server/src/test-data/import-stopped-process.ts",
    "apps/server/src/test-data/owner-requests-second-process.ts",
    "apps/server/src/test-data/plugin-worker.ts",
    // Reference plugin subprocess entrypoints executed via plugin.json command.
    "examples/plugins/*/server.ts",
  ],
  ignoreUnresolvedImports: ["./tokens.css", "./cloud.js", "./plotly.js"],
  ignoreDependencies: [
    "@openai/codex",
    "fallow",
    "ultracite",
    "lucide-static",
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
