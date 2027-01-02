// `bun lint`'s config (CONTRIBUTING.md, "What blocks"). A rule's level is its class: `error` blocks, `warn` is listed.
// Rules Life switches off or lists come from `scripts/gates/lint-allowances.json`, a table that may not gain a key.
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";

import allowances from "./scripts/gates/lint-allowances.json" with { type: "json" };

const TESTS = "**/*.test.ts";
const LISTED = Object.keys(allowances.listed);
const PRESET: Record<string, unknown> = { ...core.rules, ...react.rules };
// Ultracite rules bun lint lacks: dropped from the preset, not switched off by Life.
const UNSUPPORTED =
  /^(?:jsdoc\/|typescript\/no-unsafe-class-instance-assignment$)/u;
const supportedOf = (preset: typeof core) => ({
  ...preset,
  plugins: preset.plugins.filter((plugin) => plugin !== "jsdoc"),
  rules: Object.fromEntries(
    Object.entries(preset.rules).filter(([rule]) => !UNSUPPORTED.test(rule))
  ),
});
/** A listed rule keeps the preset's options at warning level. */
const listedOf = (rule: string) => {
  const preset = PRESET[rule];
  return Array.isArray(preset)
    ? ["warn", ...(preset.slice(1) as unknown[])]
    : "warn";
};

/** One Life rule (`rules/lint/life.ts`) on the paths it guards, minus its exceptions. */
const lifeRule = (
  name: string,
  files: string[],
  except: string[] = [TESTS]
) => [
  {
    files,
    rules: {
      [`life/${name}`]: LISTED.includes(`life/${name}`) ? "warn" : "error",
    },
  },
  ...(except.length > 0
    ? [{ files: except, rules: { [`life/${name}`]: "off" } }]
    : []),
];

