import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const SERVER_CATEGORY = /category:\s*"(life\.[a-zA-Z.]+)"/g;
const KIT_CATEGORY = /static let (\w*[Cc]ategory)\s*=\s*"(life\.[a-zA-Z.]+)"/g;
const REGISTERED_IDENTIFIER =
  /UNNotificationCategory\(\s*identifier:\s*([A-Za-z0-9_.]+)/g;
const PROJECT_EXT_CATEGORIES =
  /UNNotificationExtensionCategory:\s*\[([^\]]+)\]/;
const PLIST_EXT_BLOCK =
  /<key>UNNotificationExtensionCategory<\/key>\s*<array>([\s\S]*?)<\/array>/;
const PLIST_STRING = /<string>([^<]+)<\/string>/g;

// Systemic gate: every APNs notification category emitted by the push relay (`apns-request.ts`) or defined in Kit
// (`OwnerRequestNotification`, `DraftReadyNotification`, `Appointment`) must be registered in `IncidentNotifier.swift`,
// and `project.yml` + `NotificationContent/Info.plist` must declare the exact same set of expandable categories
// covering every `life.requestForOwner*` category defined in Kit, and the thread's answers (`life.thread.ended`).
test("every push notification category is registered in IncidentNotifier and rich categories match Info.plist", () => {
  const apns = read("apps/push-relay/apns-request.ts");
  const notifier = read("apps/ios/Life/Pendant/IncidentNotifier.swift");
  const project = read("apps/ios/project.yml");
  const plist = read("apps/ios/NotificationContent/Info.plist");

  const kitFiles: [string, string][] = [
    [
      "OwnerRequestNotification",
      "apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift",
    ],
    [
      "DraftReadyNotification",
      "apps/ios/LifeWire/Sources/LifeWire/Models/DraftReadyNotification.swift",
    ],
    [
      "CalendarNotification",
      "apps/ios/LifeWire/Sources/LifeWire/Models/Appointment.swift",
    ],
    [
      "ThreadNotification",
      "apps/ios/LifeWire/Sources/LifeWire/Models/ThreadNotification.swift",
    ],
    [
      "ChatMessageNotification",
      "apps/ios/LifeWire/Sources/LifeWire/Messaging/ChatMessageNotification.swift",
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
  expect(allKitIds.length).toBeGreaterThanOrEqual(4);

  // Every server-emitted category must exist in Kit.
  const serverCategories = [...apns.matchAll(SERVER_CATEGORY)].map(
    (m) => m[1] ?? ""
  );
  for (const id of serverCategories) {
    expect(allKitIds).toContain(id);
  }

  // Local-only categories defined on IncidentNotifier itself (never sent by APNs or expanded in NotificationContent).
  const localCategories = new Set(["mutedChatResultCategoryID"]);

  // Every Kit category must be registered in IncidentNotifier.swift.
  const registeredIds = [...notifier.matchAll(REGISTERED_IDENTIFIER)]
    .map((m) => m[1] ?? "")
    .filter((sym) => !localCategories.has(sym))
    .map((sym) => kitBySymbol.get(sym) ?? sym)
    .sort();
  expect(registeredIds).toEqual(allKitIds);

  // `project.yml` and `NotificationContent/Info.plist` must agree on the exact set of expandable categories,
  // and must cover every `life.requestForOwner*` category defined in Kit, and the thread's answers.
  const projectCats = (PROJECT_EXT_CATEGORIES.exec(project)?.[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
  const plistBlock = PLIST_EXT_BLOCK.exec(plist)?.[1] ?? "";
  const plistCats = [...plistBlock.matchAll(PLIST_STRING)]
    .map((m) => m[1] ?? "")
    .sort();
  expect(plistCats).toEqual(projectCats);

  const expectedRich = allKitIds.filter(
    (id) =>
      id.startsWith("life.requestForOwner") ||
      id === "life.thread.ended" ||
      (id.startsWith("life.chat.message") && id !== "life.chat.message.unread")
  );
  expect(projectCats).toEqual(expectedRich);

  // The keyboard opens over the expanded answer unless its view sets the two buttons again (seen 24 Dec 2026).
  const endedActions =
    "ThreadNotification.endedActions(openTitle: GlanceCopy.openLife)";
  expect(notifier).toContain(endedActions);
  expect(
    readFileSync(
      join(
        ROOT,
        "apps/ios/NotificationContent/NotificationViewController.swift"
      ),
      "utf-8"
    )
  ).toContain(endedActions);
});

const PRESS_RECEIPT =
  /func pressTriggered\(_ press: ShortPress, queued: .*\) \{\s*capture\.notifier\.receivedPress\(\)/u;

describe("local press notification", (): void => {
  test("the live Pendant press schedules a local receipt before sync, even without an uploader", (): void => {
    const app = read("apps/ios/Life/Root/LifeApp.swift");
    const sync = read("apps/ios/Life/Sync/SyncStore.swift");
    const notifier = read("apps/ios/Life/Pendant/IncidentNotifier.swift");
    expect(app).toContain(
      "capture.onShortPress = { [weak self] in self?.receivedButton($0) }"
    );
    expect(read("apps/ios/Life/Root/AppDelegate+Press.swift")).toContain(
      "sync.pressTriggered(press)"
    );
    expect(sync).toMatch(PRESS_RECEIPT);
    const receipt = notifier.slice(
      notifier.indexOf("func receivedPress("),
      notifier.indexOf("private func add(")
    );
    expect(receipt).toContain("PhoneCopy.IncidentNotification.pressTitle");
    expect(receipt).toContain("PhoneCopy.IncidentNotification.pressReceived");
    expect(
      read("apps/ios/LifeUI/PhoneCopy+IncidentNotifications.swift")
    ).toContain('let pressReceived = "On it"');
    expect(receipt).toContain(
      'await add(UNNotificationRequest(identifier: "pendantPress", content: content, trigger: nil))'
    );
  });
});
