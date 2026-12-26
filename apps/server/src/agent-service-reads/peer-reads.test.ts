import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeJson } from "../core/files";
import { LIFE_STATE_DIR } from "../core/paths";
import { activeConnectedLifeNames } from "./peer-reads";

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-peer-reads-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

test("activeConnectedLifeNames omits hidden and paused peers while keeping visible and unlinked peers", () => {
  const dir = makeDir();
  const marksPath = join(LIFE_STATE_DIR, "chat-marks.json");
  const prevMarks = existsSync(marksPath)
    ? readFileSync(marksPath, "utf-8")
    : null;
  try {
    writeJson(join(dir, "state.json"), {
      peers: {
        p1: { name: "Claire", personRef: "person:claire" },
        p2: { name: "Sam", personRef: "person:sam" },
        p3: { name: "Nina" },
        p4: { name: "Paused", paused: true, personRef: "person:paused" },
      },
    });
    writeJson(marksPath, {
      changed: [],
      chats: {},
      filters: [],
      people: { "person:claire": { hiddenInLife: true } },
      seq: 1,
      sources: {},
    });

    expect(activeConnectedLifeNames(dir)).toEqual(["Nina", "Sam"]);
  } finally {
    if (prevMarks === null) {
      rmSync(marksPath, { force: true });
    } else {
      writeFileSync(marksPath, prevMarks);
    }
  }
});
