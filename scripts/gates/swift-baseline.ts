import { relative } from "node:path";

import { execSyncResult } from "../shared/script-cli";

export const swiftPath = (path: string) =>
  path.startsWith("/") ? relative(process.cwd(), path) : path;
const TEST_PATH = /(?:^|\/)(?:Tests|[^/]*Tests)(?:\/|\.swift$)/;
export const isSwiftTest = (path: string) => TEST_PATH.test(path);

export function swiftCommand(
  command: string[],
  accepted = [0],
  cwd?: string,
  timeout?: number
) {
  const result = execSyncResult(command, { cwd, timeout });
  if (!accepted.includes(result.code)) {
    throw new Error(
      `${command[0]} failed (${result.code}): ${result.stderr.trim()}`
    );
  }
  return result.stdout;
}
