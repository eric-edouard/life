import { ROOT } from "./gate-source.test";

// Synthetic source-tree fixtures for G1/G2 self-tests in `memory-writers.test.ts`.

export const fixture = (file: string, text: string) => ({
  file: `${ROOT}${file}`,
  text,
});

const PATHS = {
  file: `${ROOT}memory/store/memory-paths.ts`,
  text: [
    'import { join } from "node:path";',
    'export const MEMORY = join("/data", "memory");',
    ...["corrections", "people-inferred", "zones", "files"].map(
      (f) =>
        `export const ${f === "people-inferred" ? "INFERRED" : f.toUpperCase()} = join(MEMORY, "${f}.jsonl");`
    ),
  ].join("\n"),
};

const LOCK = {
  file: `${ROOT}memory/store/memory-lock.ts`,
  text: "export async function locked(run) { return await run(); }",
};

const CORRECT = fixture(
  "memory/corrections/record-corrections.ts",
  'import { appendJsonl } from "../../core/files";\nimport { CORRECTIONS } from "../store/memory-paths";\nexport const recordCorrections = (list) => appendJsonl(CORRECTIONS, C, list);'
);

const INFER = fixture(
  "memory/episodes/record-inferred.ts",
  'import { INFERRED } from "../store/memory-paths";\nexport const recordInferred = (rows) => appendJsonl(INFERRED, P, rows);'
);

const NOTE_ZONES = fixture(
  "memory/time/note-zones.ts",
  'import { ZONES } from "../store/memory-paths";\nexport function noteZones(runs, path = ZONES) { appendJsonl(path, Z, runs); }'
);

const NIGHT = fixture(
  "host/night/night.ts",
  'import { locked } from "../../memory/store/memory-lock";\nimport { noteZones } from "../../memory/time/note-zones";\nimport { recordInferred } from "../../memory/episodes/record-inferred";\nexport const night = () => locked(async () => { noteZones([]); recordInferred([]); });'
);

const DOOR = fixture(
  "host/acts/deletion-door.ts",
  'import { deleteFromMemory } from "../../memory/corrections/delete-from-memory";\nexport const door = () => deleteFromMemory();'
);

export const GOOD = [PATHS, LOCK, CORRECT, INFER, NOTE_ZONES, NIGHT, DOOR];

export const IN =
  'import { CORRECTIONS, FILES, MEMORY } from "../store/memory-paths";\n';
