import { expect, test } from "bun:test";

import { z } from "zod";

import { editorOf } from "./setting-editor";

test("structured-settings-editors derive required fields, enum maps and backend variants from validators", () => {
  expect(
    editorOf(z.object({ count: z.number().optional(), title: z.string() }))
  ).toEqual({
    fields: [
      {
        editor: { kind: "number" },
        key: "count",
        label: "Count",
        required: false,
      },
      {
        editor: { kind: "text" },
        key: "title",
        label: "Title",
        required: true,
      },
    ],
    kind: "object",
  });
  expect(
    editorOf(z.partialRecord(z.enum(["main", "worker"]), z.boolean()))
  ).toEqual({
    items: { kind: "boolean" },
    keys: ["main", "worker"],
    kind: "map",
  });
  expect(editorOf(z.array(z.object({ name: z.string() })))).toMatchObject({
    items: { kind: "object" },
    kind: "list",
  });
  expect(editorOf(z.literal(42))).toEqual({ choices: ["42"], kind: "choice" });
  expect(editorOf(z.literal(true))).toEqual({
    choices: ["true"],
    kind: "choice",
  });
});
