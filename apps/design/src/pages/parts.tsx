// What the designs app's own pages share: a page's header, a shown kind's sync status and its chip, and where a kind's
// page is.
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type { ShownKindPage } from "../../../../scripts/gen/shown-kinds";
import { STAMPS_URL, urlOf } from "../catalog";
import type { SyncStatus } from "../shown-kind";
import { syncStatusOf } from "../shown-kind";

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

export const statusOf = (page: ShownKindPage) =>
  syncStatusOf({
    designed: (page.entry.states?.length ?? 0) > 0,
    drawn: page.drawn,
  });

const TONE: Partial<Record<SyncStatus, string>> = {
  "can't show": "text-flag",
  matches: "text-ok",
};

export function StatusChip({ status }: { status: SyncStatus }) {
  return (
    <span
      className={`shrink-0 rounded-full bg-tint px-2.5 py-0.5 text-meta ${TONE[status] ?? "text-muted"}`}
    >
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

export const slugOf = (group: string) =>
  group.toLowerCase().replace(/\W+/g, "-");
export const kindHrefOf = (page: ShownKindPage) =>
  `#/in-code/${slugOf(page.group)}/${encodeURIComponent(page.kind)}`;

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
  return <div className="overflow-hidden rounded-block" ref={host} />;
}
