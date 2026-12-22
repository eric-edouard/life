import { expect, test as it } from "bun:test";

import { inputs, request } from "../../test-data/owner-requests-test-inputs";
import type { RequestInputs } from "./owner-request-context";
import { requestsForOwnerOf } from "./owner-request-model";

it("a registered agent's card opens its holder's session, never the link it was asked with; another request opens its first link", () => {
  const asked = {
    ...request("dec_00000000000a", "2026-11-20T09:00:00.000Z"),
    agent: "agt_0123456789ab",
    links: ["https://agents.example.test/s/asker-old"],
  };
  const sessionOf = (requestsForOwner: RequestInputs["requestsForOwner"]) =>
    requestsForOwnerOf(inputs([], { requestsForOwner })).map((c) => c.session);
  // Its holder has no session: none.
  expect(sessionOf([asked])).toEqual([undefined]);
  expect(
    sessionOf([{ ...asked, session: "https://agents.example.test/s/holder" }])
  ).toEqual(["https://agents.example.test/s/holder"]);
  // Not a registered agent's (his own app's, a paired agent's): its first link.
  const { agent: _, ...own } = asked;
  expect(sessionOf([own])).toEqual(["https://agents.example.test/s/asker-old"]);
});
