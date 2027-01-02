// Writes openapi.json for the iOS client to mirror (enums, shapes): `bun run openapi`.
// `--check` writes nothing and fails when the committed file is stale (the gate runs it).

import { connect, migrateDb } from "@voice/db";

import { parseScriptArgs } from "../../../scripts/shared/script-cli";
import { createApp, openApiDocument } from "../src/app";
import { loadConfig, services } from "../src/services";

const config = loadConfig({
  DATABASE_PATH: ":memory:",
  DEVICE_TOKEN_HASH: "0".repeat(64),
  PUBLIC_BASE_URL: "https://voice.invalid",
});
// An empty migrated archive in memory: building the services reads and prunes tables.
const db = connect(":memory:");
migrateDb(db);
const app = createApp(services(config, db));
const path = `${import.meta.dir}/../openapi.json`;
const document = openApiDocument(app, config);
const { values } = parseScriptArgs({
  options: {
    check: { type: "boolean" },
  },
});
if (values.check === true) {
  // Key order included: the committed file is this document, formatted by bun fmt.
  if (
    JSON.stringify(await Bun.file(path).json()) !== JSON.stringify(document)
  ) {
    process.stderr.write(
      "openapi.json is stale: run `bun run --cwd apps/voice-server openapi`\n"
    );
    process.exit(1);
  }
} else {
  await Bun.write(path, `${JSON.stringify(document, null, 2)}\n`);
  process.stdout.write(`wrote ${path}\n`);
}
