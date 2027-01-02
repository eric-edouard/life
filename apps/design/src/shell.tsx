import type { TouchEvent } from "react";
import { createElement, useEffect, useRef, useState } from "react";
// The designs app's frame: the list of its six sections beside the page (a drawer on a phone, a sheet on the home-screen
// app), and the page the hash names. Its hash URLs: `#/` Home, `#/<path>` a design under
// docs/design, `#/brand` and `#/components` the design system, `#/sync`, and `#/in-code/<group>[/<kind>]`.
import pages from "virtual:shown-kinds";

import type { Entry } from "./catalog";
import { agoOf, dateLabelOf, latestOf, seenAfter, unseenOf } from "./catalog";
import { Brand } from "./pages/brand";
import { Home } from "./pages/home";
import { InCode } from "./pages/in-code";
import { Library } from "./pages/library";
import type { Stamps } from "./pages/parts";
import { slugOf, useStamps } from "./pages/parts";
import { Sync } from "./pages/sync";
import { AppScreen, Viewer } from "./pages/viewer";
import { dragOf, isClosingDrag } from "./sheet";
import {
  ENTRIES,
  entriesOf,
  hrefOf,
  PROTOTYPE,
  STANDALONE,
  servedFilesIn,
  TABS,
} from "./site";

/** The pages the app draws itself, by route. */
const OWN_PAGES: Record<string, () => React.ReactNode> = {
  brand: Brand,
  components: Library,
};
const GROUPS = [...new Set(pages.map((p) => p.group))];
/** The README tabs each section shows; a tab not named here gets a section of its own, after them. */
const SHOWN_TABS = {
  design: ["Start here", "Prototype"],
  proposals: "Proposals",
  sync: "Parity",
};
interface Section {
  entries: Entry[];
  /** Its own page, when its heading opens one. */
  page?: string;
  title: string;
}
const SECTIONS: Section[] = [
  { entries: [], page: "", title: "Home" },
  {
    entries: SHOWN_TABS.design.flatMap(entriesOf),
    title: "The app's design",
  },
  {
    entries: GROUPS.map((g) => ({
      about: "",
      path: `in-code/${slugOf(g)}`,
      title: g,
    })),
    title: "In code",
  },
  { entries: entriesOf(SHOWN_TABS.sync), page: "sync", title: "Sync" },
  {
    entries: ENTRIES.filter((e) => e.path in OWN_PAGES),
    page: "brand",
    title: "Design system",
  },
  { entries: entriesOf(SHOWN_TABS.proposals), title: "Proposals" },
  ...TABS.filter(
    (t) =>
      !(
        [...SHOWN_TABS.design, SHOWN_TABS.sync, SHOWN_TABS.proposals].includes(
          t.title
        ) || t.entries.length === 0
      )
  ),
];

