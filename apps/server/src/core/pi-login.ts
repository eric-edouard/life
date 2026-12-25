import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { MACHINE_DIR } from "./platform";
import { readOpenRouterKey, writePrivate } from "./secret";

/** Life's isolated Pi home, keeping personal `~/.pi/agent/` keys (e.g. Anthropic/OpenAI) out of Life's agents. */
export const memoryPiHome = join(MACHINE_DIR, "pi");

/** Seeds Life's isolated Pi home with Life's OpenRouter key (mode 600) so Pi runs without personal keys or env secrets. */
export function syncPiOpenRouterAuth(
  dir = memoryPiHome,
  key = readOpenRouterKey()
): void {
  mkdirSync(dir, { mode: 0o700, recursive: true });
  if (key !== undefined && key !== "") {
    writePrivate(
      join(dir, "auth.json"),
      `${JSON.stringify({ openrouter: { key, type: "api_key" } }, null, 2)}\n`
    );
  }
}
