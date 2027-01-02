import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "../../apps/server/src/core/hash";

// Release review must add every new durable format, startup writer or dependency
// that upgrades a store here and exercise reopening synthetic prior data.
const server = [
  "agent-service-reads/agent-service-schema.ts",
  "agent-service-reads/agent-service-shape.ts",
  "agent-service-reads/reminder-schedule.ts",
  "host/backups/store-copies.ts",
  "agent-service/store/*.ts",
  "core/{agent-role,developer-reporting,engine,model-selection,preferences,settings,settings-schema,source-name,sqlite}.ts",
  "records/*.ts",
  // Additional persisted records in stored-schema-inventory.test.ts.
  "core/replay-intent.ts",
  "core/replay-wake.ts",
  "host/backups/code-save-schema.ts",
  "host/connector/activity-binding.ts",
  "host/connector/activity-direct.ts",
  "host/design/design-basics.ts",
  "host/updates/{convert-agent-notes,convert-chat-marks,convert-retired-plugin-icons,startup-admission}.ts",
  "memory/communication-styles/style-wants.ts",
  "memory/matters/convert-daily-todo-limit.ts",
  "memory/matters/convert-instructions-v2.ts",
  "memory/matters/instructions.ts",
  "memory/owner-requests/submitted-request-events.ts",
  "memory/units/told-life.ts",
  "memory/identity/read-truth.ts",
  "sources/archive/*.ts",
  "voice-server/voice-store.ts",
  "sources/health/apple-health-sync.ts",
  "sources/photos/photos-descriptions.ts",
  "memory/index/memory-store.ts",
  "memory/index/memory-store-schema.ts",
  "memory/matters/matter-index-schema.ts",
  "memory/store/projection.ts",
  "memory/units/{period,passage}-writer.ts",
  "memory/search/{vectors,chat-search-index,index-writer}.ts",
  "host/messaging/{chat-changes,network-reach}.ts",
  "core/pinned.ts",
  "host/bridges/bridges.ts",
  "host/bridges/bridges-config.ts",
  "sources/shared/networks.ts",
];

const inputs = [
  ...server.map((path) => `apps/server/src/${path}`),
  // An app that can't open Life's encrypted folder can't be gone back to.
  "apps/mac/Sources/MacRecovery/LifeStorage.swift",
  // Includes the exact Drizzle migrator and the parsers of strict records.
  "bun.lock",
  "packages/voice-db/src/index.ts",
  "packages/voice-db/src/schema/*.ts",
  "packages/voice-db/src/migrations/*.sql",
  "packages/voice-db/src/migrations/meta/_journal.json",
  "docs/plans/2026-12-10-rebuild-data-changes/*.md",
  "scripts/packaging/embedded-t3-pin.json",
  "scripts/packaging/embedded-t3-patches/*.patch",
  "scripts/packaging/synapse-windows.patch",
];

const sha256 = (text: string) => sha256Hex(text);

export function rollbackInputs(root: string) {
  const paths = inputs.flatMap((pattern) => {
    const files = [
      ...new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true }),
    ]
      .map((path) => path.replaceAll("\\", "/"))
      .filter(
        (path) => !path.endsWith(".test.ts") && !path.endsWith("_test.go")
      );
    if (!files.length) {
      throw new Error(`Missing rollback input: ${pattern}`);
    }
    return files;
  });
  return paths.sort();
}

export function rollbackShape(root = join(import.meta.dir, "../..")) {
  const manifest = rollbackInputs(root).map((path) => {
    const source = readFileSync(join(root, path), "utf-8").replaceAll(
      "\r\n",
      "\n"
    );
    return [path, sha256(source)];
  });
  return sha256(JSON.stringify(manifest));
}

export function writeRollbackShape(resources: string) {
  const shape = rollbackShape();
  writeFileSync(join(resources, "rollback-shape.txt"), shape);
  return shape;
}