const HASH = /^#\/?/;
/** The home-screen app opens on the prototype, as the app would. */
if (STANDALONE) {
  document.documentElement.classList.add("standalone");
  if (!location.hash && PROTOTYPE) {
    location.hash = hrefOf(PROTOTYPE.path);
  }
}
const readRoute = () => decodeURIComponent(location.hash.replace(HASH, ""));
const useRoute = () => {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => {
      setRoute(readRoute());
      window.scrollTo(0, 0);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
};

type Latest = ReturnType<typeof latestOf>;

/** A name in the list, with a dot when it changed since the viewer last opened it. */
const Named = ({ isUnseen, title }: { isUnseen: boolean; title: string }) => (
  <span className="flex min-w-0 items-center gap-1.5">
    <span className="truncate">{title}</span>
    {isUnseen ? (
      <span className="bg-ai size-1.5 flex-none rounded-full">
        <span className="sr-only">changed since you opened it</span>
      </span>
    ) : null}
  </span>
);

const EMPTY_LATEST: Latest = [];
const EMPTY_SCENES: HTMLButtonElement[] = [];

const linkClass = (isHere: boolean) =>
  `rounded-control px-2.5 py-1.5 text-fg no-underline hover:bg-wash ${isHere ? "bg-tint" : ""}`;

function Sidebar({
  latest = EMPTY_LATEST,
  onPick,
  route,
  scenes = EMPTY_SCENES,
  unseen,
}: {
  latest?: Latest;
  onPick: () => void;
  route: string;
  scenes?: HTMLButtonElement[];
  unseen: Set<string>;
}) {
  const [query, setQuery] = useState("");
  const matches = (e: Entry) =>
    `${e.title} ${e.about}`.toLowerCase().includes(query.toLowerCase());
  const isHere = (path: string) =>
    route === path || (path.startsWith("in-code/") && route.startsWith(path));
  return (
    <nav className="flex h-full flex-col gap-5 overflow-y-auto px-3 pt-4 pb-10">
      <input
        aria-label="Find a design"
        className="rounded-control bg-card text-fg text-row-line placeholder:text-faint focus-visible:outline-ai px-3 py-2 outline-none focus-visible:outline-2"
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find"
        type="search"
        value={query}
      />
      {scenes.length > 0 && !query ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-heading text-muted m-0 px-2.5 font-semibold">
            Scenes
          </h2>
          <div
            className="-mx-3 flex snap-x snap-mandatory scroll-px-3 gap-1.5 overflow-x-auto overscroll-x-contain px-3 [scrollbar-width:none]"
            data-scenes
          >
            {scenes.map((scene, i) => (
              <button
                aria-pressed={scene.getAttribute("aria-pressed") === "true"}
                className="bg-tint text-fg text-meta aria-pressed:bg-fg aria-pressed:text-on min-h-9 flex-none snap-start rounded-full px-3.5 whitespace-nowrap"
                key={i}
                onClick={() => {
                  scene.click();
                  onPick();
                }}
                type="button"
              >
                {scene.textContent}
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {latest.length > 0 && !query ? (
        <section className="flex flex-col gap-0.5">
          <h2 className="text-heading text-muted m-0 px-2.5 py-1.5 font-semibold">
            Latest changes
          </h2>
          {latest.map(({ at, entry }) => (
            <a
              aria-current={route === entry.path ? "page" : undefined}
              className={`flex flex-col ${linkClass(route === entry.path)}`}
              href={hrefOf(entry.path)}
              key={entry.path}
              onClick={onPick}
            >
              <span className="text-row-line truncate">{entry.title}</span>
              <span className="text-faint text-meta">{agoOf(at)}</span>
            </a>
          ))}
        </section>
      ) : null}
      {SECTIONS.map((section) => {
        const shown = query ? section.entries.filter(matches) : section.entries;
        const isSectionUnseen = section.entries.some((e) => unseen.has(e.path));
        if (query && shown.length === 0) {
          return null;
        }
        const named = (
          <Named isUnseen={isSectionUnseen} title={section.title} />
        );
        return (
          <section className="flex flex-col gap-0.5" key={section.title}>
            {section.page === undefined ? (
              <h2 className="text-heading text-muted m-0 px-2.5 py-1.5 font-semibold">
                {named}
              </h2>
            ) : (
              <a
                aria-current={route === section.page ? "page" : undefined}
                className={`text-title font-semibold ${linkClass(route === section.page)}`}
                href={hrefOf(section.page)}
                onClick={onPick}
              >
                {named}
              </a>
            )}
            {shown.map((e) => (
              <a
                aria-current={isHere(e.path) ? "page" : undefined}
                className={`ml-2.5 flex flex-col ${linkClass(isHere(e.path))}`}
                href={hrefOf(e.path)}
                key={e.path}
                onClick={onPick}
              >
                <span className="text-row-line flex items-baseline justify-between gap-2">
                  <Named isUnseen={unseen.has(e.path)} title={e.title} />
                  {e.stands !== undefined && e.stands !== "" ? (
                    <span className="bg-tint text-faint text-meta shrink-0 rounded-full px-2">
                      {e.stands}
                    </span>
                  ) : null}
                </span>
                {e.date !== undefined && e.date !== "" ? (
                  <span className="text-faint text-meta">
                    {dateLabelOf(e.date)}
                  </span>
                ) : null}
              </a>
            ))}
          </section>
        );
      })}
    </nav>
  );
}

/** The page for a route: Home, one the app draws itself, an In code page, else a design file. On the home-screen app a
 *  design page is the whole screen, anything else scrolls in its own box clear of the status bar and home indicator. */
function Page({
  onScenes,
  route,
}: {
  onScenes: (scenes: HTMLButtonElement[]) => void;
  route: string;
}) {
  if (
    STANDALONE &&
    route.endsWith(".html") &&
    servedFilesIn(route).length > 0
  ) {
    return <AppScreen onScenes={onScenes} path={route} />;
  }
  const [first, group, kind] = route.split("/");
  let page: React.ReactNode;
  if (route === "") {
    page = <Home />;
  } else if (first === "sync") {
    page = <Sync status={group} />;
  } else if (OWN_PAGES[route]) {
    page = createElement(OWN_PAGES[route]);
  } else if (first === "in-code") {
    page = <InCode group={group ?? ""} kind={kind} />;
  } else {
    page = <Viewer path={route} />;
  }
  return STANDALONE ? (
    <div className="fixed inset-0 overflow-y-auto overscroll-contain px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-[calc(env(safe-area-inset-bottom)+5rem)]">
      {page}
    </div>
  ) : (
    page
  );
}

const LIST_KEY = "design.list";
const WIDE = "(min-width: 64rem)";

const readList = () => {
  try {
    return localStorage.getItem(LIST_KEY) !== "hidden";
  } catch {
    return true;
  }
};

/** Opens the list: a round button; on the home-screen app it floats low on the right, in reach of the thumb, above the
 *  design's field and home indicator. */
function MenuButton({
  isOpen,
  onClick,
}: {
  isOpen: boolean;
  onClick: () => void;
}) {
  return (
    <button
      aria-expanded={isOpen}
      aria-label="Designs"
      className={`bg-glass text-fg fixed z-30 grid place-items-center rounded-full backdrop-blur ${STANDALONE ? "right-[max(env(safe-area-inset-right),0.5rem)] bottom-[calc(env(safe-area-inset-bottom)+7.5rem)] size-11 opacity-70" : "top-3 left-3 size-9"}`}
      onClick={onClick}
      type="button"
    >
      <svg
        aria-hidden="true"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.5"
        viewBox="0 0 16 16"
      >
        <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      </svg>
    </button>
  );
}

/** The list's look: on the home-screen app a sheet from the bottom, swiped down to close; else a drawer from the left
 *  (beside the page on a wide screen when shown). Same list, same motion. */
const asideOf = (open: boolean, shown: boolean) => {
  if (STANDALONE) {
    return `inset-x-0 bottom-0 top-[calc(max(env(safe-area-inset-top),1rem)+1.5rem)] rounded-t-panel pt-2 pb-[env(safe-area-inset-bottom)] ${open ? "translate-y-0" : "translate-y-full"}`;
  }
  return `inset-y-0 left-0 w-[min(20rem,86vw)] pt-12 lg:sticky lg:top-0 lg:h-dvh lg:w-auto lg:bg-bg ${open ? "translate-x-0" : "-translate-x-full"} ${shown ? "lg:translate-x-0" : "lg:hidden"}`;
};

/** On the home-screen app, a swipe down on the sheet drags it and, far enough, closes it: only from a list at its
 *  top, never from the sideways row of scenes. */
const useSwipeDown = (close: () => void) => {
  const from = useRef<number | null>(null);
  const drag = useRef(0);
  if (!STANDALONE) {
    return {};
  }
  return {
    onTouchEnd: (e: TouchEvent<HTMLElement>) => {
      e.currentTarget.style.translate = "";
      e.currentTarget.style.transition = "";
      from.current = null;
      if (isClosingDrag(drag.current)) {
        close();
      }
    },
    onTouchMove: (e: TouchEvent<HTMLElement>) => {
      const y = e.touches[0]?.clientY;
      if (from.current === null || y === undefined) {
        return;
      }
      drag.current = dragOf(from.current, y);
      e.currentTarget.style.translate = `0 ${drag.current}px`;
    },
    onTouchStart: (e: TouchEvent<HTMLElement>) => {
      const isAtTop =
        (e.currentTarget.querySelector("nav")?.scrollTop ?? 0) === 0;
      const isOnScenes =
        e.target instanceof Element &&
        e.target.closest("[data-scenes]") !== null;
      from.current =
        isAtTop && !isOnScenes ? (e.touches[0]?.clientY ?? null) : null;
      drag.current = 0;
      e.currentTarget.style.transition = "none";
    },
  };
};

const SEEN_KEY = "design.seen";
const isSeenMap = (value: unknown): value is Record<string, number> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((v) => typeof v === "number");

const readSeen = (): Record<string, number> | null => {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(SEEN_KEY) ?? "null"
    );
    return isSeenMap(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** The entries changed since this viewer last opened them; opening a page records it (`seenAfter`). */
const useUnseen = (route: string, stamps: Stamps) => {
  const [seen, setSeen] = useState(readSeen);
  const next = seenAfter(seen, ENTRIES, stamps, route);
  if (next !== null) {
    setSeen(next);
  }
  useEffect(() => {
    if (seen === null) {
      return;
    }
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    } catch {
      // Storage refused: what was seen lasts this visit only.
    }
  }, [seen]);
  const current = next ?? seen;
  return current ? unseenOf(ENTRIES, stamps, current) : new Set<string>();
};

export function App() {
  const route = useRoute();
  // A phone or a narrow window: the list is a drawer over the page. The home-screen app opens on it.
  const [drawer, setDrawer] = useState(STANDALONE);
  // A wide screen: the list beside the page, or hidden so the design takes the whole width; remembered per device.
  const [list, setList] = useState(readList);
  // From the home screen every design is the whole screen, the list a sheet under a floating button.
  const shown = list && !STANDALONE;
  const swipe = useSwipeDown(() => setDrawer(false));
  const stamps = useStamps(`${route} ${drawer}`);
  const unseen = useUnseen(route, stamps);
  // The open design's scene buttons: set when it loads, emptied when it closes.
  const [scenes, setScenes] = useState<HTMLButtonElement[]>([]);
  const toggle = () => {
    if (STANDALONE || !matchMedia(WIDE).matches) {
      setDrawer(!drawer);
      return;
    }
    setList(!list);
    try {
      localStorage.setItem(LIST_KEY, list ? "hidden" : "shown");
    } catch {
      // Storage refused: the choice lasts this visit only.
    }
  };
  return (
    <div
      className={`min-h-dvh lg:grid ${shown ? "lg:grid-cols-[16rem_1fr]" : "lg:grid-cols-[1fr]"}`}
    >
      <MenuButton isOpen={drawer || shown} onClick={toggle} />
      <aside
        className={`bg-sheet fixed z-20 flex flex-col transition-transform duration-200 ${asideOf(drawer, shown)}`}
        {...swipe}
      >
        {STANDALONE ? (
          <span className="bg-glass mx-auto h-1 w-9 flex-none rounded-full" />
        ) : null}
        <div className="min-h-0 flex-1">
          <Sidebar
            latest={STANDALONE ? latestOf(ENTRIES, stamps) : []}
            onPick={() => setDrawer(false)}
            route={route}
            scenes={scenes}
            unseen={unseen}
          />
        </div>
      </aside>
      {drawer ? (
        <button
          aria-label="Close the list"
          className={`bg-bg/60 fixed inset-0 z-10 ${shown ? "lg:hidden" : ""}`}
          onClick={() => setDrawer(false)}
          type="button"
        />
      ) : null}
      <main
        className={`min-w-0 px-3 pt-14 pb-3 sm:px-4 lg:pt-3 lg:pr-3 ${shown ? "lg:pl-2" : "lg:pl-16"}`}
      >
        <Page onScenes={setScenes} route={route} />
      </main>
    </div>
  );
}
