import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { writePrivate } from "../../core/secret";
import { CodeSaves, MAX_VAULT_BYTES } from "./code-save-schema";
import type { CodeChange } from "./code-save-schema";
import { checkHostTakeover, isMoveGateActive } from "./move-lease";

export const codeSavesPath = (state = LIFE_STATE_DIR) =>
  join(state, "vault", "saves.json");
const lock = (machine: string) => join(machine, "code-saves.lock");
const conflict = () => new Error("Cannot combine these encrypted saves.");

export function readCodeSaves(state = LIFE_STATE_DIR): CodeSaves | null {
  const path = codeSavesPath(state);
  if (!existsSync(path)) return null;
  if (statSync(path).size > MAX_VAULT_BYTES) throw conflict();
  return CodeSaves.parse(JSON.parse(readFileSync(path, "utf8")));
}

export class CodeSavesFull extends Error {}

function publish(state: string, saves: CodeSaves) {
  const data = JSON.stringify(saves);
  if (Buffer.byteLength(data) > MAX_VAULT_BYTES)
    throw new CodeSavesFull("Encrypted saves are full.");
  writePrivate(codeSavesPath(state), data);
}

// Once Move's gate is up, finish any save already past its gate check before staging.
export function drainCodeSaves(machine: string) {
  withSyncLock(lock(machine), () => undefined);
}

export function changeCodeSaves(
  change: CodeChange,
  state = LIFE_STATE_DIR,
  machine = MACHINE_DIR
) {
  return withSyncLock(
    lock(machine),
    () => {
      const { save, remove, vault } = change;
      const current: CodeSaves = readCodeSaves(state) ?? {
        vault,
        records: [],
        deleted: [],
      };
      if (vault !== current.vault) throw conflict();
      if (save) {
        const prior = current.records.find((r) => r.id === save.id);
        if (prior) {
          if (
            prior.sealed !== save.sealed ||
            (remove !== undefined && !current.deleted.includes(remove))
          )
            throw conflict();
          return;
        }
        if (
          current.deleted.includes(save.id) ||
          (remove !== undefined &&
            !current.records.some((r) => r.id === remove))
        )
          throw conflict();
        current.records.push(save);
      }
      if (remove !== undefined && !current.deleted.includes(remove)) {
        current.records = current.records.filter((r) => r.id !== remove);
        current.deleted.push(remove);
      }
      if (
        checkHostTakeover({ machineDir: machine }).stopped ||
        isMoveGateActive("preparing", machine, { ignoreAge: true }) ||
        isMoveGateActive("restoring", machine, { ignoreAge: true })
      )
        throw conflict();
      publish(state, current);
    },
    10,
    250
  );
}

export function beforeCodeRestore(
  state: string,
  incoming: string,
  parked: boolean
) {
  const parent = dirname(state);
  const snapshot = codeSavesPath(join(incoming, "state"));
  let local: CodeSaves | null = null;
  const folders = existsSync(parent)
    ? readdirSync(parent, { withFileTypes: true })
        .filter(
          (entry) => entry.isDirectory() && entry.name.startsWith(".importing-")
        )
        .map((entry) => join(parent, entry.name))
    : [];
  // A killed swap can leave the only copy of a parked computer's newer saves beside state.
  for (const folder of [state, ...folders]) {
    const file = codeSavesPath(folder);
    if (!existsSync(file)) continue;
    try {
      if (
        !parked &&
        (!existsSync(snapshot) ||
          !readFileSync(file).equals(readFileSync(snapshot)))
      )
        throw conflict();
      const held = readCodeSaves(folder);
      if (held) local = combine(held, local);
    } catch {
      throw new Error(
        `Cannot combine encrypted saves in ${folder}. Keep this folder for recovery.`
      );
    }
  }
  return local;
}

function combine(local: CodeSaves, incoming: CodeSaves | null): CodeSaves {
  if (incoming && local.vault !== incoming.vault) throw conflict();
  const deleted = new Set([...local.deleted, ...(incoming?.deleted ?? [])]);
  const records = new Map<string, string>();
  for (const { id, sealed } of [
    ...local.records,
    ...(incoming?.records ?? []),
  ]) {
    if (records.has(id) && records.get(id) !== sealed) throw conflict();
    if (!deleted.has(id)) records.set(id, sealed);
  }
  return {
    vault: local.vault,
    deleted: [...deleted],
    records: Array.from(records, ([id, sealed]) => ({ id, sealed })),
  };
}

export function mergeCodeSaves(state: string, local: CodeSaves | null) {
  const incoming = readCodeSaves(state);
  if (!local) return;
  const combined = combine(local, incoming);
  publish(state, combined);
  if (readFileSync(codeSavesPath(state), "utf8") !== JSON.stringify(combined))
    throw conflict();
}
