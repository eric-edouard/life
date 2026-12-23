import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { apnsRequestOf } from "@life/push-relay/apns-request";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

const read = (file: string) =>
  readFileSync(join(LIFE_CODE_DIR, "apps/ios", file), "utf8");
const WORDING = read("Kit/Sources/LifeNavigation/Navigation/WordingKind.swift");

/** One kind's usual title and text as the wording page draws them; a part that is no plain text is left as written. */
const usualOf = (kind: string) => {
  const row = new RegExp(
    `"${kind}": \\(\\s*"[^"]*",\\s*([^,]+),\\s*"([^"]*)"\\s*\\)`
  ).exec(WORDING);
  return { body: row?.[2], title: row?.[1]?.replaceAll('"', "") };
};
const Alert = z.object({
  aps: z.object({ alert: z.object({ body: z.string(), title: z.string() }) }),
});
const sentOf = (
  kind:
    | "exactAlert.matched"
    | "requestForOwner.new"
    | "thread.failed"
    | "thread.heard"
    | "voice.waiting"
) => {
  const push = { kind, pushId: "0123456789abcdef" } as Parameters<
    typeof apnsRequestOf
  >[0];
  return Alert.parse(JSON.parse(apnsRequestOf(push, "life.test").body)).aps
    .alert;
};

// Regression case: made-up-notification-words
// The Notification wording page draws what is really sent. The relay's words are compared here; the ones the phone writes
// over a push (`ThreadNotification`, `Appointment`, `DraftReadyNotification`) in Kit's `WordingKindTests`.
test("the usual words on the Notification wording page are the relay's", () => {
  expect(usualOf("exactAlert")).toEqual(sentOf("exactAlert.matched"));
  expect(usualOf("requestPreviewUnavailable")).toEqual(
    sentOf("requestForOwner.new")
  );
  expect(usualOf("voiceWaiting")).toEqual(sentOf("voice.waiting"));
  expect(usualOf("heard")).toEqual(sentOf("thread.heard"));
  expect(usualOf("failure").body).toBe(sentOf("thread.failed").body);
});

test("the failure title and the appointment's are the phone's own", () => {
  const thread = read(
    "LifeWire/Sources/LifeWire/Models/ThreadNotification.swift"
  );
  expect(thread).toContain(
    `failedTitle: String = "${usualOf("failure").title}"`
  );
  expect(usualOf("calendar").title).toBe("CalendarNotification.added");
});
