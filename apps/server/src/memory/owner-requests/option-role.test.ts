import { expect, test } from "bun:test";
import { optionRoleOf } from "../../wire/answer-icon";
import { LIFE_OWNER_REQUESTS } from "./requests-for-owner";

// option-role-matches-kit: the roles reproduce the rules his app applied before it read `role` (RequestForOwner.swift at
// 0f70ec673~1: isPutOff, isLater, isHandOver, organizationOption, a plan's start and decline).
const rolesOf = (
  card: Parameters<typeof optionRoleOf>[0],
  options: readonly Parameters<typeof optionRoleOf>[1][]
) => options.map((o) => [o.id, optionRoleOf(card, o) ?? null]);

test("option-role-matches-kit: one fixture per group", () => {
  expect(
    rolesOf({ group: "your move" }, LIFE_OWNER_REQUESTS["your move"].options)
  ).toEqual(
    LIFE_OWNER_REQUESTS["your move"].options.map((o) => [
      o.id,
      (
        { later: "later", "not-now": "later", start: "start" } as Record<
          string,
          string
        >
      )[o.id] ?? null,
    ])
  );
  expect(
    rolesOf({ group: "new matter" }, LIFE_OWNER_REQUESTS["new matter"].options)
  ).toEqual([
    ["start", "start"],
    ["dismiss", null],
  ]);
  expect(
    rolesOf({ group: "name" }, LIFE_OWNER_REQUESTS.name.options).find(
      ([id]) => id === "organization"
    )
  ).toEqual(["organization", "organization"]);
  const plan = [
    { id: "start", label: "Start the plan" },
    { id: "decline", label: "Not this" },
  ];
  expect(rolesOf({ plan: [{}] }, plan)).toEqual([
    ["start", "start"],
    ["decline", "decline"],
  ]);
  // An agent's card, no group and no plan: start and organization are only ids; not-now is a put-off, not Later.
  expect(
    rolesOf({}, [
      { id: "start", label: "Go" },
      { id: "organization", label: "Org" },
      { id: "not-now", label: "Hold" },
      { id: "wait", label: "Wait" },
      { icon: "later", id: "snooze", label: "Snooze" },
      { id: "x", label: "Not yet" },
      { id: "send", label: "Send it", outgoing: true },
      { id: "y", label: "Yes" },
    ])
  ).toEqual([
    ["start", null],
    ["organization", null],
    ["not-now", "put-off"],
    ["wait", "put-off"],
    ["snooze", "put-off"],
    ["x", "put-off"],
    ["send", "send"],
    ["y", null],
  ]);
});
