// The designs app's map: the README's tabs and entries, the files it serves, and how it opens (in a browser, or from
// the home screen).
import files from "virtual:design-files";
import readme from "../../../docs/design/README.md?raw";
import { filesIn, pathsOf, type Tab, tabsOf } from "./catalog";

/** The current brief is the skill itself, served as one exact file, never the rest of .claude. */
export const BRIEF = "../../.claude/skills/life-design/SKILL.md";
const PATHS = [...pathsOf(files), BRIEF];
export const servedFilesIn = (folder: string) => filesIn(PATHS, folder);
export const TABS: Tab[] = tabsOf(readme);
/** Every README entry and the design system's pages, which the app draws itself. */
export const ENTRIES = [
  ...TABS.flatMap((t) => t.entries),
  { about: "", path: "brand", title: "Brand" },
  { about: "", path: "glow", title: "Glow" },
  { about: "", path: "components", title: "Components" },
];
export const entriesOf = (tab: string) =>
  TABS.find((t) => t.title === tab)?.entries ?? [];
/** App v4: the Prototype tab's first entry. The home-screen app opens on it. */
export const [PROTOTYPE] = entriesOf("Prototype");

export const hrefOf = (route: string) => `#/${route}`;

/** Opened from the home screen (or `?standalone`, to try it in a browser). */
export const STANDALONE =
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true ||
  new URLSearchParams(location.search).has("standalone");
