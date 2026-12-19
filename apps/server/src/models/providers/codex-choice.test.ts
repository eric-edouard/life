import { describe, expect, it } from "bun:test";

import { readListedModels } from "./codex";

const model = {
  model: "test",
  hidden: false,
  inputModalities: ["image", "text"],
  supportedReasoningEfforts: ["low", "medium", "high"].map(
    (reasoningEffort) => ({ reasoningEffort })
  ),
};
describe("codex model choice", () => {
  it("checks each account page for visibility, image input and all tier efforts", async () => {
    const first = {
      data: [
        { ...model, hidden: true },
        { ...model, inputModalities: ["text"] },
        { ...model, supportedReasoningEfforts: [] },
      ],
      nextCursor: "more",
    };
    const second = { data: [model] };
    const result = await readListedModels((cursor) =>
      Promise.resolve(
        JSON.stringify({ result: cursor === "more" ? second : first })
      )
    );
    expect(result).toStrictEqual(["test"]);
  });
  it("rejects an incomplete account list", async () => {
    await expect(
      readListedModels(() =>
        Promise.resolve(
          JSON.stringify({ result: { data: [model], nextCursor: "stuck" } })
        )
      )
    ).rejects.toThrow("Incomplete");
  });
});
