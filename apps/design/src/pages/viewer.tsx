// A design file in the designs app: a page live (scaled to fit), a note in Markdown, a folder of pages and pictures; on
// the home-screen app a page alone, full screen, as the app would be.
import { marked } from "marked";
import { useEffect, useRef, useState } from "react";

import type { Entry } from "../catalog";
import { dateLabelOf, dateOf, pathOf, SHOWN, urlOf } from "../catalog";
import { ENTRIES, hrefOf, servedFilesIn } from "../site";
import { LocalDesignFrame } from "./parts";

const SOURCE = "https://github.com/eric-edouard/life/blob/main/";
const MEDIA = /\.(png|jpe?g|gif|svg|mp4|webm)$/;
const VIDEO = /\.(mp4|webm)$/;
/** The width a design page is laid out for. Narrower than this (an unfolded Duo, a tablet, a small window) it is
 *  scaled down whole, so its frame and its controls both show; at phone width it gets its own small layout instead. */
const DESIGN_WIDTH = 1180;
const PHONE_WIDTH = 600;
/** The screen's height less the page padding (and on a phone, the menu button's row). */
const FULL_HEIGHT = "h-[calc(100dvh-4.25rem)] lg:h-[calc(100dvh-1.75rem)]";

/** On the home-screen app a page drawing one phone (`.ph`: App v4's, the turn by turn shell's) becomes the screen: the
 *  phone fills it edge to edge with no frame, its drawn status bar and home indicator give way to the real ones, its side
 *  panel and hint go, and the page never scrolls. The pages' own phone-width rules lose to their `!important` padding. */
const SCREEN_CSS = `html,body{height:100%;overflow:hidden;overscroll-behavior:none;background:var(--bg)}
main,.shell{display:block!important;padding:0!important;min-height:0!important}
.fitbox,.fit{width:100vw!important;height:100dvh!important}
.ph{transform:none!important;width:100vw!important;height:100dvh!important;--r:0px!important}
.sb,.sbar,.home,.side,.hint{display:none!important}`;

/** Whether a loaded page draws one phone, made the screen if so. */
const fillScreen = (frame: HTMLIFrameElement) => {
  const page = frame.contentDocument;
  if (page?.querySelectorAll(".ph").length !== 1) {
    return false;
  }
  const style = page.createElement("style");
  style.textContent = SCREEN_CSS;
  page.head.append(style);
  return true;
};

