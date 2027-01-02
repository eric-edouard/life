import { expect, test } from "bun:test";

import { z } from "zod";

import { renderSpeakers } from "./speaker-tokens";

const CaseSchema = z.object({
  case: z.string(),
  names: z.record(z.string(), z.string()),
  rendered: z.string(),
  text: z.string(),
});

const cases = z
  .array(CaseSchema)
  .parse(
    await Bun.file(
      new URL("../../fixtures/speaker-tokens.json", import.meta.url)
    ).json()
  );

test.each(cases.map((c) => [c.case, c] as const))(
  "speaker tokens render: %s",
  (_, { names, rendered, text }) => {
    expect(renderSpeakers(text, names)).toBe(rendered);
  }
);
