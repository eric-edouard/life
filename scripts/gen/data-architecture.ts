import nodePath from "node:path";

import {
  AGENT_SERVICE_STORE,
  CHAT_CHANGES,
  LIFE_STATE_DIR,
  MESSAGE_TRANSLATIONS,
} from "@life/server/src/core/paths";
import { slashed } from "@life/server/src/core/platform";
import { DERIVED_STORES } from "@life/server/src/memory/derived-stores";
import { ARCHIVED } from "@life/server/src/memory/units/sources";
import { ARCHIVE, archiveDb } from "@life/server/src/sources/archive/archived";
import { copyPathOf } from "@life/server/src/sources/health/apple-health-sync";
import { DESCRIPTIONS } from "@life/server/src/sources/photos/photos-descriptions";
import { SATELLITE_PHOTOS_DB } from "@life/server/src/sources/photos/photos-satellite";
import { storeFiles, WATCH } from "@life/server/src/voice-server/voice-store";

const statePath = (file: string) =>
  `state/${slashed(nodePath.relative(LIFE_STATE_DIR, file))}`;

export const hostStores = () => [
  ...ARCHIVED.map(({ name }) => ({
    path: `archive/${slashed(nodePath.relative(ARCHIVE, archiveDb(name)))}`,
    kind: "Archive",
    rebuild: "",
  })),
  ...DERIVED_STORES.map(({ paths, rebuild }) => ({
    path: statePath(paths[0] ?? ""),
    kind: "Derived",
    rebuild: "step" in rebuild ? `Step \`${rebuild.step}\`` : rebuild.nextRead,
  })),
  ...[
    AGENT_SERVICE_STORE,
    CHAT_CHANGES,
    DESCRIPTIONS,
    MESSAGE_TRANSLATIONS,
    SATELLITE_PHOTOS_DB,
    storeFiles().file,
    copyPathOf(WATCH),
  ].map((file) => ({
    path: statePath(file),
    kind: "State",
    rebuild: "",
  })),
];

const SECTION = /<!-- stores:start -->[\s\S]*?<!-- stores:end -->/u;

export const withStoreTable = (doc: string, rows = hostStores()) => {
  if (!SECTION.test(doc)) {
    throw new Error("Missing host store section");
  }
  const paths = new Set<string>();
  const lines = rows.map(({ path, kind, rebuild }) => {
    const file = path.replaceAll("\\", "/");
    if (paths.has(file)) {
      throw new Error(`Duplicate store: ${file}`);
    }
    paths.add(file);
    return `| \`${file}\` | ${kind} | ${rebuild} |`;
  });
  return doc.replace(SECTION, () =>
    [
      "<!-- stores:start -->",
      "",
      "| Path | Kind | Rebuilt by |",
      "| --- | --- | --- |",
      ...lines.toSorted(),
      "",
      "<!-- stores:end -->",
    ].join("\n")
  );
};
