import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const SERVER_CATEGORY = /category:\s*"(life\.[a-z.]+)"/g;
const KIT_CATEGORY = /static let (\w*[Cc]ategory)\s*=\s*"(life\.[a-z.]+)"/g;
const REGISTERED_IDENTIFIER =
  /UNNotificationCategory\(\s*identifier:\s*([A-Za-z0-9_.]+)/g;
const PROJECT_EXT_CATEGORIES =
  /UNNotificationExtensionCategory:\s*\[([^\]]+)\]/;
const PLIST_EXT_BLOCK =
  /<key>UNNotificationExtensionCategory<\/key>\s*<array>([\s\S]*?)<\/array>/;
const PLIST_STRING = /<string>([^<]+)<\/string>/g;

// Systemic gate: every APNs notification category emitted by the push relay (`apns-request.ts`) or defined in Kit
// (`DecisionNotification`, `DraftReadyNotification`, `Appointment`) must be registered in `IncidentNotifier.swift`,
// and `project.yml` + `NotificationContent/Info.plist` must declare the exact same set of expandable categories
// covering every `life.decision*` and `life.suggestion*` category defined in Kit.
test("every push notification category is registered in IncidentNotifier and rich categories match Info.plist", () => {
  const apns = read("apps/push-relay/apns-request.ts");
  const notifier = read(
    "apps/voice/apps/ios/Life/Pendant/IncidentNotifier.swift"
  );
  const project = read("apps/voice/apps/ios/project.yml");
  const plist = read("apps/voice/apps/ios/NotificationContent/Info.plist");

  const kitFiles: [string, string][] = [
    [
      "DecisionNotification",
      "apps/voice/apps/ios/LifeWire/Sources/LifeWire/Models/DecisionNotification.swift",
    ],
    [
      "DraftReadyNotification",
      "apps/voice/apps/ios/LifeWire/Sources/LifeWire/Models/DraftReadyNotification.swift",
    ],
    [
      "CalendarNotification",
      "apps/voice/apps/ios/LifeWire/Sources/LifeWire/Models/Appointment.swift",
    ],
  ];

  // Discover every `life.*` category constant defined in Kit (symbol -> id).
  const kitBySymbol = new Map<string, string>();
  for (const [typeName, rel] of kitFiles) {
    for (const m of read(rel).matchAll(KIT_CATEGORY)) {
      const symbol = `${typeName}.${m[1] ?? ""}`;
      const id = m[2] ?? "";
      kitBySymbol.set(symbol, id);
    }
  }
  const allKitIds = [...kitBySymbol.values()].sort();
  expect(allKitIds.length).toBeGreaterThanOrEqual(6);

  // Every server-emitted category must exist in Kit.
  const serverCategories = [...apns.matchAll(SERVER_CATEGORY)].map(
    (m) => m[1] ?? ""
  );
  for (const id of serverCategories) {
    expect(allKitIds).toContain(id);
  }

  // Every Kit category must be registered in IncidentNotifier.swift.
  const registeredIds = [...notifier.matchAll(REGISTERED_IDENTIFIER)]
    .map((m) => kitBySymbol.get(m[1] ?? "") ?? m[1] ?? "")
    .sort();
  expect(registeredIds).toEqual(allKitIds);

  // `project.yml` and `NotificationContent/Info.plist` must agree on the exact set of expandable categories,
  // and must cover every `life.decision*` and `life.suggestion*` category defined in Kit.
  const projectCats = (project.match(PROJECT_EXT_CATEGORIES)?.[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
  const plistBlock = plist.match(PLIST_EXT_BLOCK)?.[1] ?? "";
  const plistCats = [...plistBlock.matchAll(PLIST_STRING)]
    .map((m) => m[1] ?? "")
    .sort();
  expect(plistCats).toEqual(projectCats);

  const expectedRich = allKitIds.filter(
    (id) => id.startsWith("life.decision") || id.startsWith("life.suggestion")
  );
  expect(projectCats).toEqual(expectedRich);
});
