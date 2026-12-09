import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const SERVER_CATEGORY = /category:\s*"(life\.[a-z.]+)"/g;
const REGISTERED_CATEGORIES = /setNotificationCategories\(\[([\s\S]*?)\]\)/;

// Systemic gate: every APNs notification category emitted by the server (`apns-request.ts`) or defined in iOS
// (`DecisionNotification`, `DraftReadyNotification`, `CalendarNotification`) must be registered in
// `IncidentNotifier.swift`, and every rich/expandable category must stay listed in both `project.yml` and
// `NotificationContent/Info.plist`.
test("every push notification category is registered in IncidentNotifier and rich categories match Info.plist", () => {
  const apns = read("apps/voice/apps/server/src/apns-request.ts");
  const notifier = read("apps/voice/apps/ios/Life/Root/IncidentNotifier.swift");
  const project = read("apps/voice/apps/ios/project.yml");
  const plist = read("apps/voice/apps/ios/NotificationContent/Info.plist");

  const serverCategories = [...apns.matchAll(SERVER_CATEGORY)].map(
    (m) => m[1] ?? ""
  );
  expect(serverCategories.sort()).toEqual([
    "life.calendar",
    "life.decision",
    "life.suggestion",
  ]);

  const registered = [
    "Self.cardCategory",
    "Self.sendCategory",
    "Self.whoCategory",
    "Self.suggestionCategory",
    "Self.suggestionSendCategory",
    "Self.calendarCategory",
  ];
  const registrationBlock = notifier.match(REGISTERED_CATEGORIES)?.[1] ?? "";
  for (const name of registered) {
    expect(registrationBlock).toContain(name);
  }

  const richCategories = [
    "life.decision",
    "life.decision.send",
    "life.decision.who",
    "life.suggestion",
    "life.suggestion.send",
  ];
  for (const cat of richCategories) {
    expect(project).toContain(cat);
    expect(plist).toContain(`<string>${cat}</string>`);
  }
});
