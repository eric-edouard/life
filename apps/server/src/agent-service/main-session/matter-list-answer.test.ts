import { expect, spyOn, test } from "bun:test";

import { isGoneOf } from "../../agent-service-reads/thread-reads";
import * as gateway from "../../host/matters/running-matters-call";
import { setup } from "../test-support/test-agent-service";
import { checkedTextOf, hearAnswer } from "./main-session-lines";
import { matterListAnswer } from "./matter-list-answer";

const fence =
  '```life:items\n{"matters":{"state":"open","project":"Garden"}}\n```\n';
const rows = Array.from({ length: 138 }, (_, i) => ({
  id: `matter_${String(i).padStart(12, "0")}`,
  name: i === 0 ? "Lamp](life:fake)\n```life:items" : `Plant ${i}`,
  needsYou: i === 0,
  next: "Pick [one](life:fake)",
  status: "moving",
}));

test("the complete ranked list streams and saves as the same safe links, only for main", async () => {
  const service = setup().agentService;
  const main = (text: string) =>
    checkedTextOf(service.db, text, { isMainSession: true });
  const call = spyOn(gateway, "callMatterList").mockResolvedValue(rows);
  try {
    const said: string[] = [];
    const h = hearAnswer(
      service,
      1,
      undefined,
      (l) => {
        if (l.kind === "words") said.push(l.text);
      },
      () => undefined
    );
    h.hear({ kind: "words", text: fence });
    const result = await main(fence);
    expect(await h.text()).toBe(result.text);
    expect(said.join("").trim()).toBe(result.text);
    expect(result.text).toContain("Also open (137)");
    expect(result.text).not.toContain("```life:");
    expect(result.refs).toEqual(rows.map((r) => r.id));
    expect(
      isGoneOf(new Set(["matter_000000000001"]), {
        id: 1,
        refs: JSON.stringify(result.refs),
      })
    ).toBe(true);
    expect(call).toHaveBeenCalledWith({ state: "open", project: "Garden" });
    expect((await checkedTextOf(service.db, fence)).text).toBe("");
    expect(call).toHaveBeenCalledTimes(2);
    for (const bad of [
      fence.replace("open", "closed"),
      fence.replace("project", "includeHidden"),
      fence.slice(0, -4),
    ]) {
      expect((await main(bad)).text).toContain("couldn’t load");
    }
    expect(call).toHaveBeenCalledTimes(2);
    expect((await main(fence.replace("open", "running"))).text).toContain(
      "Also running (137)"
    );
    call.mockResolvedValue([]);
    expect((await main(fence)).text).toBe("No matters match.");
    call.mockRejectedValue(new Error("offline"));
    expect((await main(fence)).text).toContain("couldn’t load");
  } finally {
    call.mockRestore();
  }
});

test("ordinary items objects like refs pass through untouched", () => {
  expect(
    matterListAnswer({
      json: '{"refs":["unit_000000000777"]}',
      kind: "items",
    })
  ).toBeUndefined();
});

test("a tool call retires an in-flight list", async () => {
  const service = setup().agentService;
  const pending = Promise.withResolvers<typeof rows>();
  const call = spyOn(gateway, "callMatterList").mockReturnValue(
    pending.promise
  );
  try {
    const h = hearAnswer(
      service,
      1,
      undefined,
      () => undefined,
      () => undefined
    );
    h.hear({ kind: "words", text: fence });
    h.hear({
      kind: "working",
      state: "in_progress",
      id: "a",
      title: "read_matters",
    });
    pending.resolve(rows);
    expect(await h.text()).toBe("");
  } finally {
    call.mockRestore();
  }
});
