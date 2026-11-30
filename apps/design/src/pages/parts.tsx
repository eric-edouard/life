// What the designs app's own pages share: a page's header, the parity board's last run, a shown kind's sync status and
// its chip, and where a kind's page is.
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ShownKindPage } from "../../../../scripts/shown-kinds";
import { agoOf, STAMPS_URL, urlOf } from "../catalog";
import { type StatusRow, type SyncStatus, syncStatusOf } from "../shown-kind";

import { hrefOf } from "../site";

const BOARD = "2026-11-23-chat-first/parity/board.json";

export function Header({ about, title }: { about?: ReactNode; title: string }) {
  return (
    <header className="flex flex-col gap-3">
      <h1 className="m-0 font-bold text-[clamp(2rem,5vw,3.25rem)] leading-none tracking-tight">
        {title}
      </h1>
      {about ? <p className="m-0 max-w-[60ch] text-muted">{about}</p> : null}
    </header>
  );
}

export interface Board {
  /** When it ran (unix seconds); null when it never ran here. */
  at: number | null;
  rows: Map<string, StatusRow>;
}

/** The parity board's last run on the Mac (`bun run parity`, never committed): none when it never ran here. */
export function useBoard(): Board {
  const [board, setBoard] = useState<Board>({ at: null, rows: new Map() });
  useEffect(() => {
    let current = true;
    fetch(urlOf(BOARD), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (b: { at: string; rows: (StatusRow & { id: string })[] } | null) =>
          current &&
          b &&
          setBoard({
            at: Date.parse(b.at) / 1000,
            rows: new Map(b.rows.map((r) => [r.id, r])),
          })
      )
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return board;
}

/** A kind's parity rows: its states' rows on the board. */
export const rowsOf = (page: ShownKindPage, board: Board) =>
  (page.entry.states ?? []).flatMap((s) => {
    const row = s.parityRow ? board.rows.get(s.parityRow) : undefined;
    return row && s.parityRow ? [{ id: s.parityRow, ...row }] : [];
  });

/** A parity row in words. */
export const rowWordsOf = (row: StatusRow) => {
  if (row.status === "not built") {
    return "not built";
  }
  return row.green ? "green" : "not green";
};

export const statusOf = (page: ShownKindPage, board: Board) =>
  syncStatusOf({
    designed: (page.entry.states?.length ?? 0) > 0,
    drawn: page.drawn,
    rows: rowsOf(page, board),
  });

const TONE: Partial<Record<SyncStatus, string>> = {
  "can't show": "text-flag",
  differs: "text-flag",
  matches: "text-ok",
};

export function StatusChip({
  at,
  status,
}: {
  at?: number | null;
  status: SyncStatus;
}) {
  return (
    <span
      className={`shrink-0 rounded-full bg-tint px-2.5 py-0.5 text-meta ${TONE[status] ?? "text-muted"}`}
    >
      {status.charAt(0).toUpperCase() + status.slice(1)}
      {at ? ` · checked ${agoOf(at)}` : ""}
    </span>
  );
}

export const slugOf = (group: string) =>
  group.toLowerCase().replace(/\W+/g, "-");
export const groupRouteOf = (slug: string) => `in-code/${slug}`;
export const kindHrefOf = (page: ShownKindPage, group = slugOf(page.group)) =>
  hrefOf(`${groupRouteOf(group)}/${encodeURIComponent(page.kind)}`);

export type Stamps = [string, number][];

/** When each design file last changed, asked of the server at each page opened and each time the list opens (the
 *  checkout moves every minute); none when the ask fails, and an answer that comes after the next ask is dropped. */
export const useStamps = (ask: string) => {
  const [stamps, setStamps] = useState<Stamps>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ask` only says when to read again
  useEffect(() => {
    const asked = new AbortController();
    fetch(STAMPS_URL, { signal: asked.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then(setStamps)
      .catch(() => asked.signal.aborted || setStamps([]));
    return () => asked.abort();
  }, [ask]);
  return stamps;
};

type Render = (props: unknown) => string;
/** Life's HTML design system (docs/design/system/index.js), loaded as the designs app serves it: always the checkout's. */
const NO_COMPONENTS: Record<string, Render> = {};
let library: Promise<Record<string, Render>> | undefined;
export const useLibrary = () => {
  const [components, setComponents] = useState(NO_COMPONENTS);
  useEffect(() => {
    library ??= import(/* @vite-ignore */ urlOf("system/index.js"));
    library.then(setComponents);
  }, []);
  return components;
};

/** A whole prototype brings its own screen controls. Fragments use the frame's island and home indicator. */
export function IPhoneFrame({
  children,
  wholeScreen,
}: {
  children: ReactNode;
  wholeScreen?: boolean;
}) {
  return (
    <div
      className="iphone-frame"
      data-fragment={wholeScreen ? undefined : true}
    >
      <div className="iphone-screen">{children}</div>
    </div>
  );
}

/** One library component drawn from its props, in a shadow root with system.css, inside `.life-system`: the designs
 *  app's own styles never reach it. A render that throws shows why. */
export function Drawing({
  component,
  props,
}: {
  component: string;
  props: unknown;
}) {
  const components = useLibrary();
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    const render = components[component];
    if (!(el && render)) {
      return;
    }
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    if (!root.firstChild) {
      root.innerHTML = `<link rel="stylesheet" href="${urlOf("system/system.css")}"><div class="life-system" style="position:relative;min-height:6rem;padding:1rem;background:var(--bg)"></div>`;
    }
    const box = root.lastElementChild as HTMLElement;
    try {
      box.innerHTML = render(props);
    } catch (error) {
      box.textContent = `${component} can't draw these props: ${error}`;
    }
  }, [components, component, props]);
  return (
    <IPhoneFrame>
      <div ref={host} />
    </IPhoneFrame>
  );
}
