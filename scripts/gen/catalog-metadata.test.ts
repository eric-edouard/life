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
  expect(lines("question")).toContain(
    "questions[].answers · required · array · 2–4 items"
  );
  expect(lines("question")).toContain("answers · optional · array · 2–4 items");
  expect(lines("question")).toContain(
    "answers[] · each item · string · 1–80 characters"
  );
  expect(lines("question")).toContain(
    "recommended · optional · string · 1–80 characters"
  );
  expect(lines("items")).toContain("body · required · array · 1–8 items");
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
