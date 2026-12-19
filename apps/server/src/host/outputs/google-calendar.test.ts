import { expect, test } from "bun:test";

import { deleteArgsOf, retagArgsOf, updateArgsOf } from "./google-calendar";

// Audit 07 #2: Life's calendar writes tell no guest; every write pins it, never gog's default.
test("every calendar write Life makes pins --send-updates=none", () => {
  const fields = {
    allDay: false,
    busy: true,
    description: "",
    from: "2026-12-20T10:00:00Z",
    location: null,
    summary: "Dentist",
    to: "2026-12-20T11:00:00Z",
  };
  for (const args of [
    deleteArgsOf("cal", "ev1"),
    updateArgsOf("cal", "ev1", fields, { life: "1" }),
    retagArgsOf("cal", "ev1", { life: "1" }),
  ]) {
    expect(args).toContain("--send-updates=none");
  }
  expect(deleteArgsOf("cal", "ev1").slice(0, 4)).toEqual([
    "delete",
    "cal",
    "ev1",
    "--force",
  ]);
});
