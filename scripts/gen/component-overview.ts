// The Components page and its coverage checks read the same working-tree sources.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import openRequests from "../../fixtures/design/read_pending_owner_requests.json" with { type: "json" };

interface ControlException {
  detail: string;
  file: string;
  rule: string;
  view: string;
}

export const SYSTEM = "docs/design/system";
const IOS = "apps/ios";
export const APP = `${IOS}/Life`;
/** The card UI the app and the expanded notification share; the design library mirrors it as `LifeUI/`. */
export const LIFE_UI = `${IOS}/LifeUI`;
/** A Swift file as the design library names its folder: under the app (`DesignSystem/…`), or `LifeUI/…`. */
const swiftPath = (file: string) =>
  file.slice((file.startsWith(`${APP}/`) ? APP : IOS).length + 1);
const read = (path: string) => readFileSync(join(LIFE_CODE_DIR, path), "utf8");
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
export const notInAppV4: Record<string, string> = {
  CatalogGallery: "the component gallery is a Debug tool opened from Settings",
};

const ControlExceptionSchema = z.object({
  detail: z.string(),
  file: z.string(),
  rule: z.string(),
  view: z.string(),
});

export function readComponentOverview() {
  const controlExceptions: ControlException[] =
    ControlExceptionSchema.array().parse(
      JSON.parse(read("docs/design/control-exceptions.json"))
    );

  const designs = repoFiles(LIFE_CODE_DIR, [SYSTEM], [".js"]).filter((path) =>
    COMPONENT.test(basename(path))
  );
  const views = repoFiles(LIFE_CODE_DIR, [APP, LIFE_UI], [".swift"]).flatMap(
    (file) => {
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
    }
  );
  const openSection =
    read("docs/design/2026-11-30-library-vs-app.md").split(
      "## Open differences"
    )[1] ?? "";
  const differences = [...openSection.matchAll(OPEN)];
  const exceptionsOf = (name: string, file: string) =>
    controlExceptions
      .filter((e) => e.view === name && e.file === file)
      .map((e) => `${e.rule} · ${e.detail}`);

  const card = openRequests.requestsForOwner.find((c) => c.draft);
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
