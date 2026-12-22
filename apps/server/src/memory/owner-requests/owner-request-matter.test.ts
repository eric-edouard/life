import { expect, test } from "bun:test";

import {
  inputs,
  line,
  request,
  stepsOf,
} from "../../test-data/owner-requests-test-inputs";
import { requestsForOwnerOf } from "../needs-owner/owner-request-model";
import type { RequestMatterSummary } from "./requests-for-owner";

const matterOf = (o: { id: string }, id: string, important?: true) => ({
  id,
  important,
  lifecycle: "open" as const,
  name: `Matter ${id.slice(-1)}`,
  owedTo: [],
  projects: [] as string[],
  status: "moving" as const,
  steps: stepsOf(o.id),
  waitingOn: [],
  with: [],
});

test("a card's matter carries his important mark, in `matter` and `onMatters`; an unmarked one has none on the wire", () => {
  const marked = line({ id: "obs_aaaaaaaaaaaa", text: "Send the quote." });
  const plain = line({ id: "obs_bbbbbbbbbbbb", text: "Call the bank." });
  const base = inputs([marked, plain], {
    requestsForOwner: [
      request("dec_00000000000a", "2026-11-25T09:00:00.000Z", marked.id),
      request("dec_00000000000b", "2026-11-25T09:00:00.000Z", plain.id),
    ],
    kept: new Set(),
    matters: [
      matterOf(marked, "matter_aaaaaaaaaaaa", true),
      matterOf(plain, "matter_bbbbbbbbbbbb"),
    ],
  });
  const byRef = new Map(requestsForOwnerOf(base).map((c) => [c.subject, c]));
  const card = byRef.get(marked.id);
  const shown: RequestMatterSummary = {
    id: "matter_aaaaaaaaaaaa",
    important: true,
    name: "Matter a",
  };
  expect(card?.matter).toEqual(shown);
  expect(card?.onMatters).toEqual([shown]);
  const other = byRef.get(plain.id);
  // On the wire (JSON) an unmarked matter has no `important` key at all.
  expect(JSON.parse(JSON.stringify(other?.matter))).toEqual({
    id: "matter_bbbbbbbbbbbb",
    name: "Matter b",
  });
});
