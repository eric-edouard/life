// What the designs app and scripts/ both say about a shown kind (docs/glossary.md), with no server import so the browser
// runs it too: its sync status and its component link.

/** The sync statuses, worst first: the order the Sync page and Home list them. */
export const SYNC_STATUSES = [
  "can't show",
  "differs",
  "designed, not built",
  "no design",
  "not compared",
  "matches",
] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/** A parity board row as the status reads it (`BoardRow`, scripts/parity.ts). */
export interface StatusRow {
  green: boolean;
  status: "filled" | "not built";
}

/**
 * A shown kind's sync status (docs/glossary.md), never typed: `designed`, a design state draws it; `drawn`, the app has a
 * view for it; `rows`, its parity board rows. Its worst row decides. A kind the app can't draw is "designed, not built"
 * once a design exists, else "can't show".
 */
export const syncStatusOf = ({
  designed,
  drawn,
  rows,
}: {
  designed: boolean;
  drawn: boolean;
  rows: StatusRow[];
}): SyncStatus => {
  if (!drawn) {
    return designed ? "designed, not built" : "can't show";
  }
  if (!designed) {
    return "no design";
  }
  if (rows.some((r) => r.status === "not built")) {
    return "designed, not built";
  }
  if (rows.length === 0) {
    return "not compared";
  }
  return rows.every((r) => r.green) ? "matches" : "differs";
};

/**
 * A component link (docs/glossary.md): opens the Debug app on one shown kind, drawn from `props` in `state`, in the thread
 * `layout` (`ComponentLink`, Kit). Each value is percent-encoded on its own: a `+` stays a `+`, as the app reads it.
 */
export const componentLinkOf = (
  kind: string,
  {
    layout,
    props,
    state,
  }: {
    layout?: "threaded" | "pager" | "mix";
    props?: unknown;
    state?: string;
  } = {}
) => {
  const query = Object.entries({
    layout,
    props: props === undefined ? undefined : JSON.stringify(props),
    state,
  })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value as string)}`)
    .join("&");
  return `lifelog://component/${encodeURIComponent(kind)}${query ? `?${query}` : ""}`;
};
