import { expect, test } from "bun:test";

import { StoreShapeError } from "../../core/sqlite";
import { safely } from "./sources";

test("capture-shape-drift-isolated: safely() isolates one source throwing StoreShapeError while healthy sources still return events", async () => {
  const healthyEvent = {
    at: "2026-12-01T10:00:00.000Z",
    chat: "c1",
    fromMe: true,
    id: "notes:1",
    sender: "me",
    source: "notes" as const,
    text: "still readable",
  };
  const failed: string[] = [];
  const broken = await safely(
    "imessage",
    () => {
      throw new StoreShapeError("imessage", "missing table message");
    },
    failed,
    false
  );
  const healthy = await safely("notes", () => [healthyEvent], failed, false);
  expect(broken).toEqual([]);
  expect(healthy).toEqual([healthyEvent]);
  expect(failed).toEqual(["imessage"]);
});
