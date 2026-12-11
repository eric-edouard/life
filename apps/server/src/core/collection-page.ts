/** An offset page: omitted limit and cursor keep owner reads whole. */
export interface CollectionPage {
  cursor?: string;
  limit?: number;
}

/** Slice before building response rows; next always names the first row not returned. */
export const collectionPageOf = <T>(
  items: readonly T[],
  page: CollectionPage = {}
): { items: T[]; next?: string } => {
  const from = Number(page.cursor ?? 0);
  const to = page.limit === undefined ? items.length : from + page.limit;
  return {
    items: items.slice(from, to),
    ...(to < items.length ? { next: String(to) } : {}),
  };
};
