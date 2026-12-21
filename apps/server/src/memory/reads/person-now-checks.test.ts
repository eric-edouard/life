import { expect, test } from "bun:test";

import { requestsWithoutMatterByPartyOf } from "../owner-requests/owner-request-model";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";

test("a check on no matter is about the people it may be and the person refs its ref and subject name, folded; one on a matter is its matter's", () => {
  const ask = (ref: string, over: Partial<RequestForOwner> = {}) => ({
    likelyPeople: [],
    matter: null,
    ref,
    subject: null,
    ...over,
  });
  const heard = ask("voice:v1~abc", {
    likelyPeople: [{ kind: "person", name: "Bo", ref: "person:bo" }],
    subject: "person:old-cy",
  });
  const same = ask("same:person:inf_kit~person:bo");
  const decided = ask("dec_000000000001", { subject: "project:shop" });
  const held = ask("person:bo", { matter: { id: "matter_1", name: "M" } });
  const by = requestsWithoutMatterByPartyOf(
    [heard, same, decided, held],
    (r) => (r === "person:old-cy" ? "person:cy" : r)
  );
  expect(Object.fromEntries(by)).toEqual({
    "person:bo": [heard, same],
    "person:cy": [heard],
    "person:inf_kit": [same],
  });
});
