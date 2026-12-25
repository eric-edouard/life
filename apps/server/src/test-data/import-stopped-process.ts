import "./only-in-tests";
import { spyOn, test } from "bun:test";

import { z } from "zod";

import type { AskOnceOptions } from "../models/contract/model-call";

// The process `assistant-import.test.ts` kills: it imports the export named in its environment, judges one call, then
// hangs in the second as a slow model would. Run as `bun test ./<this file>` so it can stand in for the model.

const Judged = z.object({
  conversations: z.array(z.object({ id: z.string() })),
});

test("imports until it is killed", async () => {
  const models = await import("../models/llm");
  const spending = await import("../host/health/spending");
  const { importAssistantExport } =
    await import("../host/backups/assistant-import");
  spyOn(spending, "spendGuard").mockResolvedValue(undefined);
  let calls = 0;
  const textCalls: { askOnce: (opts: AskOnceOptions) => Promise<unknown> } =
    models;
  spyOn(textCalls, "askOnce").mockImplementation(({ input }) => {
    calls += 1;
    return calls > 1
      ? Promise.withResolvers().promise
      : Promise.resolve({
          conversations: Judged.parse(input).conversations.map(({ id }) => ({
            id,
            keep: true,
            why: "About a made-up friend.",
          })),
        });
  });
  await importAssistantExport(process.env.TEST_EXPORT ?? "", "claude");
}, 60_000);