/** A design page, live. Below its layout width (and above a phone's) it is scaled down whole to fit the box. */
function Frame({
  app = false,
  onScenes,
  path,
}: {
  app?: boolean;
  onScenes?: (scenes: HTMLButtonElement[]) => void;
  path: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ height: 0, width: 0 });
  // A page that is one phone fills the screen; any other keeps clear of the status bar and home indicator.
  const [filled, setFilled] = useState(false);
  useEffect(() => {
    const el = frame.current;
    if (!(app && el)) {
      return undefined;
    }
    // A full-screen page's side panel is hidden: its scene buttons are run from the list instead.
    const on = () => {
      const isFilled = fillScreen(el);
      setFilled(isFilled);
      onScenes?.(
        isFilled
          ? [
              ...(el.contentDocument?.querySelectorAll<HTMLButtonElement>(
                ".side button"
              ) ?? []),
            ]
          : []
      );
    };
    el.addEventListener("load", on);
    return () => {
      el.removeEventListener("load", on);
      onScenes?.([]);
    };
  }, [app, onScenes]);
  useEffect(() => {
    const el = box.current;
    if (!el) {
      return undefined;
    }
    const watch = new ResizeObserver(([entry]) => {
      if (entry) {
        setSize({
          height: entry.contentRect.height,
          width: entry.contentRect.width,
        });
      }
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const fits = filled || size.width >= DESIGN_WIDTH || size.width < PHONE_WIDTH;
  const scale = fits ? 1 : size.width / DESIGN_WIDTH;
  return (
    <div
      className={`relative min-h-0 flex-1 overflow-hidden ${app ? "" : "rounded-panel bg-card"}`}
      ref={box}
    >
      <LocalDesignFrame
        className="absolute top-0 left-0 origin-top-left"
        frameRef={frame}
        src={urlOf(path)}
        style={{
          height: size.height / scale,
          transform: `scale(${scale})`,
          width: size.width / scale,
        }}
        title={path}
      />
    </div>
  );
}

/** A note in Markdown: links to other designs open here, links outside docs/design open the source. */
function Note({ markdown, path }: { markdown?: string; path: string }) {
  const [text, setText] = useState(markdown ?? "");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (markdown !== undefined) {
      return undefined;
    }
    let current = true;
    void fetch(urlOf(path))
      .then((r) => (r.ok ? r.text() : `Could not read ${path} (${r.status}).`))
      .then((t) => {
        if (current) {
          setText(t);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [path, markdown]);
  useEffect(() => {
    const el = box.current;
    if (!el) {
      return;
    }
    // The repo's own notes, rendered by marked.
    el.innerHTML = marked.parse(text, { async: false });
    const base = new URL(urlOf(path), location.origin);
    for (const img of el.querySelectorAll("img")) {
      img.src = new URL(img.getAttribute("src") ?? "", base).href;
      img.loading = "lazy";
    }
    for (const a of el.querySelectorAll("a")) {
      const target = new URL(a.getAttribute("href") ?? "", base);
      if (target.origin !== location.origin) {
        a.target = "_blank";
        continue;
      }
      const inside = pathOf(decodeURIComponent(target.pathname.slice(1)));
      a.href =
        inside !== undefined &&
        inside !== "" &&
        (inside.endsWith("/") || SHOWN.test(inside))
          ? hrefOf(inside) + target.hash
          : `${SOURCE}${target.pathname.slice(1)}${target.hash}`;
    }
  }, [text, path]);
  return <div className="note" ref={box} />;
}

/** A folder: its pages and notes as rows, its screenshots and recordings as a grid. */
function Folder({ path }: { path: string }) {
  const inside = servedFilesIn(path).map((p) => p.slice(path.length));
  const pages = inside.filter((p) => SHOWN.test(p));
  const media = inside.filter((p) => MEDIA.test(p));
  return (
    <div className="flex flex-col gap-8">
      {pages.length > 0 ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {pages.map((p) => (
            <li className="shadow-[inset_0_-1px_var(--line)]" key={p}>
              <a
                className="text-fg text-title hover:text-muted flex py-3 no-underline"
                href={hrefOf(path + p)}
              >
                {p}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {media.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4">
          {media.map((p) => (
            <figure className="m-0 flex flex-col gap-2" key={p}>
              {VIDEO.test(p) ? (
                <video
                  className="rounded-block bg-card w-full"
                  controls
                  preload="metadata"
                  src={urlOf(path + p)}
                >
                  <track kind="captions" />
                </video>
              ) : (
                <a href={urlOf(path + p)} rel="noreferrer" target="_blank">
                  <img
                    alt={p}
                    className="rounded-block bg-card h-auto w-full"
                    height={844}
                    loading="lazy"
                    src={urlOf(path + p)}
                    width={390}
                  />
                </a>
              )}
              <figcaption className="text-faint text-meta break-all">
                {p}
              </figcaption>
            </figure>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** What a path shows: a page live, a note, a folder, or why nothing is there. */
function Body({ path }: { path: string }) {
  if (servedFilesIn(path).length === 0) {
    return (
      <p className="text-muted">
        No file at {path}. It may have moved: find it in the list.
      </p>
    );
  }
  if (path.endsWith("/")) {
    return <Folder path={path} />;
  }
  return path.endsWith(".html") ? <Frame path={path} /> : <Note path={path} />;
}

/** The title line: the entry's name (else the file's), its date, and the file opened alone. */
function Title({
  entry,
  path,
  side,
}: {
  entry?: Entry;
  path: string;
  side: boolean;
}) {
  const date = entry?.date ?? dateOf(path);
  return (
    <header
      className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 ${side ? "lg:w-52 lg:flex-none lg:flex-col lg:items-start lg:pt-2" : ""}`}
    >
      <h1 className="text-header m-0 min-w-0 font-bold">
        {entry?.title ?? path.split("/").findLast(Boolean)}
      </h1>
      {date !== undefined && date !== "" ? (
        <span className="text-faint text-meta">{dateLabelOf(date)}</span>
      ) : null}
      {path.endsWith("/") ? null : (
        <a
          className={`bg-tint text-fg text-meta hover:bg-glass ml-auto rounded-full px-3 py-1 no-underline ${side ? "lg:ml-0" : ""}`}
          href={urlOf(path)}
          rel="noreferrer"
          target="_blank"
        >
          Open alone
        </a>
      )}
    </header>
  );
}

/** An entry, or any file a note links to: a page fills the space left under its title line. */
export function Viewer({ path }: { path: string }) {
  const entry = ENTRIES.find((e) => e.path === path);
  const isPage = path.endsWith(".html");
  return (
    <div
      className={`flex flex-col gap-4 ${isPage ? `${FULL_HEIGHT} lg:flex-row-reverse` : ""}`}
    >
      <Title entry={entry} path={path} side={isPage} />
      <Body path={path} />
    </div>
  );
}

/** On the home-screen app: a page alone, full screen, as the app would be. */
export function AppScreen({
  onScenes,
  path,
}: {
  onScenes: (scenes: HTMLButtonElement[]) => void;
  path: string;
}) {
  return (
    <div className="fixed inset-0 flex">
      <Frame app key={path} onScenes={onScenes} path={path} />
    </div>
  );
}
