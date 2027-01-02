// What the designs app and scripts/ both say about a shown kind (docs/glossary.md), with no server import so the browser
// runs it too: its sync status and its component link.

/** The sync statuses, worst first: the order the Sync page and Home list them. */
export const SYNC_STATUSES = [
  "can't show",
  "designed, not built",
  "no design",
  "matches",
] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/**
 * A shown kind's sync status (docs/glossary.md), never typed: `designed`, a design state draws it; `drawn`, the app has a
 * view for it. A kind the app can't draw is "designed, not built" once a design exists, else "can't show".
 */
export const syncStatusOf = ({
  designed,
  drawn,
}: {
  designed: boolean;
  drawn: boolean;
}): SyncStatus => {
  if (!drawn) {
    return designed ? "designed, not built" : "can't show";
  }
  return designed ? "matches" : "no design";
};

/**
 * A component link (docs/glossary.md): opens the Debug app on one shown kind, drawn from `props` in `state` (`ComponentLink`, Kit). Each value is percent-encoded on its own: a `+` stays a `+`, as the app reads it.
 */
export const componentLinkOf = (
  kind: string,
  {
    props,
    state,
  }: {
    props?: unknown;
    state?: string;
  } = {}
) => {
  const query = Object.entries({
    props: props === undefined ? undefined : JSON.stringify(props),
    state,
  })
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `life://component/${encodeURIComponent(kind)}${query ? `?${query}` : ""}`;
};