export default {
  extends: [supportedOf(core), react],
  jsPlugins: ["./rules/lint/life.ts"],
  ignorePatterns: [
    ".claude/**",
    "apps/ios/**",
    "apps/voice-server/assets/plotly-4.0.0.min.js",
    "docs/design/**",
    "docs/handoff/*.html",
  ],
  rules: {
    ...Object.fromEntries(
      LISTED.filter((rule) => !rule.startsWith("life/")).map((rule) => [
        rule,
        listedOf(rule),
      ])
    ),
    ...Object.fromEntries(
      Object.keys(allowances.off).map((rule) => [rule, "off"])
    ),
    // The old linter blocked on these; the preset leaves them out.
    "no-console": "error",
    "typescript/no-unnecessary-condition": "error",
    "no-restricted-globals": [
      "error",
      { name: "XMLHttpRequest", message: "Use fetch." },
      { name: "__dirname", message: "Use import.meta.dir." },
      { name: "__filename", message: "Use import.meta.path." },
    ],
  },
  overrides: [
    {
      files: [TESTS],
      plugins: ["jest"],
      rules: {
        "bun:test/expect-expect": "error",
        "bun:test/no-conditional-expect": "error",
        "bun:test/no-disabled-tests": "error",
        "bun:test/no-focused-tests": "error",
      },
    },
    {
      files: ["apps/**", "packages/**", "scripts/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "node:crypto",
                importNames: ["createHash"],
                message:
                  "Hash through core/hash (digest, sha256Hex, sha256Hasher).",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["apps/web-relay/**", "apps/server/src/core/hash.ts", TESTS],
      rules: { "no-restricted-imports": "off" },
    },
    ...lifeRule(
      "archive-write-uses-tx-helper",
      [
        "apps/server/src/sources/**",
        "apps/server/src/voice-server/**",
        "apps/server/src/phone-push/**",
      ],
      ["apps/server/src/sources/archive/**", TESTS]
    ),
    ...lifeRule(
      "mcp-tool-via-registrar",
      [
        "apps/server/src/host/http/**",
        "apps/server/src/agent-service/registered-agent-tools/**",
      ],
      ["apps/server/src/host/http/mcp-tool.ts", TESTS]
    ),
    ...lifeRule("mcp-tool-zod-boundary", [
      "apps/server/src/host/http/**",
      "apps/server/src/agent-service/registered-agent-tools/**",
    ]),
    ...lifeRule(
      "no-async-interval",
      ["apps/**/*.ts", "packages/**/*.ts", "scripts/**/*.ts"],
      []
    ),
    ...lifeRule("no-async-xOf", ["apps/**/*.ts", "packages/**/*.ts"]),
    ...lifeRule(
      "no-commander-in-helpers",
      ["apps/server/src/host/**"],
      ["apps/server/src/host/commands/**", "apps/server/src/host/cli.ts", TESTS]
    ),
    ...lifeRule(
      "no-direct-run-processing-step",
      ["apps/server/src/host/commands/**", "apps/server/src/host/night/**"],
      ["apps/server/src/host/night/processing-steps.ts", TESTS]
    ),
    ...lifeRule(
      "no-duplicate-card-state-union",
      [
        "apps/server/src/memory/owner-requests/**",
        "apps/server/src/memory/needs-owner/**",
      ],
      [
        "apps/server/src/memory/owner-requests/submitted-request-events.ts",
        TESTS,
      ]
    ),
    ...lifeRule("no-ellipsis-slice", ["apps/**", "packages/**", "scripts/**"]),
    ...lifeRule(
      "no-epoch-date",
      ["apps/**/*.ts", "packages/**/*.ts"],
      [
        "apps/server/src/host/messaging/chat-fold.ts",
        "apps/server/src/host/messaging/chat-page.ts",
        "apps/server/src/host/night/nightly.ts",
        "apps/server/src/host/watcher/watch-index.ts",
        "apps/server/src/host/watcher/watch.ts",
        "apps/server/src/memory/units/changed-periods.ts",
        "apps/server/src/memory/units/historical-zones.ts",
        "**/test-support/**",
        TESTS,
      ]
    ),
    ...lifeRule("no-layer-sqlite", [
      "apps/server/src/wire/**",
      "apps/server/src/models/**",
      "apps/server/src/records/**",
      "apps/server/src/host/http/**",
      "apps/push-relay/**",
      "apps/claude-plugin/**",
    ]),
    ...lifeRule(
      "no-raw-parseArgs-in-scripts",
      ["scripts/**"],
      ["scripts/shared/script-cli.ts", TESTS]
    ),
    ...lifeRule(
      "no-raw-pragma-user-version",
      ["apps/server/src/**"],
      [
        "apps/server/src/agent-service/store/store-step.ts",
        "apps/server/src/agent-service-reads/agent-service-shape.ts",
        "apps/server/src/memory/store/projection.ts",
        "apps/server/src/voice-server/voice-store.ts",
        TESTS,
      ]
    ),
    ...lifeRule(
      "no-server-console",
      ["apps/server/src/**", "apps/voice-server/src/**"],
      [
        "apps/server/src/host/cli.ts",
        "apps/server/src/host/commands/**",
        "apps/server/src/core/lock.ts",
        "apps/server/src/core/log.ts",
        "apps/server/src/agent-service/agent-service.ts",
        "apps/server/src/agent-service/runtimes/send-guard-hook.ts",
        "apps/server/src/host/connector/mac-link.ts",
        "apps/server/src/host/http/server.ts",
        "apps/server/src/host/http/tools/messaging-tools.ts",
        "apps/server/src/host/http/web-address.ts",
        "apps/server/src/host/windows/supervise.ts",
        "apps/server/src/memory/intake/imports.ts",
        "apps/server/src/memory/runs/run.ts",
        "apps/server/src/memory/search/index-writer.ts",
        "apps/server/src/memory/store/memory-lock.ts",
        "apps/server/src/sources/notes/notes-copy.ts",
        "apps/voice-server/src/app.ts",
        "apps/voice-server/src/backup/export.ts",
        "apps/voice-server/src/backup/restic.ts",
        "apps/voice-server/src/intelligence/intelligence.ts",
        "apps/voice-server/src/store/audio/audio-store.ts",
        "apps/voice-server/src/store/housekeeping/error-reporting.ts",
        "apps/voice-server/src/store/housekeeping/events.ts",
        TESTS,
      ]
    ),
    ...lifeRule("no-silent-catch", ["apps/**/*.ts", "packages/**/*.ts"]),
    ...lifeRule("no-tools-in-model-calls", ["apps/server/src/models/**"]),
    ...lifeRule("no-ttl-projection-expiry", [
      "apps/server/src/memory/asks/what-waits.ts",
      "apps/server/src/memory/owner-requests/**",
      "apps/server/src/memory/needs-owner/**",
      "apps/server/src/memory/lookups/**",
      "apps/server/src/memory/reads/**",
    ]),
    ...lifeRule(
      "platform-check-confined",
      ["apps/server/src/**"],
      ["apps/server/src/core/platform.ts", TESTS]
    ),
    ...lifeRule("recorded-content-wrapped-as-data", [
      "apps/server/src/agent-service/**",
    ]),
    ...lifeRule("send-door-signature", [
      "apps/server/src/memory/owner-requests/**",
      "apps/server/src/memory/needs-owner/**",
    ]),
  ],
};
