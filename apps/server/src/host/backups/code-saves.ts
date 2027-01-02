import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "../../core/hash";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { writePrivate } from "../../core/secret";
import { CodeSaves, MAX_VAULT_BYTES } from "./code-save-schema";
import type { CodeChange, VaultReplacement } from "./code-save-schema";
import { checkHostTakeover, isMoveGateActive } from "./move-lease";

type Collection = "saves" | "items";
export const codeSavesPath = (
  state = LIFE_STATE_DIR,
  collection: Collection = "saves"
) => join(state, "vault", `${collection}.json`);
const lock = (machine: string) => join(machine, "code-saves.lock");
const conflict = () => new Error("Cannot combine these encrypted saves.");

export function readCodeSaves(
  state = LIFE_STATE_DIR,
  collection: Collection = "saves"
): CodeSaves | null {
  const path = codeSavesPath(state, collection);
  if (!existsSync(path)) return null;
  if (statSync(path).size > MAX_VAULT_BYTES) throw conflict();
  return CodeSaves.parse(JSON.parse(readFileSync(path, "utf8")));
}

export class CodeSavesFull extends Error {}

function publish(state: string, saves: CodeSaves, collection: Collection) {
  const data = JSON.stringify(saves);
  if (Buffer.byteLength(data) > MAX_VAULT_BYTES)
    throw new CodeSavesFull("Encrypted saves are full.");
  writePrivate(codeSavesPath(state, collection), data);
}

// Once Move's gate is up, finish any save already past its gate check before staging.
export function drainCodeSaves(machine: string) {
  withSyncLock(lock(machine), () => undefined);
}

function publishWhileActive(
  state: string,
  machine: string,
  saves: CodeSaves,
  collection: Collection
) {
  if (
    checkHostTakeover({ machineDir: machine }).stopped ||
    isMoveGateActive("preparing", machine, { ignoreAge: true }) ||
    isMoveGateActive("restoring", machine, { ignoreAge: true })
  )
    throw conflict();
  publish(state, saves, collection);
}

export function replaceVaultItems(
  { expected, replacement }: VaultReplacement,
  state = LIFE_STATE_DIR,
  machine = MACHINE_DIR
) {
  return withSyncLock(
    lock(machine),
    () => {
      const current = readCodeSaves(state, "items");
      if (JSON.stringify(current) !== JSON.stringify(expected))
        throw conflict();
      publishWhileActive(state, machine, replacement, "items");
    },
    10,
    250
  );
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
      const stored = readCodeSaves(state);
      const current: CodeSaves = stored ?? {
        vault,
        records: [],
        deleted: [],
      };
      if (vault !== current.vault) throw conflict();
      if (
        change.unlessCommitted &&
        current.records.some((r) => r.id === remove)
      )
        throw conflict();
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
      publishWhileActive(state, machine, current, "saves");
    },
    10,
    250
  );
}

export function beforeCodeRestore(
  state: string,
  incoming: string,
  parked: boolean,
  collection: Collection = "saves",
  parkedItemsSha256?: string
) {
  const parent = dirname(state);
  const snapshot = codeSavesPath(join(incoming, "state"), collection);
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
    const file = codeSavesPath(folder, collection);
    if (!existsSync(file)) continue;
    try {
      if (statSync(file).size > MAX_VAULT_BYTES) throw conflict();
      const bytes = readFileSync(file);
      const held = CodeSaves.parse(JSON.parse(bytes.toString("utf8")));
      if (
        collection === "items" &&
        parked &&
        folder === state &&
        parkedItemsSha256 !== undefined &&
        sha256Hex(bytes) === parkedItemsSha256
      ) {
        continue;
      }
      if (
        (!parked || collection === "items") &&
        (!existsSync(snapshot) || !bytes.equals(readFileSync(snapshot)))
      )
        throw conflict();
      local = collection === "items" ? held : combine(held, local);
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

export function mergeCodeSaves(
  state: string,
  local: CodeSaves | null,
  collection: Collection = "saves"
) {
  const incoming = readCodeSaves(state, collection);
  if (!local) return;
  if (collection === "items") {
    if (JSON.stringify(local) !== JSON.stringify(incoming)) throw conflict();
    return;
  }
  const combined = combine(local, incoming);
  publish(state, combined, collection);
  if (
    readFileSync(codeSavesPath(state, collection), "utf8") !==
    JSON.stringify(combined)
  )
    throw conflict();
}
