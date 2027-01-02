import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";

// A view of the iPhone app takes what it draws from the store that holds it, in its environment, and comes to
// `LifeStore` for actions, the pairing and whether Life can be reached. The locked names are what `View.stores(in:)`
// puts in the environment, so a store added there is locked with no edit here. Code that is no view (the launch, the
// phone's settings, Siri) has no environment and still goes through `LifeStore`.
const APP = "apps/ios/Life/";
const INJECTED_IN = `${APP}Root/LifeApp.swift`;
const SYNC_STORE = `${APP}Sync/SyncStore.swift`;
const SERVER_CLIENT_INIT = /\bServerClient(?:\.(?:init|pinned))?\s*\(/u;

/** A top-level type or extension with its body: the formatter closes it on the first brace at the margin. */
const TOP_LEVEL =
  /^(?:(?:@\w+(?:\([^)\n]*\))?|public|internal|private|fileprivate|final|nonisolated)\s+)*(?:struct|class|enum|extension)\s+(\w+)[^\n]*\n[\s\S]*?^\}/gmu;
const TAKES_LIFE_STORE =
  /@Environment\(LifeStore\.self\)\s+(?:(?:private|internal|fileprivate)\s+)?var\s+(\w+)/u;
const ENVIRONMENT_LIFE_STORE = /@Environment\(LifeStore\.self\)/gu;

/** Shrinking ratchet for `@Environment(LifeStore.self)` in `apps/ios/Life/`. Registered in `baselines.ts`. */
const CAPS = {
  declarations: 110,
  files: 97,
};

