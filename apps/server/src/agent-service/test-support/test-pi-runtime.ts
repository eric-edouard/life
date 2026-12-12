import "../../test-data/only-in-tests";
import { afterAll, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routingOf } from "../../models/runtime-auth";
import type { Agent } from "../runtimes/contract";
import { compactionOf, piRowOf } from "../runtimes/pi/pi-runtime";
import { fakePiProvider } from "./fake-pi-provider";

// The pi runtime over a real pi (the pinned one, run as the helper runs it) and a made-up provider that answers by the
// prompt's words: `[hang]` streams nothing until aborted, `[sep]` an answer holding U+2028, anything else "hello". One case per rule the agent service leans on.

export function setupPiRuntime() {
  /** Where pi compacts on the made-up model's window: the window less its reserve. */
  const COMPACT_AT = 1_048_576 - compactionOf(1_048_576).reserveTokens;

  const provider = fakePiProvider((_n, a) => {
    const last = JSON.stringify(a.body.messages.at(-1));
    if (last.includes("[hang]")) {
      return "hang";
    }
    return {
      text: last.includes("[sep]") ? "one\u2028two" : "hello",
      // A turn past its compaction point; its summary's request is a short one.
      ...(last.includes("[big]") ? { tokens: COMPACT_AT + 1 } : {}),
    };
  });
  const dir = mkdtempSync(join(tmpdir(), "life-pi-runtime-"));
  const KEY = "OPENROUTER_API_KEY";
  const kept = process.env[KEY];
  beforeAll(() => {
    process.env[KEY] = "test-key";
  });
  afterAll(() => {
    provider.stop();
    if (kept === undefined) {
      delete process.env[KEY];
    } else {
      process.env[KEY] = kept;
    }
    rmSync(dir, { force: true, recursive: true });
  });

  const row = piRowOf(false, {
    claude: dir,
    dir,
    provider: provider.providerOf(routingOf(["host/fp8"])),
  });
  const agent: Agent = {
    agentToolConnection: {
      key: "door-key",
      url: `http://127.0.0.1:${provider.port}/door`,
    },
    effort: null,
    folder: dir,
    id: "agt_made",
    model: null,
    title: "Made-up agent",
  };

  /** Whether a `[hang]` prompt asked since request `from` reached the provider: the turn is running. */
  const isHung = (from: number) =>
    provider.asked
      .slice(from)
      .some((a) => JSON.stringify(a.body.messages.at(-1)).includes("[hang]"));
  return { agent, compactAt: COMPACT_AT, dir, isHung, provider, row };
}
