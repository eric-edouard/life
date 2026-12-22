import { randomUUID } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  held,
  oneAtATimeAcross,
  releasePath,
  takeOwned,
} from "../../../core/lock";

// Readers hold independent PID locks. Hold the switch lock only for admission or
// publication, never during download, login, an agent turn or a model request.
const gate = (root: string): string => join(root, "switch.lock");

class CodexBusyError extends Error {
  override name = "CodexBusyError";
}
const isCodexBusyError = (error: unknown): boolean =>
  error instanceof CodexBusyError;
const busy = (): Error =>
  new CodexBusyError("Codex is in use. Finish current sessions and retry.");

const takeCodexUse = async (root: string): Promise<() => void> => {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return await oneAtATimeAcross(gate(root))(() => {
    const path = join(root, `use-${randomUUID()}.lock`);
    const token = takeOwned(path);
    if (token === null) {
      throw busy();
    }
    return Promise.resolve((): void => {
      releasePath(path, token);
    });
  });
};
const liveUses = async (
  root: string
): Promise<{ note: string; pid: string; since: Date }[]> =>
  (await readdir(root))
    .filter((name) => name.startsWith("use-"))
    .flatMap((name) => {
      const owner = held(join(root, name));
      return owner ? [owner] : [];
    });
const whileCodexIsIdle = async (
  root: string,
  run: () => void | Promise<void>
): Promise<void> =>
  await oneAtATimeAcross(gate(root))(async () => {
    if ((await liveUses(root)).length > 0) {
      throw busy();
    }
    await run();
  });
const duringCodexUse = async <T>(
  root: string,
  run: () => Promise<T>
): Promise<T> => {
  const release = await takeCodexUse(root);
  try {
    return await run();
  } finally {
    release();
  }
};

export {
  CodexBusyError,
  duringCodexUse,
  isCodexBusyError,
  takeCodexUse,
  whileCodexIsIdle,
};
