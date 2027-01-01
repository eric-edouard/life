import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

import { matrixService } from "../../sources/matrix/matrix-service";
import type { Network } from "../../sources/shared/networks";

const NEWLINE = 0x0a;

/**
 * Follows a bridge's own log from now on, for the instant the network's app took the linking code: the bridge's login
 * API only ever says that it waits. Each call reads what was written since the last one. A log that can't be read says
 * nothing, and the sign-in waits as it would without it.
 */
export function followLinkingCode(
  n: Pick<Network, "name" | "linkingCode">
): () => number | undefined {
  const path = join(matrixService.BRIDGES, n.name, "logs", "bridge.log");
  const sizeNow = () => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  let from = sizeNow();
  let takenAt: number | undefined;
  return () => {
    const size = sizeNow();
    if (n.linkingCode === undefined || size === from) {
      return takenAt;
    }
    // Shorter than before: the bridge began a new file.
    const start = size < from ? 0 : from;
    const bytes = Buffer.alloc(size - start);
    try {
      const file = openSync(path, "r");
      try {
        readSync(file, bytes, 0, bytes.length, start);
      } finally {
        closeSync(file);
      }
    } catch {
      return takenAt;
    }
    // A line still being written is read whole next time.
    const end = bytes.lastIndexOf(NEWLINE) + 1;
    from = start + end;
    for (const line of bytes.toString("utf8", 0, end).split("\n")) {
      const at = n.linkingCode.takenAtOf(line);
      takenAt = at ?? takenAt;
    }
    return takenAt;
  };
}
