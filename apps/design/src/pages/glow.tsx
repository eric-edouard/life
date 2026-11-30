// The Glow, and a design state drawn live from its page: the prototype itself (the edge: 2026-11-28-edge-states.html),
// brought to the state's scene by its side-panel buttons and cropped to the part it draws ("Open in App v4" on a kind's
// page). The states are docs/design/shown-kinds.json's.

import pages from "virtual:shown-kinds";
import { useEffect, useRef, useState } from "react";
import { type ShownKindState, urlOf } from "../catalog";
import { BRIEF, hrefOf } from "../site";
import { Header } from "./parts";

const PROTOTYPE = "2026-11-23-chat-first/2026-11-25-app-v4.html";
/** The prototype's own layout width: the phone sits in it as on its page. */
const PAGE_WIDTH = 1180;
const PAGE_HEIGHT = 960;
/** How long the prototype takes to draw a click's lines (its own scenes ink in over about this). */
const STEP_MS = 1500;
/** The share of the screen's height a drawing may take. */
const FIT = 0.7;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}

/** Where the part shows inside the phone (or the page), in the page's own pixels: its visible part only. */
function cropOf(page: Document, part?: string): Box | null {
  const root = page.getElementById("ph") ?? page.body;
  const el = part ? [...root.querySelectorAll(part)].at(-1) : root;
  if (!el) {
    return null;
  }
  // A part in the thread shows as far as the thread does, never under the status bar or the field.
  const thread = page.getElementById("thread");
  const a = el.getBoundingClientRect();
  const b = (thread?.contains(el) ? thread : root).getBoundingClientRect();
  const x = Math.max(a.left, b.left);
  const y = Math.max(a.top, b.top);
  const width = Math.min(a.right, b.right) - x;
  const height = Math.min(a.bottom, b.bottom) - y;
  return width > 0 && height > 0 ? { height, width, x, y } : null;
}

/** Scrolls the phone's thread to the part's top. Never `scrollIntoView`: it scrolls this page's own boxes too. */
function showInThread(page: Document, part?: string) {
  const thread = page.getElementById("thread");
  const el = part ? [...page.querySelectorAll(part)].at(-1) : undefined;
  if (thread && el && thread.contains(el)) {
    thread.scrollTop +=
      el.getBoundingClientRect().top - thread.getBoundingClientRect().top;
  }
}

/** One variation, live: mounted while near the screen, brought to its scene, then kept cropped to its part as it moves. */
export function Live({ v }: { v: ShownKindState }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [near, setNear] = useState(false);
  const [crop, setCrop] = useState<Box | null>(null);
  // Brought to its scene in the frame mounted now; the last crop keeps the card's height while it is away.
  const [isDrawn, setDrawn] = useState(false);
  const src = urlOf(v.page ?? PROTOTYPE);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) {
      return;
    }
    const seen = new IntersectionObserver(
      ([e]) => {
        setNear(Boolean(e?.isIntersecting));
        if (!e?.isIntersecting) {
          setDrawn(false);
        }
      },
      { rootMargin: "600px" }
    );
    const sized = new ResizeObserver(([e]) =>
      setWidth(e?.contentRect.width ?? 0)
    );
    seen.observe(el);
    sized.observe(el);
    return () => {
      seen.disconnect();
      sized.disconnect();
    };
  }, []);
  useEffect(() => {
    const el = frame.current;
    if (!(near && el)) {
      return;
    }
    let tick = 0;
    let stopped = false;
    // Not the `load` event: the page's web fonts hold it, slow or offline. Its own markup is enough to act on.
    const ready = () => {
      const page = el.contentDocument;
      return page?.readyState !== "loading" && page?.location.href.endsWith(src)
        ? page
        : null;
    };
    const run = async () => {
      let page = ready();
      while (!(page || stopped)) {
        // biome-ignore lint/performance/noAwaitInLoops: waits for the page's markup, one look at a time
        await wait(200);
        page = ready();
      }
      if (!page) {
        return;
      }
      await wait(600);
      for (const click of v.scene ?? []) {
        page.querySelector<HTMLElement>(click)?.click();
        // biome-ignore lint/performance/noAwaitInLoops: each click acts on the state the one before it brought
        await wait(STEP_MS);
      }
      showInThread(page, v.part);
      const measure = () => {
        const now = cropOf(page, v.part);
        if (now) {
          setCrop(now);
        }
        setDrawn(Boolean(now));
      };
      measure();
      if (!stopped) {
        tick = window.setInterval(measure, 1000);
      }
    };
    run();
    return () => {
      stopped = true;
      clearInterval(tick);
    };
  }, [near, v, src]);
  // At most its own size, the card's width, and most of the screen's height: a whole phone shows whole.
  const scale = crop
    ? Math.min(1, width / crop.width, (innerHeight * FIT) / crop.height)
    : 0;
  return (
    <div
      className="relative overflow-clip rounded-block bg-card"
      ref={box}
      style={{ height: crop ? crop.height * scale : 240 }}
    >
      {near ? (
        // The drawing's own window, centred: the page around the part never shows beside it. Clipped, never hidden: a
        // scene that focuses a field would scroll a hidden box.
        <div
          className="absolute inset-y-0 overflow-clip"
          style={{
            left: crop ? (width - crop.width * scale) / 2 : 0,
            width: crop ? crop.width * scale : "100%",
          }}
        >
          <iframe
            className="absolute top-0 left-0 origin-top-left transition-opacity duration-300"
            ref={frame}
            src={src}
            style={{
              height: PAGE_HEIGHT,
              opacity: isDrawn ? 1 : 0,
              transform: crop
                ? `scale(${scale}) translate(${-crop.x}px, ${-crop.y}px)`
                : undefined,
              width: PAGE_WIDTH,
            }}
            tabIndex={-1}
            title={v.name}
          />
        </div>
      ) : null}
    </div>
  );
}

/** The edge's states on its own page, from the edge state kinds' entries. */
const EDGE = pages
  .filter((p) => p.group === "The edge")
  .flatMap((p) => p.entry.states ?? [])
  .filter((v) => v.page);

export function Glow() {
  return (
    <div className="flex flex-col gap-12">
      <Header
        about={
          <>
            The optional ring, off by default in the app, shown in demos. An
            exception to no borders, no motion and one colour. It glides between
            its states, idle never livelier than the others, so you always tell
            them apart. Live, from App v4's edge as the turn by turn prototypes
            share it (a copy kept in step with App v4's); its rules are in{" "}
            <a className="text-fg" href={hrefOf(BRIEF)}>
              the current design brief
            </a>
            .
          </>
        }
        title="Glow"
      />
      <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-6">
        {EDGE.map((v) => (
          <figure className="m-0 flex flex-col gap-2" key={v.name}>
            <Live v={v} />
            <figcaption className="text-row-line">{v.name}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