/** What a view must not read through `LifeStore`: each injected store, and the reads it answers for. Pure. */
function lockedNamesOf(launch: string) {
  const [, body = ""] =
    /func stores\(in life: LifeStore\)[^{]*\{([\s\S]*?)\n {4}\}/u.exec(
      swiftCodeOf(launch)
    ) ?? [];
  const injected = [
    ...body.matchAll(/\.?environment\(\s*life\.(\w+)\s*\)/gu),
  ].map(([, name = ""]) => name);
  return injected.flatMap((name) =>
    name === "designReadStore"
      ? [name, "designCatalog"]
      : [...new Set([name, name.replace(/Store$/u, "")])]
  );
}

/** Each read of a locked name through the `LifeStore` a view takes from its environment, in any file. Pure. */
function readsThroughLifeStore(
  sources: Record<string, string>,
  locked: string[]
) {
  const blocks = Object.entries(sources).flatMap(([file, text]) =>
    [...swiftCodeOf(text).matchAll(TOP_LEVEL)].map(([body, type = ""]) => ({
      body,
      file,
      type,
    }))
  );
  const nameOfLife = new Map(
    blocks.flatMap(({ body, type }) => {
      const [, name] = TAKES_LIFE_STORE.exec(body) ?? [];
      return name === undefined ? [] : [[type, name] as const];
    })
  );
  return blocks.flatMap(({ body, file, type }) => {
    const life = nameOfLife.get(type);
    if (life === undefined) {
      return [];
    }
    const read = new RegExp(
      `(?<![\\w.])(?:self\\.)?${life}[?!]?\\s*\\.(${locked.join("|")})\\b`,
      "gu"
    );
    return [...body.matchAll(read)].map(([, name = ""]) => ({
      file,
      name,
      type,
    }));
  });
}

/** Count `@Environment(LifeStore.self)` declarations and files across Swift sources (comments stripped). Pure. */
function lifeStoreEnvironmentCounts(sources: Record<string, string>) {
  let declarations = 0;
  let files = 0;
  for (const text of Object.values(sources)) {
    const count = [...swiftCodeOf(text).matchAll(ENVIRONMENT_LIFE_STORE)]
      .length;
    if (count > 0) {
      declarations += count;
      files += 1;
    }
  }
  return { declarations, files };
}

/** Files under `apps/ios/Life/` outside `Sync/SyncStore.swift` that construct a `ServerClient` directly. Pure. */
function unpinnedServerClientFiles(sources: Record<string, string>) {
  return Object.entries(sources)
    .filter(
      ([file, text]) =>
        file !== SYNC_STORE && SERVER_CLIENT_INIT.test(swiftCodeOf(text))
    )
    .map(([file]) => file)
    .toSorted();
}

const sources = Object.fromEntries(
  repoFiles(LIFE_CODE_DIR, [APP], [".swift"]).map((file) => [
    file,
    readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
  ])
);
const locked = lockedNamesOf(sources[INJECTED_IN] ?? "");
const reads = readsThroughLifeStore(sources, locked);
const environmentCounts = lifeStoreEnvironmentCounts(sources);

test("ios-life-store: a suspended Vault hide cannot replay old reporting consent", () => {
  const store = swiftCodeOf(sources[`${APP}Connector/LifeStore.swift`] ?? "");
  const [, block = ""] =
    /if answered, let client, client == pairedClientID, let view = settings\.value \{([\s\S]*?)\n {8}\}/u.exec(
      store
    ) ?? [];
  const [before = "", hide = ""] = block.split(/\bawait\s+/u);
  expect(before).toContain("usagePeriod.read(");
  expect(before).toContain("errorPeriod.read(");
  expect(before).toContain("PhoneReport.UsageTracker.reset()");
  expect(before).toContain("PhoneReport.FailureTracker.reset()");
  expect(hide.trim()).toBe(
    "messaging.codes.updateHidden(hidden.hiddenInLife.chatRefs.union(hidden.hiddenInLife.personRefs))"
  );
});

test("ios-life-store: a view reads the store it draws from its environment, never through LifeStore", () => {
  expect(locked).toContain("cards");
  expect(locked).toContain("settings");
  expect(
    reads.map(({ file, name, type }) => `${file}: ${type} reads life.${name}`)
  ).toEqual([]);
});

test("ios-life-store: @Environment(LifeStore.self) usage stays at or below the shrinking cap", () => {
  expect(environmentCounts.declarations).toBeLessThanOrEqual(CAPS.declarations);
  expect(environmentCounts.files).toBeLessThanOrEqual(CAPS.files);
});

test("ios-life-store: no ServerClient is constructed outside Sync/SyncStore.swift", () => {
  expect(unpinnedServerClientFiles(sources)).toEqual([]);
  expect(
    unpinnedServerClientFiles({
      [SYNC_STORE]:
        "let client = ServerClient(server: { nil }, token: { nil })",
      [`${APP}DesignSystem/Bad.swift`]:
        "// ServerClient() in a comment is fine\nlet c = ServerClient(server: { nil }, token: { nil })",
      [`${APP}DesignSystem/Explicit.swift`]:
        "let c = ServerClient.init(server: { nil }, token: { nil })",
      [`${APP}DesignSystem/Pinned.swift`]:
        "let c = ServerClient.pinned(pairing)",
      [`${APP}DesignSystem/Ok.swift`]:
        "// ServerClient() in a comment\nlet c: ServerClient? = nil",
    })
  ).toEqual([
    `${APP}DesignSystem/Bad.swift`,
    `${APP}DesignSystem/Explicit.swift`,
    `${APP}DesignSystem/Pinned.swift`,
  ]);
});

test("a made-up view that reads a store through LifeStore is caught, and only that", () => {
  const names = lockedNamesOf(
    "extension View {\n    private func stores(in life: LifeStore) -> some View {\n        environment(life.cards).environment(\n            life.messaging\n        ).environment(life.settingsStore)\n            .environment(life.designReadStore)\n    }\n}"
  );
  expect(names).toEqual([
    "cards",
    "messaging",
    "settingsStore",
    "settings",
    "designReadStore",
    "designCatalog",
  ]);
  const found = readsThroughLifeStore(
    {
      "Card.swift":
        "struct Card: View {\n    @Environment(LifeStore.self) private var life: LifeStore?\n    @Environment(ThreadRequests.self) private var cards\n    var body: some View {\n        // life.cards is only a comment\n        Text(life?.settings.value).task { await life?.refreshSettings() }\n        Row(cards: cards, count: life?.cardsShown)\n    }\n}\nstruct Row: View {\n    let life: Biography\n    var body: some View { Text(life.cards) }\n}",
      "Page+Rows.swift":
        "extension Page {\n    var rows: Int { self.life\n        .cards.count }\n}",
      "Page.swift":
        "@MainActor struct Page: View {\n    @Environment(LifeStore.self) var life\n}",
      "Turn.swift":
        "final class Turn {\n    func run(life: LifeStore) { life.cards.read() }\n}",
    },
    names
  );
  expect(found.map(({ name, type }) => `${type} ${name}`)).toEqual([
    "Card settings",
    "Page cards",
  ]);
});
