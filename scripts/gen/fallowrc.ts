import { execSyncResult } from "../shared/script-cli";

// Zone order matters: narrow exceptions precede their containing layer.
const WHITESPACE = /\s+/u;
const words = (text: string): string[] => (text ? text.split(WHITESPACE) : []);
const MEMORY_BASE = words(
  "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs"
);
const AGENT_SERVICE_BASE = words(
  `core-pure core-clock core-io models sources todo-list payments apify web-search memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units
memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry personal records events agent-service-reads runtime-contract agent-service-store-writes wake-rule`
);
const AGENT_SERVICE_WITH_RUNTIMES: string[] = [
  ...AGENT_SERVICE_BASE,
  "agent-service-runtimes",
];
const AGENT_SERVICE_WITH_T3: string[] = [
  ...AGENT_SERVICE_WITH_RUNTIMES,
  "agent-service-t3",
];
const AGENT_SERVICE_WITH_OWNER_REQUESTS: string[] = [
  ...AGENT_SERVICE_WITH_T3,
  "agent-service-owner-requests",
];
const AGENT_SERVICE_WITH_ASSIGNMENTS: string[] = [
  ...AGENT_SERVICE_WITH_OWNER_REQUESTS,
  "agent-service-assignments",
];
const HOST_BASE = words(
  `core-pure core-clock core-io models sources todo-list payments apify memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index
memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry personal records events agent-service-reads wire push-relay host-settings host-design host-watcher host-processes
host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector`
);
const HOST_FULL: string[] = [
  ...HOST_BASE,
  ...words(
    "host-night host-messaging host-outputs host-backups host-matters host-entry host-http"
  ),
];
type Zone = [name: string, patterns: string[], allow: string[]];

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
      `apps/server/src/core/add-ons.ts apps/server/src/core/agent-acts.ts apps/server/src/core/chat-file-token.ts apps/server/src/core/developer-reporting.ts apps/server/src/core/embedder.ts apps/server/src/core/file-access.ts
apps/server/src/core/file-lines.ts apps/server/src/core/file-read-cache.ts apps/server/src/core/file-stamp.ts apps/server/src/core/file-trigger.ts apps/server/src/core/files.ts
apps/server/src/core/git.ts apps/server/src/core/gog.ts apps/server/src/core/hash.ts apps/server/src/core/helper-environment.ts apps/server/src/core/imessage-automation.ts
apps/server/src/core/jsonl.ts apps/server/src/core/lock.ts apps/server/src/core/log.ts apps/server/src/core/outputs.ts apps/server/src/core/paths.ts apps/server/src/core/pinned.ts
apps/server/src/core/platform.ts apps/server/src/core/proc.ts apps/server/src/core/push-id.ts apps/server/src/core/replay.ts apps/server/src/core/secret.ts apps/server/src/core/settings.ts
apps/server/src/core/sqlite.ts`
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
  [
    "web-search",
    words("apps/server/src/web-search/**"),
    words("core-pure core-clock core-io"),
  ],
  [
    "apify",
    words("apps/server/src/apify/**"),
    words("core-pure core-clock core-io"),
  ],
  [
    "memory-tests",
    words("apps/server/src/memory/**/*.test.ts"),
    [
      ...MEMORY_BASE,
      ...words(
        `memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search
memory-matters memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry`
      ),
    ],
  ],
  [
    "memory-allow-ledger",
    words("apps/server/src/memory/ledger/instructions.ts"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests memory-allow-owner-requests"
      ),
    ],
  ],
  [
    "memory-allow-matters",
    words(
      "apps/server/src/memory/matters/matter-list.ts apps/server/src/memory/matters/matter-reread.ts"
    ),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads"
      ),
    ],
  ],
  [
    "memory-allow-owner-requests",
    words(
      `apps/server/src/memory/owner-requests/submit-owner-request.ts apps/server/src/memory/owner-requests/owner-request-context.ts apps/server/src/memory/owner-requests/owner-request-poll-slices.ts
apps/server/src/memory/owner-requests/owner-request-quotes.ts apps/server/src/memory/owner-requests/owner-request-model.ts apps/server/src/memory/owner-requests/requests-for-owner.ts`
    ),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads"
      ),
    ],
  ],
  [
    "memory-entry",
    words(
      "apps/server/src/memory/historical-collection.ts apps/server/src/memory/corrections/delete-from-memory.ts apps/server/src/memory/corrections/deletion-targets.ts apps/server/src/memory/store/derived-stores.ts"
    ),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads"
      ),
    ],
  ],
  [
    "memory-store",
    words("apps/server/src/memory/store/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire"
    ),
  ],
  [
    "memory-corrections",
    words("apps/server/src/memory/corrections/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store"
    ),
  ],
  [
    "memory-time",
    words("apps/server/src/memory/time/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store memory-corrections"
    ),
  ],
  [
    "memory-identity",
    words("apps/server/src/memory/identity/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store memory-corrections memory-time"
    ),
  ],
  [
    "memory-asks",
    words("apps/server/src/memory/asks/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store memory-corrections memory-time memory-identity"
    ),
  ],
  [
    "memory-refs",
    words("apps/server/src/memory/refs/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store memory-corrections memory-time memory-identity memory-asks"
    ),
  ],
  [
    "memory-runs",
    words("apps/server/src/memory/runs/**"),
    words(
      "core-pure core-clock core-io models sources todo-list payments apify records wire memory-store memory-corrections memory-time memory-identity memory-asks memory-refs"
    ),
  ],
  ["memory-units", words("apps/server/src/memory/units/**"), MEMORY_BASE],
  [
    "memory-index",
    words("apps/server/src/memory/index/**"),
    [...MEMORY_BASE, "memory-units"],
  ],
  [
    "memory-people",
    words("apps/server/src/memory/people/**"),
    [...MEMORY_BASE, ...words("memory-units memory-index")],
  ],
  [
    "memory-episodes",
    words("apps/server/src/memory/episodes/**"),
    [...MEMORY_BASE, ...words("memory-units memory-index memory-people")],
  ],
  [
    "memory-observations",
    words("apps/server/src/memory/observations/**"),
    [
      ...MEMORY_BASE,
      ...words("memory-units memory-index memory-people memory-episodes"),
    ],
  ],
  [
    "memory-ledger",
    words("apps/server/src/memory/ledger/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-allow-ledger"
      ),
    ],
  ],
  [
    "memory-pages",
    words("apps/server/src/memory/pages/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger"
      ),
    ],
  ],
  [
    "memory-intake",
    words("apps/server/src/memory/intake/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages"
      ),
    ],
  ],
  [
    "memory-communication-styles",
    words("apps/server/src/memory/communication-styles/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake"
      ),
    ],
  ],
  [
    "memory-appointments",
    words("apps/server/src/memory/appointments/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles"
      ),
    ],
  ],
  [
    "memory-search",
    words("apps/server/src/memory/search/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments"
      ),
    ],
  ],
  [
    "memory-matters",
    words("apps/server/src/memory/matters/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-allow-matters"
      ),
    ],
  ],
  [
    "memory-owner-requests",
    words("apps/server/src/memory/owner-requests/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-allow-owner-requests"
      ),
    ],
  ],
  [
    "memory-reads",
    words("apps/server/src/memory/reads/**"),
    [
      ...MEMORY_BASE,
      ...words(
        "memory-units memory-index memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests memory-allow-owner-requests"
      ),
    ],
  ],
  [
    "personal",
    words("apps/server/src/personal/**"),
    words(
      `core-pure core-clock core-io models sources todo-list payments apify memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index
memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry records wire`
    ),
  ],
  [
    "events",
    words("apps/server/src/events/**"),
    words(
      `core-pure core-clock core-io models sources payments memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index memory-people
memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters
memory-owner-requests memory-allow-owner-requests memory-reads memory-entry records wire`
    ),
  ],
  [
    "agent-service-reads",
    words("apps/server/src/agent-service-reads/**"),
    words(
      `core-pure core-clock core-io models sources todo-list payments apify memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index
memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry personal records events wire`
    ),
  ],
  [
    "host-tests",
    words("apps/server/src/host/**/*.test.ts"),
    words(
      `core-pure core-clock core-io models sources todo-list payments apify memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index
memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry personal records events agent-service-reads host-http host-entry wire push-relay host-settings host-design host-watcher
host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs
host-backups host-matters`
    ),
  ],
  [
    "host-http",
    words("apps/server/src/host/http/**"),
    words(
      `core-pure core-clock core-io models sources todo-list payments apify memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index
memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry personal records events agent-service-reads host-http wire push-relay host-settings host-design host-watcher
host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs
host-backups host-matters`
    ),
  ],
  [
    "host-entry",
    words("apps/server/src/host/cli.ts apps/server/src/host/gateway.ts"),
    words(
      `core-pure core-clock core-io models sources todo-list payments apify memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index
memory-people memory-episodes memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters
memory-allow-matters memory-owner-requests memory-allow-owner-requests memory-reads memory-entry personal records events agent-service-reads host-http wire push-relay host-settings host-design host-watcher
host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs
host-backups host-matters`
    ),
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
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-caretaker agent-service-main-session agent-service-registered-agent-tools agent-service host-entry host-http wire push-relay host-settings host-design host-watcher host-processes host-owner-requests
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
    words(
      `core-pure core-clock core-io records memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index memory-people memory-episodes
memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests
memory-allow-owner-requests memory-reads memory-entry events agent-service-reads runtime-contract wire`
    ),
  ],
  [
    "wake-rule",
    words("apps/server/src/agent-service/wakes/wake-rule.ts"),
    words(
      `core-pure core-clock core-io records memory-store memory-corrections memory-time memory-identity memory-asks memory-refs memory-runs memory-units memory-index memory-people memory-episodes
memory-observations memory-ledger memory-allow-ledger memory-pages memory-intake memory-communication-styles memory-appointments memory-search memory-matters memory-allow-matters memory-owner-requests
memory-allow-owner-requests memory-reads memory-entry events agent-service-reads agent-service-store-writes wire`
    ),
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
    "agent-service-t3",
    words("apps/server/src/agent-service/t3/**"),
    [
      ...AGENT_SERVICE_WITH_RUNTIMES,
      ...words(
        "agent-service-assignments wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters"
      ),
    ],
  ],
  [
    "agent-service-owner-requests",
    words("apps/server/src/agent-service/owner-requests/**"),
    [
      ...AGENT_SERVICE_WITH_T3,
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
    "agent-service-caretaker",
    words("apps/server/src/agent-service/caretaker/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        `agent-service-agent-turns agent-service-moves agent-service-wakes wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search host-integrations
host-connector host-commands host-windows host-night host-messaging host-outputs host-backups host-matters`
      ),
    ],
  ],
  [
    "agent-service-main-session",
    words("apps/server/src/agent-service/main-session/**"),
    [
      ...AGENT_SERVICE_WITH_ASSIGNMENTS,
      ...words(
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-caretaker wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status host-acts host-search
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
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-caretaker agent-service-main-session host-http wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup host-agents host-status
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
        `agent-service-agent-turns agent-service-moves agent-service-wakes agent-service-caretaker agent-service-main-session agent-service-registered-agent-tools host-entry host-http wire host-settings host-design host-watcher host-processes host-owner-requests host-platform host-setup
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
      "core-pure core-clock core-io voice-backup voice-cut voice-db voice-naming voice-reads voice-routes voice-search voice-shared voice-store voice-wiring voice-workers"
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
    "assets/**/*.js",
    "assets/**/*.css",
    "apps/web-relay/relay.ts",
    "apps/web-relay/cli.ts",
    "apps/push-relay/relay.ts",
    "apps/voice-server/fixtures/fake-restic.ts",
    "scripts/voice/*.ts",
    "apps/server/src/agent-service/runtimes/send-guard-hook.ts",
    "apps/server/src/agent-service/ask-in-copy.ts",
    "apps/server/src/agent-service/replay-agent-service.ts",
    "apps/server/src/host/search/search-worker.ts",
    "apps/server/src/agent-service/runtimes/pi/pi-extension.ts",
    "apps/claude-plugin/hooks/life.ts",
  ],
  ignoreUnresolvedImports: ["./tokens.css", "./cloud.js", "./plotly.js"],
  ignoreDependencies: [
    "claude-code",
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
  const result = execSyncResult([
    "bun",
    "x",
    "--no-install",
    "biome",
    "format",
    "--write",
    target.pathname,
  ]);
  if (result.code !== 0) {
    throw new Error(result.stderr);
  }
}

export { config as fallowrcConfig };
