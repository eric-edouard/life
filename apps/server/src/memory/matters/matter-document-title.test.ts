import { expect, it } from "bun:test";

import type { MatterNow } from "../../records/matter-event";
import { renderMatterDocument } from "./matter-document";

const matter = (body: string): MatterNow => ({
  body,
  control: "life",
  goal: "The boiler is mended",
  id: "matter_0000000000d1",
  lastEventAt: "2026-10-12T10:00:00.000Z",
  lifecycle: "open",
  origin: "inferred",
  people: [],
  primary: {
    at: "2026-10-12T10:00:00.000Z",
    channel: "whatsapp",
    ref: "msg:whatsapp|m-boiler",
  },
  projects: [],
  revision: 1,
  splitInto: [],
  steps: [],
  title: "Mend the boiler",
});

it.each([
  "# Mend the boiler\n\nGoal: The boiler is mended\n\nThe plumber comes Friday.",
  "## mend the  boiler\n**Goal:** The boiler is mended\nThe plumber comes Friday.",
  "The plumber comes Friday.",
])("a body that opens with the title or goal says them once (%#)", (body) => {
  expect(renderMatterDocument(matter(body))).toBe(
    "# Mend the boiler\n\nGoal: The boiler is mended\n\nThe plumber comes Friday."
  );
});

it("keeps the words that only mention them, and drops a body that says nothing more", () => {
  const body = "Mend the boiler before the frost.\n\n# Mend the boiler";
  expect(renderMatterDocument(matter(body))).toContain(body);
  expect(renderMatterDocument(matter("# Mend the boiler"))).toBe(
    "# Mend the boiler\n\nGoal: The boiler is mended"
  );
});
