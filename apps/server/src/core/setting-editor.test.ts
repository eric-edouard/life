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
    editorOf(z.partialRecord(z.enum(["main", "caretaker"]), z.boolean()))
  ).toEqual({
    items: { kind: "boolean" },
    keys: ["main", "caretaker"],
    kind: "map",
  });
  expect(editorOf(z.array(z.object({ name: z.string() })))).toMatchObject({
    items: { kind: "object" },
    kind: "list",
  });
});
