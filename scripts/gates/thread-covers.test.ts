import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";

// The thread is continuous (docs/design/philosophy.md, "The thread"): nothing draws over it except `OutsideThread`'s
// cases, presented from one file. A sheet, cover, alert, dialog, popover, inspector, file panel, photo picker or Quick Look anywhere else under
// the iPhone app fails here, and so does a layer in the views that hold the thread beyond its fixed frame.
// The thread is only turns: ThreadView's scroll content draws the turn list (his turns, Life's brought asks, the
// notices), nothing beside them. A row added outside the turn list fails here.

const APP = join(import.meta.dir, "../../apps/ios/Life");
const DOOR = "Root/OutsideThread.swift";
const ROUTES = "Root/OutsideThreadRoutes.swift";
const PRESENTS =
  /\.(sheet|fullScreenCover|popover|popoverTip|alert|confirmationDialog|inspector|fileImporter|fileExporter|photosPicker|quickLookPreview)\s*\(/;
const LAYERS =
  /\.(overlay|overlayPreferenceValue|safeAreaInset|safeAreaBar)\s*[({]/;
const TAB_VIEW = /\bTabView\b/;
const NOTICES = /\bNotices\(\)/;
const TOAST_HOST = /\bToastHost\(/;
const TOAST_VIEW = /\bToastView\(/;
/** A line that only closes, continues or binds: no child of the block. */
const NOT_A_CHILD = /^[}.]|^let /;
const OPENS = /{/g;
const CLOSES = /}/g;
const INTERVIEW_VISIBILITY =
  /private var interview: some View \{[^}]*?MarkdownView\([^\n]*\)\s*\.fixedSize\([^\n]*\)\s*\.onScrollVisibilityChange/;
// The views around the thread: each layer they draw is listed below.
const HOLD_THE_THREAD = [
  "Root/RootView.swift",
  "Root/Mac/MacShell.swift",
  "Root/RoutePageContent.swift",
  "Root/ConnectionToast.swift",
  "Thread/ThreadView.swift",
];

// The app's files, and the card UI it draws from `LifeUI/` (named from the app's folder).
const files = [
  ...new Glob("**/*.swift").scanSync(APP),
  ...[...new Glob("**/*.swift").scanSync(join(APP, "../LifeUI"))].map(
    (file) => `../LifeUI/${file}`
  ),
].sort();
const code = (file: string) =>
  readFileSync(join(APP, file), "utf-8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"));

test("a sheet, alert or overlay is recognised wherever it is written", () => {
  expect(PRESENTS.test("Text(a).sheet(isPresented: $isOpen) { Page() }")).toBe(
    true
  );
  expect(PRESENTS.test(".confirmationDialog (title, isPresented: $b) {}")).toBe(
    true
  );
  expect(LAYERS.test("Page().overlay { Badge() }")).toBe(true);
  expect(
    LAYERS.test(".overlayPreferenceValue(Key.self, alignment: .top) { a in")
  ).toBe(true);
  expect(PRESENTS.test("let sheetHeight = 3")).toBe(false);
});

const namedBlocksOf = (source: string, opener: RegExp) =>
  [...source.matchAll(opener)].map((found) => {
    const start = found.index + found[0].length;
    let depth = 1;
    let end = start;
    for (; end < source.length && depth > 0; end++) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}") depth--;
    }
    return { body: source.slice(start, end), name: found[1] ?? "" };
  });

/** The blocks `opener` starts, each whole: from its opening brace to the one that closes it. */
const blocksOf = (source: string, opener: RegExp) =>
  namedBlocksOf(source, opener).map((block) => block.body);

// The system finds no zoom source in either: the page grew from the middle of the screen, not out of the button
// (Life's top icons and the Pendant's gear, 23 Dec 2026). On the toolbar item itself it is found, and kept hidden while
// its page is up, with the Back or gear that takes the item's place (25 Dec 2026): `BarZoomSources` stands behind it.
test("no zoom source sits in a glass container or on or in a toolbar item", () => {
  const holders = /\bGlassEffectContainer\b(?:\([^{}]*\))?\s*\{/g;
  const source = /\.(?:pageZoomSource|matchedTransitionSource)\(/;
  const inBar = /\bToolbarItem\b(?:\([^{}]*\))?\s*\{/g;
  const onItem = (text: string) =>
    /\bToolbarItem\(/.test(text) && text.includes(".matchedTransitionSource(");
  const isInside = (text: string) =>
    [...blocksOf(text, holders), ...blocksOf(text, inBar)].some((block) =>
      source.test(block)
    );
  for (const bad of [
    "GlassEffectContainer(spacing: 4) { Row { Disc() }.pageZoomSource(id) }",
    "ToolbarItem(placement: .a) { Disc().pageZoomSource(id) }",
    "ToolbarItem(placement: .a) { Disc() }.matchedTransitionSource(id: id, in: zoom)",
  ]) {
    expect(isInside(bad) || onItem(bad)).toBe(true);
  }
  const good = "ToolbarItem(placement: .a) { Disc().zoomPlace(id) }";
  expect(isInside(good) || onItem(good)).toBe(false);
  expect(files.filter((file) => isInside(code(file).join("\n")))).toEqual([]);
  // By file, since an item may stand in a variable. `PageShell` alone has both: it defines `pageZoomSource`.
  expect(files.filter((file) => onItem(code(file).join("\n")))).toEqual([
    "DesignSystem/PageShell.swift",
  ]);
});

test("only OutsideThread presents anything over the thread", () => {
  const presenting = files.filter((file) =>
    code(file).some((line) => PRESENTS.test(line))
  );
  expect(presenting).toEqual([DOOR]);
});

/** Presentation modifiers used in `OutsideThread.swift`: every top-level modifier chained on `content` in `ModalLevel.body`, plus any call taking `isPresented:` or `item:`. */
function presentationModifiersOf(source: string): string[] {
  const found = new Set<string>();
  const modalBody = blocksOf(
    source,
    /private struct ModalLevel: ViewModifier \{/g
  )[0];
  const body =
    modalBody !== undefined
      ? blocksOf(modalBody, /func body\(content: Content\) -> some View \{/g)[0]
      : undefined;
  if (body !== undefined) {
    let depth = 0;
    for (const line of body.split("\n")) {
      if (depth === 0) {
        const m = /^\s*\.([a-z][A-Za-z0-9]*)\s*\(/.exec(line);
        if (m?.[1] !== undefined) {
          found.add(m[1]);
        }
      }
      for (const ch of line) {
        if (ch === "(" || ch === "{") depth += 1;
        else if (ch === ")" || ch === "}") depth -= 1;
      }
    }
  }
  for (const m of source.matchAll(
    /\.?\b([a-z][A-Za-z0-9]*)\s*\([^)]*\b(?:isPresented|item)\s*:/g
  )) {
    if (m[1] !== undefined) {
      found.add(m[1]);
    }
  }
  return [...found].sort();
}

test("every presentation modifier used in OutsideThread is matched by PRESENTS", () => {
  const used = presentationModifiersOf(code(DOOR).join("\n"));
  expect(used.length).toBeGreaterThan(0);
  const missed = used.filter((name) => !PRESENTS.test(`.${name}(`));
  expect(missed).toEqual([]);
  // Self-check: a new modifier in ModalLevel.body or taking isPresented:/item: is extracted.
  expect(
    presentationModifiersOf(
      "private struct ModalLevel: ViewModifier {\n  func body(content: Content) -> some View {\n    content\n      .quickLookPreview($url)\n  }\n}\nfunc x() { newModal(isPresented: $a) {} }"
    )
  ).toEqual(["newModal", "quickLookPreview"]);
});

const enumCasesOf = (body: string): string[] => {
  const cases: string[] = [];
  for (const m of body.matchAll(/^\s*(?:indirect\s+)?case\s+(.+)$/gm)) {
    const rest = m[1] ?? "";
    let depth = 0;
    let start = 0;
    for (let i = 0; i <= rest.length; i += 1) {
      const ch = rest[i];
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")" && depth > 0) {
        depth -= 1;
      } else if (i === rest.length || (ch === "," && depth === 0)) {
        const name = /^\s*([A-Za-z_]\w*)/.exec(rest.slice(start, i))?.[1];
        if (name !== undefined) {
          cases.push(name);
        }
        start = i + 1;
      }
    }
  }
  return cases;
};

const missingRouteCallersOf = (
  doorSource: string,
  routesSource: string,
  allCode: string
): { checkedNested: number; checkedTopLevel: number; missing: string[] } => {
  const enumBody =
    doorSource
      .split("enum OutsideThread {")[1]
      ?.split("struct Confirmation")[0] ?? "";
  const topLevel = enumCasesOf(enumBody);
  const missing: string[] = [];
  for (const name of topLevel) {
    if (
      !new RegExp(`\\.(?:open\\(|replace\\(with:)\\s*\\.${name}\\b`).test(
        allCode
      )
    ) {
      missing.push(`OutsideThread.${name}`);
    }
  }
  const wrapperByRoute = new Map(
    [
      ...enumBody.matchAll(
        /^\s*case\s+([A-Za-z_]\w*)\(\s*([A-Za-z_]\w*Route)\s*\)/gm
      ),
    ].map((m) => [m[2] ?? "", m[1] ?? ""] as const)
  );
  const routeEnums = namedBlocksOf(
    routesSource,
    /\benum\s+([A-Za-z_]\w*)(?:\s*:[^{]*)?\s*\{/g
  );
  const definedRoutes = new Set(routeEnums.map((r) => r.name));
  for (const routeName of wrapperByRoute.keys()) {
    if (!definedRoutes.has(routeName)) {
      missing.push(`${routeName} (missing from ${ROUTES})`);
    }
  }
  let checkedNested = 0;
  for (const { body, name: routeName } of routeEnums) {
    const wrapper = wrapperByRoute.get(routeName);
    if (wrapper === undefined) {
      missing.push(`${routeName} (unmapped in OutsideThread)`);
      continue;
    }
    const nestedCases = enumCasesOf(body);
    if (nestedCases.length === 0) {
      missing.push(`${routeName} (no cases)`);
      continue;
    }
    for (const subcase of nestedCases) {
      checkedNested += 1;
      if (
        !new RegExp(
          `\\.(?:open\\(|replace\\(with:)\\s*\\.${wrapper}\\(\\s*\\.${subcase}\\b`
        ).test(allCode)
      ) {
        missing.push(`OutsideThread.${wrapper}(.${subcase})`);
      }
    }
  }
  return { checkedNested, checkedTopLevel: topLevel.length, missing };
};

test("every OutsideThread case and grouped route case has a live caller", () => {
  const allCode = files.map((f) => code(f).join("\n")).join("\n");
  const result = missingRouteCallersOf(
    code(DOOR).join("\n"),
    code(ROUTES).join("\n"),
    allCode
  );
  expect(result.checkedTopLevel).toBeGreaterThan(0);
  expect(result.checkedNested).toBeGreaterThan(0);
  expect(result.missing).toEqual([]);
  // Self-check: catches a dead top-level case, a dead nested route case, and an unmapped route enum.
  expect(
    missingRouteCallersOf(
      "enum OutsideThread {\n  case settings(SettingsRoute)\n  case orphan\n  struct Confirmation {}\n}",
      "enum SettingsRoute {\n  case live\n  case dead\n}\nenum GhostRoute {\n  case unused\n}",
      "door.open(.settings(.live), zoom: .system)"
    ).missing
  ).toEqual([
    "OutsideThread.orphan",
    "OutsideThread.settings(.dead)",
    "GhostRoute (unmapped in OutsideThread)",
  ]);
});

test("the views holding the thread layer only its fixed frame", () => {
  const layered = HOLD_THE_THREAD.flatMap((file) =>
    code(file)
      .filter((line) => LAYERS.test(line))
      .map((line) => `${file}: ${line.trim()}`)
  );
  // The compact tabs (drawn once, in each tab's kept room), the toasts (the owner's exception, 17 Dec 2026),
  // the bar of a dictation for Life, drawn only while he is away from the thread (the owner, 1 Jan 2027),
  // and the ask field (on each pushed page, then on the thread).
  // ConnectionToast wraps the tabs to post its toast and draws none of its own.
  expect(layered).toEqual([
    "Root/RootView.swift: .overlay(alignment: .bottom) { CompactTabs() }",
    "Root/RootView.swift: .overlay(alignment: .top) { ToastHost(setupLine: visibleSetupLine(state: state)) }",
    "Root/RootView.swift: .overlay(alignment: .bottom) {",
    "Root/RootView.swift: .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { bottomBar() }",
    // The Mac's: the count on a sidebar tab.
    "Root/Mac/MacShell.swift: .overlay(alignment: .topTrailing) {",
  ]);
  const rootOverlayBodies = blocksOf(
    code("Root/RootView.swift").join("\n"),
    /\.overlay\(alignment: \.bottom\)\s*\{/g
  ).map((block) => block.slice(0, -1).trim());
  expect(rootOverlayBodies).toEqual([
    "CompactTabs()",
    "DictationBar(dictations: state.dictations, isAway: isAwayFromLife) { toThread() }",
  ]);
});

test("the system tab bar is RootView's alone, and the Messaging tab layers only its search field and the compact tabs", () => {
  const holders = files.filter((file) =>
    code(file).some((line) => TAB_VIEW.test(line))
  );
  expect(holders).toEqual(["Root/RootView.swift"]);
  // Life's compact tabs stand in for the system's bar: their room in each tab's own bottom bar (a tab view passes none
  // down), the bar itself drawn once over the tab view.
  // The gallery's sample of the slot places nothing in the app.
  expect(
    files.filter(
      (file) =>
        !file.startsWith("DesignSystem/Catalog/") &&
        code(file).some((line) => line.includes("CompactTabsSlot(layer:"))
    )
  ).toEqual([
    "Messaging/ChatPage.swift",
    "Messaging/MessagingTab.swift",
    "Root/RootView.swift",
    "Search/SearchTab.swift",
  ]);
  expect(
    code("Messaging/MessagingTab.swift")
      .filter((line) => LAYERS.test(line))
      .map((line) => line.trim())
  ).toEqual([
    // Its filters over the list's top (`clear-nav-glass`, the owner, 17 Dec 2026), and its search composer + compact tabs at the bottom (#5953).
    ".safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {",
    ".safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {",
    "destination.safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {",
  ]);
});

test("a chat page layers exactly its field (§10.5), its '3 new' pill (23 Nov pick), a lifted message (9 Dec ruling) and the review of a translation (23 Dec ruling)", () => {
  expect(
    code("Messaging/ChatPage.swift")
      .filter((line) => LAYERS.test(line))
      .map((line) => line.trim())
  ).toEqual([
    ".safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {",
    ".overlay { lifted }",
    ".overlay {",
    ".overlay(alignment: .bottom) { newPill }",
  ]);
});

test("the thread's notices are drawn only in the thread", () => {
  const users = files.filter((file) =>
    code(file).some((line) => NOTICES.test(line))
  );
  expect(users).toEqual(["Thread/ThreadView.swift"]);
});

test("every toast is drawn by the one host, which RootView places once (flow L6 sees Life out of reach and back)", () => {
  // The gallery's sample of the host places nothing in the app.
  const placed = (pattern: RegExp) =>
    files
      .filter((file) => !file.startsWith("DesignSystem/Catalog/"))
      .flatMap((file) =>
        code(file)
          .filter((line) => pattern.test(line))
          .map(() => file)
      );
  expect(placed(TOAST_HOST)).toEqual(["Root/RootView.swift"]);
  expect(placed(TOAST_VIEW)).toEqual(["Toasts/ToastHost.swift"]);
});

/** The direct children of the block opened by the first line equal to `start` after the line equal to `after`. */
const children = (file: string, after: string, start: string) => {
  const lines = code(file);
  const from = lines.findIndex(
    (line, i) =>
      line.trim() === start && lines.slice(0, i).some((l) => l.trim() === after)
  );
  const found: string[] = [];
  let depth = 0;
  for (const line of lines.slice(from)) {
    const text = line.trim();
    if (depth === 1 && text && !NOT_A_CHILD.test(text)) {
      found.push(text);
    }
    depth +=
      (line.match(OPENS) ?? []).length - (line.match(CLOSES) ?? []).length;
    if (depth === 0) {
      break;
    }
  }
  return found;
};

test("the thread is only turns: its scroll content draws the turn list, pending wake, empty state, the interview he asked for from Settings and notices, nothing beside them", () => {
  const thread = "Thread/ThreadView.swift";
  expect(
    children(
      thread,
      "var body: some View {",
      'VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {'
    )
  ).toEqual([
    "if thread.hasEarlier {",
    "if timeline.lines.isEmpty { empty }",
    "ForEach(Array(lines.enumerated())[first...], id: \\.element.turnID) { index, item in",
    "if !thread.queuedAsks.isEmpty {",
    "if !lines.isEmpty, asksInterview(isThreadEmpty: false) { interview }",
    "Notices()",
  ]);
  expect(code(thread).join("\n")).not.toContain("openingRows");
});

test("setup interview visibility belongs to its current question, not Later", () => {
  const setup = code("Thread/ThreadView.swift").join("\n");
  expect(setup).toMatch(INTERVIEW_VISIBILITY);
  expect(setup.match(/\.onScrollVisibilityChange/g)).toHaveLength(1);
});

test("navigating to another voice cannot leave the field naming the previous one", () => {
  const voices = code("Items/VoicesFullScreenContent.swift").join("\n");
  expect(voices).toContain(
    ".onChange(of: current?.ref) { previous, ref in\n            if let previous, cards.naming == previous { cards.naming = nil }"
  );
});

const MANUAL_REPLACE =
  /door\.closeAll\(animated:\s*false\)\s*\n\s*door\.open\([^)\n]*(?:\n[^)\n]*)?animated:\s*false/;

test("external deep links close open modals before opening the target (deep-link-behind-modal)", () => {
  const root = code("Root/RootView.swift").join("\n");
  expect(root).toContain(
    "open(ref, origin: origin, client: client, kind: kind, replaceAll: true)"
  );
  expect(root).toContain(
    "if replaceAll { state.door.replace(with: destination) }"
  );
  expect(root).not.toMatch(MANUAL_REPLACE);
  const door = code("Root/OutsideThread.swift").join("\n");
  expect(door).toContain(
    "func replace(with what: OutsideThread) {\n        if replaceSettingsOnPlatform(with: what) { return }\n        replaceRaw(with: what)\n    }\n\n    func replaceRaw(with what: OutsideThread) {\n        animate(false) { pages.replace(with: what) }\n    }"
  );
  // Every modal, the target tab's pages (Life's for a modal target) and any page still landing close, a pushed target's tab is selected and kept
  // as the launch tab's target (a modal has no tab), then it opens.
  const pages = readFileSync(
    join(APP, "../Kit/Sources/LifeNavigation/Navigation/TabbedPages.swift"),
    "utf-8"
  );
  expect(pages).toContain(
    "public func replace(with what: Page) {\n        let tab = what.isPushed ? what.tab ?? .life : .life\n        closeForReplacement(in: tab)\n        if what.isPushed { selectedTab = tab; linkedTab = tab }\n        open(what)\n    }"
  );
  expect(pages).toContain(
    "private func closeForReplacement(in tab: AppTab) {\n        close(shown.filter { !$0.what.isPushed || $0.tab == tab || $0.what.isLanding })\n    }"
  );
});

// Navigation goes through the door: pages are route values pushed on the door's two tab stacks (`RootView`'s Life,
// `MessagingTab`'s), never a link holding its own destination. A sheet keeps its own stack only where listed, each
// with its reason.
const STACKS: Record<string, string> = {
  "DesignSystem/Sheets.swift":
    "sheetStack(): a sheet's own bar and Close (Pendant, Edited versions)",
  "Messaging/MessagingTab.swift":
    "the Messaging tab's stack, on the door's messagingPath",
  "Root/RootView.swift": "the Life tab's stack, on the door's lifePath",
};
const CATALOG = "DesignSystem/Catalog/"; // debug only
const CLOSURE_LINK = /\bNavigationLink\s*(\{|\(\s*destination:)/;
const STACK = /\bNavigationStack\s*[({]/;
const MODEL_PATH =
  /NavigationStack\(path: Binding\(get: \{ door\.(settingsPath|forwardPath) \}, set: \{ door\.\1 = \$0 \}\)\)/;

function navigationOutsideTheDoor(file: string, lines: string[]): string[] {
  if (file.startsWith(CATALOG)) {
    return [];
  }
  return lines.flatMap((line) => [
    ...(CLOSURE_LINK.test(line)
      ? [`${file}: a link holding its destination`]
      : []),
    ...(STACK.test(line) && !(file in STACKS) && !MODEL_PATH.test(line)
      ? [`${file}: its own NavigationStack`]
      : []),
  ]);
}

test("pages are route values: no closure NavigationLink, no NavigationStack outside the door's", () => {
  expect(
    files.flatMap((file) => navigationOutsideTheDoor(file, code(file)))
  ).toEqual([]);
});

test("the navigation scan refuses a closure link and a stack of its own", () => {
  expect(
    navigationOutsideTheDoor("Settings/DiagnosticsView.swift", [
      "    NavigationLink {",
      "    NavigationLink(destination: CaptureDump()) {",
      "    NavigationLink(value: SettingsPath.captureDump) {",
    ])
  ).toEqual([
    "Settings/DiagnosticsView.swift: a link holding its destination",
    "Settings/DiagnosticsView.swift: a link holding its destination",
  ]);
  expect(
    navigationOutsideTheDoor("Pendant/PendantView.swift", [
      "        NavigationStack {",
    ])
  ).toEqual(["Pendant/PendantView.swift: its own NavigationStack"]);
  expect(
    navigationOutsideTheDoor(`${CATALOG}CatalogGallery.swift`, [
      "NavigationStack {",
    ])
  ).toEqual([]);
});

test("modal navigation uses the model path, never a local path with a familiar name", () => {
  expect(
    MODEL_PATH.test(
      "NavigationStack(path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 }))"
    )
  ).toBe(true);
  expect(MODEL_PATH.test("NavigationStack(path: $settingsPath)")).toBe(false);
});

// TabbedPagesTests covers resuming a pending link from the root and leaving it from a subpage.
test("both Settings entry points open the sheet that isReconnect recognizes", () => {
  const route = ".settings(.reachComputer)";
  for (const page of [
    "Settings/Areas/General/SettingsAlertCard.swift",
    "Settings/Areas/ComputerPage.swift",
  ]) {
    expect(code(page).join("\n")).toContain(`open(${route}`);
  }
  const transition = code("Root/OutsideThreadTransition.swift").join("\n");
  const [reconnect] = blocksOf(transition, /var isReconnect: Bool\s*\{/g);
  expect(reconnect).toContain(route);
});
