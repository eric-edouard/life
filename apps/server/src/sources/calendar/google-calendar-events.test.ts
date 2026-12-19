import { afterEach, expect, spyOn, test } from "bun:test";

import * as proc from "../../core/proc";
import { readCalendarEvents } from "./google-calendar-events";

let execSpy: ReturnType<typeof spyOn<typeof proc, "execOk">> | undefined;

afterEach(() => {
  execSpy?.mockRestore();
  execSpy = undefined;
});

test("readCalendarEvents follows distinct nextPageTokens and skips cancelled events", async () => {
  const pages = [
    JSON.stringify({
      events: [
        { id: "e1", status: "confirmed" },
        { id: "e-cancel", status: "cancelled" },
      ],
      nextPageToken: "tok1",
    }),
    JSON.stringify({
      events: [{ id: "e2", status: "confirmed" }],
    }),
  ];
  execSpy = spyOn(proc, "execOk").mockImplementation(() =>
    Promise.resolve(pages.shift() ?? "{}")
  );

  const events = await readCalendarEvents(
    "primary",
    "me@example.test",
    "2026-12-01T00:00:00Z",
    "2026-12-31T00:00:00Z"
  );
  expect(events.map((e) => e.id)).toEqual(["e1", "e2"]);
  expect(execSpy).toHaveBeenCalledTimes(2);
});

test("readCalendarEvents throws on a repeated nextPageToken instead of looping or truncating", async () => {
  const pages = [
    JSON.stringify({
      events: [{ id: "e1" }],
      nextPageToken: "tok1",
    }),
    JSON.stringify({
      events: [{ id: "e2" }],
      nextPageToken: "tok2",
    }),
    JSON.stringify({
      events: [{ id: "e3" }],
      nextPageToken: "tok1",
    }),
  ];
  execSpy = spyOn(proc, "execOk").mockImplementation(() =>
    Promise.resolve(pages.shift() ?? "{}")
  );

  await expect(
    readCalendarEvents(
      "primary",
      "me@example.test",
      "2026-12-01T00:00:00Z",
      "2026-12-31T00:00:00Z"
    )
  ).rejects.toThrow("repeated nextPageToken");
  expect(execSpy).toHaveBeenCalledTimes(3);
});
