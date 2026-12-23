// Writes the lists of sources that another program reads from a file, from the sources' own entries (`Descriptor`,
// `NETWORKS`): Settings' two `choices` (`setting-rows.json`, also read by the phones' tests).
// `bun scripts/gen/source-lists.ts` after adding or renaming a source; its test fails on a stale file.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { SourceName } from "../../apps/server/src/core/source-name";
import { SOURCE_NAMES } from "../../apps/server/src/core/source-name";
import { registeredSourcesOf } from "../../apps/server/src/memory/units/source-registry";
import { settingDefinitionOf } from "../../apps/server/src/wire/settings/setting-definitions";

const ROOT = join(import.meta.dir, "../..");
const SETTING_ROWS = "apps/server/src/wire/settings/setting-rows.json";
/** The settings that list every source, in `SOURCE_NAMES` order. */
const LISTING = ["sources", "memory.hiddenSources"];

interface Choice {
  label: string;
  value: SourceName;
}

const choices = SOURCE_NAMES.map((value): Choice => {
  const source = registeredSourcesOf(false).find((s) => s.name === value);
  if (!source) {
    throw new Error(`${value} has no descriptor`);
  }
  return { label: source.settingsLabel ?? source.label, value };
});

/** A row's `choices` as they stand in the file. */
const written = (list: readonly { label: string }[]) =>
  JSON.stringify(list, null, 2).replaceAll("\n", "\n    ");

/** Settings' rows with the two lists replaced and every other byte kept. */
export function settingRows(
  now: string,
  list: readonly { label: string }[] = choices
) {
  return LISTING.reduce((text, key) => {
    const was = written(settingDefinitionOf(key)?.choices ?? []);
    // Asked of the file as it was: the two lists hold the same text, so the first pass writes both.
    if (!now.includes(was)) {
      throw new Error(`${key}'s choices are not written as expected`);
    }
    return text.replaceAll(was, written(list));
  }, now);
}

/** Each generated file and what it should hold. */
export const sourceLists = () => [
  {
    path: SETTING_ROWS,
    text: settingRows(readFileSync(join(ROOT, SETTING_ROWS), "utf8")),
  },
];

if (import.meta.main) {
  for (const { path, text } of sourceLists()) {
    writeFileSync(join(ROOT, path), text);
  }
}
