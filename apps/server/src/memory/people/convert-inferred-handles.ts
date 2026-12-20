import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { readChangeStamp } from "../../core/file-stamp";
import { writeWhole } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  real,
} from "../../core/paths";
import {
  APP_FOLDERS,
  MACHINE_DIR,
  isAppState,
  isOwnLife,
} from "../../core/platform";
import { InferredPerson } from "../../records/inferred-person";
import { commitMemory } from "../store/commit-memory";
import { locked } from "../store/memory-lock";
import { CONTACT_PEOPLE, CORRECTIONS, INFERRED } from "../store/memory-paths";
import { keysOf } from "./name-reading";

// Approved 20 Dec 2026. Removed after verifying the installed conversion. Private inputs stay
// beside the app's data and state, outside both the directory and the exported memory.
const Approval = z
  .object({
    changes: z.string(),
    contacts: z.string(),
    corrections: z.string(),
    dataInode: z.string(),
    directory: z.string(),
    version: z.literal(1),
  })
  .strict();
const Changes = z
  .object({
    changes: z
      .array(
        z
          .object({
            after: z.string(),
            afterSha256: z.string(),
            before: z.string(),
            beforeSha256: z.string(),
            line: z.number().int().positive(),
          })
          .strict()
      )
      .min(1),
    minimumLineCount: z.number().int().positive(),
  })
  .strict();

function requireMatch(ok: boolean): asserts ok {
  if (!ok) {
    throw new Error("Unverified handle conversion");
  }
}

const isTwin = (old: string, current: string) =>
  old === `@line_${current}:beeper.local` && keysOf(old).includes(current);

function checkedText(text: string, proposal: z.infer<typeof Changes>) {
  const rows = text.split("\n");
  requireMatch(rows.pop() === "" && rows.length >= proposal.minimumLineCount);
  const seen = new Set<number>();
  const keys = new Set<string>();
  let applied = 0;
  for (const {
    line,
    before,
    after,
    beforeSha256,
    afterSha256,
  } of proposal.changes) {
    requireMatch(!seen.has(line) && line <= proposal.minimumLineCount);
    seen.add(line);
    requireMatch(
      sha256Hex(before) === beforeSha256 && sha256Hex(after) === afterSha256
    );
    requireMatch(rows[line - 1] === before || rows[line - 1] === after);
    if (rows[line - 1] === after) {
      applied++;
    }
    const original = InferredPerson.parse(JSON.parse(before)).namesAndHandles;
    const added = InferredPerson.parse(JSON.parse(after)).namesAndHandles.at(
      -1
    );
    requireMatch(!!added && !original.includes(added));
    const other = original.find((h) => isTwin(h, added) || isTwin(added, h));
    requireMatch(!!other);
    for (const key of [other, added].flatMap(keysOf)) {
      keys.add(key);
    }
    const field = '"namesAndHandles":' + JSON.stringify(original);
    const parts = before.split(field);
    requireMatch(
      parts.length === 2 &&
        after ===
          parts.join(
            '"namesAndHandles":' + JSON.stringify([...original, added])
          )
    );
    rows[line - 1] = after;
  }
  requireMatch(applied === 0 || applied === seen.size);
  for (const [index, row] of rows.entries()) {
    const person = InferredPerson.parse(JSON.parse(row));
    if (index >= proposal.minimumLineCount) {
      requireMatch(
        !person.namesAndHandles.flatMap(keysOf).some((k) => keys.has(k))
      );
    }
  }
  return rows.join("\n") + "\n";
}

const read = (file: string) => readFileSync(file, "utf8");

/** Watcher startup alone. A checkout can rehearse only in an isolated second Life. */
export async function convertHandlesAtStart() {
  const dir = join(MACHINE_DIR, "inferred-handles-v1");
  const approval = join(dir, "approval.json");
  const done = join(dir, "done");
  if (!existsSync(approval) || existsSync(done)) {
    return;
  }
  try {
    const installed =
      IS_COMPILED_HELPER && !existsSync(join(LIFE_CODE_DIR, ".git"));
    if (
      isAppState(LIFE_STATE_DIR) ||
      isOwnLife() ||
      LIFE_STATE_DIR === real(APP_FOLDERS.state)
    ) {
      requireMatch(
        installed &&
          OWNER_DATA_DIR === real(APP_FOLDERS.data) &&
          LIFE_STATE_DIR === real(APP_FOLDERS.state)
      );
    }
    return await locked(() => convertInferredHandles(dir, approval, done));
  } catch {
    // No names, input bytes or parser diagnostics in shared logs. Keep the current reader running.
    console.error(
      "Handle conversion incomplete. Check the private approval and recovery copy."
    );
    return "incomplete";
  }
}

async function convertInferredHandles(
  dir: string,
  approval: string,
  done: string
) {
  if (existsSync(done)) {
    return;
  }
  requireMatch(lstatSync(dir).isDirectory() && lstatSync(INFERRED).isFile());
  const approved = Approval.parse(JSON.parse(read(approval)));
  const changes = read(join(dir, "changes.json"));
  requireMatch(
    approved.dataInode === String(statSync(OWNER_DATA_DIR).ino) &&
      approved.changes === sha256Hex(changes)
  );
  const before = read(INFERRED);
  requireMatch(Buffer.from(before).equals(readFileSync(INFERRED)));
  const proposal = Changes.parse(JSON.parse(changes));
  const after = checkedText(before, proposal);
  const backup = join(dir, "before.jsonl");
  if (before !== after) {
    requireMatch(approved.contacts === sha256Hex(readFileSync(CONTACT_PEOPLE)));
    requireMatch(
      approved.directory === readChangeStamp([join(OWNER_DATA_DIR, "truth")])
    );
    if (!existsSync(backup)) {
      writeWhole(backup, before);
    }
    const saved = read(backup);
    requireMatch(
      before.startsWith(saved) &&
        saved.split("\n").length > proposal.minimumLineCount &&
        read(INFERRED) === before
    );
    requireMatch(approved.corrections === sha256Hex(readFileSync(CORRECTIONS)));
    writeWhole(INFERRED, after);
  }
  requireMatch(existsSync(backup));
  // A retry after atomic replacement can still owe the commit. A night may have committed it already.
  await commitMemory(
    ["memory/people-inferred.jsonl"],
    "Preserve equivalent LINE handles"
  );
  requireMatch(read(INFERRED) === after);
  writeWhole(done, approved.changes);
  return "complete";
}
