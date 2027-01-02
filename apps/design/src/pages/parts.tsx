// What the designs app's own pages share: a page's header, sections, design width, a shown kind's sync status and its
// chip, and where a kind's page is.
import type { IframeHTMLAttributes, ReactNode, Ref } from "react";
import { createElement, useEffect, useRef, useState } from "react";

import type { ShownKindPage } from "../../../../scripts/gen/shown-kinds";
import { STAMPS_URL, urlOf } from "../catalog";
import type { SyncStatus } from "../shown-kind";
import { syncStatusOf } from "../shown-kind";

const LOCAL_FRAME = "iframe" as const;

/** The width a design page is laid out for: the phone and its controls sit in it as on its page. */
export const DESIGN_WIDTH = 1180;

/** Same-origin local design iframe: docs/design prototypes need both scripts and parent `contentDocument` access. */
export function LocalDesignFrame({
  frameRef,
  ...props
}: IframeHTMLAttributes<HTMLIFrameElement> & {
  frameRef?: Ref<HTMLIFrameElement>;
}) {
  return createElement(LOCAL_FRAME, { ...props, ref: frameRef });
}

export function Header({
  about,
  children,
  title,
}: {
  about?: ReactNode;
  children?: ReactNode;
  title: string;
}) {
  return (
    <header className="flex flex-col gap-3">
      <h1 className="m-0 text-[clamp(2rem,5vw,3.25rem)] leading-none font-bold tracking-tight">
        {title}
      </h1>
      {about !== undefined &&
      about !== null &&
      about !== false &&
      about !== "" ? (
        <p className="text-muted m-0 max-w-[60ch]">{about}</p>
      ) : null}
      {children}
    </header>
  );
}

export function Section({
  children,
  gap = "gap-3",
  title,
}: {
  children: ReactNode;
  gap?: "gap-1" | "gap-3" | "gap-4";
  title: string;
}) {
  return (
    <section className={`flex flex-col ${gap}`}>
      <h2 className="text-heading text-muted m-0 font-semibold">{title}</h2>
      {children}
    </section>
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
      className={`bg-tint text-meta shrink-0 rounded-full px-2.5 py-0.5 ${TONE[status] ?? "text-muted"}`}
    >
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

export const slugOf = (group: string) =>
  group.toLowerCase().replaceAll(/\W+/g, "-");
export const kindHrefOf = (page: ShownKindPage) =>
  `#/in-code/${slugOf(page.group)}/${encodeURIComponent(page.kind)}`;

export type Stamps = [string, number][];

/** When each design file last changed, asked of the server at each page opened and each time the list opens (the
 *  checkout moves every minute); none when the ask fails, and an answer that comes after the next ask is dropped. */
export const useStamps = (ask: string) => {
  const [stamps, setStamps] = useState<Stamps>([]);
  useEffect(() => {
    const asked = new AbortController();
    fetch(`${STAMPS_URL}?ask=${encodeURIComponent(ask)}`, {
      signal: asked.signal,
    })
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
    void library.then(setComponents).catch(() => undefined);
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
    const box = root.lastElementChild;
    if (!(box instanceof HTMLElement)) {
      return;
    }
    try {
      box.innerHTML = render(props);
    } catch (error) {
      box.textContent = `${component} can't draw these props: ${String(error)}`;
    }
  }, [components, component, props]);
  return <div className="rounded-block overflow-hidden" ref={host} />;
}
