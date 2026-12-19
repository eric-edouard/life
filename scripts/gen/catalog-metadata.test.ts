import { expect, test } from "bun:test";

import { BLOCKS } from "@life/server/src/wire/answer-blocks";
import { z } from "zod";

import {
  catalogMetadataPath,
  catalogMetadataSwift,
  parameterLinesOf,
} from "./catalog-metadata";

test("the Debug gallery metadata is current (regenerate with bun scripts/gen/catalog-metadata.ts)", async () => {
  expect(await Bun.file(catalogMetadataPath).text()).toBe(
    catalogMetadataSwift()
  );
});

test("parameter lines keep nested paths, allowed values, presence and limits", () => {
  const lines = (kind: keyof typeof BLOCKS) =>
    parameterLinesOf(z.toJSONSchema(BLOCKS[kind].body, { io: "input" }));
  expect(lines("table")).toContain("rows[] · each item · array · 1–4 items");
  expect(lines("table")).toContain(
    "rows[][] · each item · string · 1–200 characters or number"
  );
  expect(lines("table")).toContain("total · optional · number");
  expect(lines("items")).toContain("body · required · array · 1–8 items");
  expect(lines("document")).toContain(
    'kind · required · string · "receipt", "booking", "ticket", "invoice", "other"'
  );
  expect(lines("settings")).toContain(
    "keys · optional · array · at most 20 items"
  );
  expect(lines("settings")).toContain(
    "offer.key · required · string · 1–60 characters"
  );
  expect(lines("which_person")).toContain(
    "people[].name · required · string · 1–80 characters"
  );
});
