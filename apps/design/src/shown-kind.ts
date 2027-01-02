// What the designs app and scripts/ both say about a shown kind (docs/glossary.md), with no server import so the browser
// runs it too: its wire shapes, its sync status and its component link.

/** One design state of a shown kind's entry (docs/design/shown-kinds.json): an App v4 scene, or another page. */
export interface ShownKindState {
  name: string;
  /** Another design page to draw instead of the prototype, its state in the hash when it takes one. */
  page?: string;
  /** The part of the phone it draws, the latest match; none: the whole phone. */
  part?: string;
  /** Not yet in the app, and what it waits on: "next" (the next batch), "waiting on <who>". */
  planned?: string;
  scene?: string[];
  /** Drawn across the whole row (a page wider than the phone). */
  wide?: boolean;
}

/** A shown kind's entry: the design component that draws it (its Swift name) and its design states. */
export interface ShownKindEntry {
  component?: string;
  states?: ShownKindState[];
}

/** docs/design/shown-kinds.json: each shown kind's entry by its name, the states that draw a whole screen, and the
 *  side-panel scenes no state draws with why. */
export interface ShownKinds {
  about: string;
  entries: Record<string, ShownKindEntry>;
  leftOut: Record<string, string>;
  scenes: ShownKindState[];
}

/** One shown kind as the designs app shows it (the `virtual:shown-kinds` module). */
export interface ShownKindPage {
  drawn: boolean;
  entry: ShownKindEntry;
  example: unknown;
  group: string;
  kind: string;
  /** Its value's JSON schema, from its zod schema; none when the server has none. */
  schema: unknown;
}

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
