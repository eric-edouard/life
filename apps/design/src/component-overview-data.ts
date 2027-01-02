// The Components page and its coverage checks read the same working-tree sources, with no server or scripts/ imports.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

interface ControlException {
  detail: string;
  file: string;
  rule: string;
  view: string;
}

const REPO = join(import.meta.dirname, "../../..");
const SYSTEM = "docs/design/system";
const IOS = "apps/ios";
export const APP = `${IOS}/Life`;
/** The card UI the app and the expanded notification share; the design library mirrors it as `LifeUI/`. */
export const LIFE_UI = `${IOS}/LifeUI`;
/** A Swift file as the design library names its folder: under the app (`DesignSystem/…`), or `LifeUI/…`. */
const swiftPath = (file: string) =>
  file.slice((file.startsWith(`${APP}/`) ? APP : IOS).length + 1);
const read = (path: string) => readFileSync(join(REPO, path), "utf8");
const repoFiles = (dirs: string[], ends: string[]) =>
  execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...dirs,
    ],
    { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
    .split("\0")
    .filter(
      (file) =>
        ends.some((end) => file.endsWith(end)) &&
        statSync(join(REPO, file), { throwIfNoEntry: false })?.isFile() === true
    );

const COMPONENT = /^[A-Z]/;
const APP_VIEW =
  /^(?:public )?struct\s+([A-Z]\w*)(?:<[^>]*>)?\s*:[^{]*\b(?:View|ToolbarContent)\b/gm;
const launchHosts: Record<string, string> = {
  "Blocks/ComponentLinkView.swift": "ComponentLinkView",
  "DesignSystem/Catalog/Catalog.swift": "CatalogView",
};
const COMMENT = /^(?:\/\/[^\n]*\n)+/;
const COMMENT_MARK = /^\/\/ ?/gm;
const RENDER = /export function render\(([^)]*)\)/;
const SPACE = /\s+/g;
const INIT = /^ {4}(?:public )?init\??\(([^\n]*)\) \{/m;
const END_OF_VIEW = /^}/m;
const FIELD = /^ {4}(?:@Binding )?(?:public )?(?:var|let) (\w+)([^\n]*)/gm;
const OPEN = /^- ([A-Z]\w+) · (.+)$/gm;

/** Components the approved design does not call: each with the reason, so a new one cannot slip in unexamined. */
const notInAppV4: Record<string, string> = {
  CatalogGallery: "the component gallery is a Debug tool opened from Settings",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseControlExceptions = (raw: unknown): ControlException[] => {
  if (!Array.isArray(raw)) {
    throw new TypeError("Expected control-exceptions.json array");
  }
  return raw.map((item: unknown): ControlException => {
    if (
      !(
        isRecord(item) &&
        typeof item.detail === "string" &&
        typeof item.file === "string" &&
        typeof item.rule === "string" &&
        typeof item.view === "string"
      )
    ) {
      throw new TypeError("Invalid control-exceptions.json entry");
    }
    return {
      detail: item.detail,
      file: item.file,
      rule: item.rule,
      view: item.view,
    };
  });
};

const readSampleCard = (): Record<string, unknown> | undefined => {
  const parsed: unknown = JSON.parse(
    read("fixtures/design/read_pending_owner_requests.json")
  );
  if (!(isRecord(parsed) && Array.isArray(parsed.requestsForOwner))) {
    return undefined;
  }
  return parsed.requestsForOwner.find(
    (entry: unknown): entry is Record<string, unknown> =>
      isRecord(entry) && Boolean(entry.draft)
  );
};

export function readComponentOverview() {
  const controlExceptions = parseControlExceptions(
    JSON.parse(read("docs/design/control-exceptions.json"))
  );

  const designs = repoFiles([SYSTEM], [".js"]).filter((path) =>
    COMPONENT.test(basename(path))
  );
  const views = repoFiles([APP, LIFE_UI], [".swift"]).flatMap((file) => {
    const source = read(file).replaceAll(
      /^#if [^\n]+\n[\s\S]*?^#endif/gm,
      (block) => block.replaceAll(/^ {4}/gm, "")
    );
    return [...source.matchAll(APP_VIEW)]
      .filter((match) => launchHosts[swiftPath(file)] !== match[1])
      .map((match) => ({
        file,
        name: match[1] ?? "",
        source:
          source
            .slice(match.index + match[0].length)
            .split(END_OF_VIEW, 1)[0] ?? "",
      }));
  });
  const openSection =
    read("docs/design/2026-11-30-library-vs-app.md").split(
      "## Open differences"
    )[1] ?? "";
  const differences = [...openSection.matchAll(OPEN)];
  const exceptionsOf = (name: string, file: string) =>
    controlExceptions
      .filter((e) => e.view === name && e.file === file)
      .map((e) => `${e.rule} · ${e.detail}`);

  const card = readSampleCard();
  const samples: Record<string, unknown> = {
    CardNotification: card,
    DraftView: card?.draft,
  };
  const components = designs
    .map((design) => {
      const name = basename(design, ".js");
      const js = read(design);
      const view = views.find((v) => v.name === name);
      const [about, props] = (COMMENT.exec(js)?.[0] ?? "")
        .replace(COMMENT_MARK, "")
        .trim()
        .split("Props:");
      const signature = RENDER.exec(js)?.[1]?.replace(SPACE, " ").trim();
      const initializer = view && INIT.exec(view.source)?.[1];
      const fields = [...(view?.source ?? "").matchAll(FIELD)]
        .filter(
          (match) => (match[2] ?? "").split("=")[0]?.includes("{") !== true
        )
        .map(([line]) => line.trim());
      return {
        about: about?.trim(),
        design,
        designInputs: [signature, props?.trim()].filter(Boolean).join("\n"),
        example: samples[name],
        exceptions: [
          ...differences.filter(([, n]) => n === name).map((m) => m[2] ?? ""),
          ...exceptionsOf(name, view?.file ?? design),
          ...(notInAppV4[name] !== undefined && notInAppV4[name] !== ""
            ? [`App v4: ${notInAppV4[name]}`]
            : []),
        ],
        name,
        swift: view?.file ?? null,
        swiftInputs: initializer ?? fields.join("\n"),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const designed = new Set(
    components.flatMap((c) =>
      c.swift !== null && c.swift !== "" ? [c.name] : []
    )
  );
  const undesigned = views
    .filter((v) => !designed.has(v.name))
    .map(({ name, file }) => ({
      exceptions: exceptionsOf(name, file),
      file: swiftPath(file),
      name,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const helpers = controlExceptions.filter(
    (e) => !views.some((v) => v.file === e.file && v.name === e.view)
  );
  return { components, helpers, undesigned };
}

export type ComponentOverviewData = ReturnType<typeof readComponentOverview>;
