// `read_life_conversation` as any caller but his phone reads it (#3522). His phone draws the whole page; an agent reads
// it as one tool result, so its page is held to a size. Nothing is lost: what happened is cut at an instant that
// `earlier` pages back from, and open requests left out are counted and read with `read_pending_owner_requests`.

/** About how long an agent's page may be, in characters of JSON. One longer item is still shown. */
export const AGENT_PAGE_CHARS = 80_000;

interface Item {
  at: string;
  id?: number;
  isOpen?: boolean;
  kind: string;
  ref?: string;
}

/** `items` from the first on, as many as `room` characters hold. */
function fitting<T>(items: readonly T[], room: number) {
  const kept: T[] = [];
  let used = 0;
  for (const item of items) {
    used += JSON.stringify(item).length;
    if (used > room) {
      break;
    }
    kept.push(item);
  }
  return { kept, used: Math.min(used, room) };
}

/** An entry or an answered card: what an earlier page holds too. The rest is on the first page alone, as now. */
const isPast = (i: Item) =>
  i.kind === "entry" ||
  (i.isOpen !== true && i.ref?.startsWith("dec_") === true);

/** `page` held to `AGENT_PAGE_CHARS`. Pure. */
export function agentPageOf<
  I extends Item,
  P extends {
    earlier: string | null;
    items: readonly I[];
    nextEntries?: { before: string; beforeId: number };
  },
>(
  page: P
): Omit<P, "earlier" | "items" | "nextEntries"> & {
  earlier: string | null;
  items: I[];
  nextEntries?: { before: string; beforeId: number };
  openRequestsLeftOut?: number;
} {
  const { earlier, items, nextEntries, ...rest } = page;
  const open = items.filter((i) => i.isOpen === true).toReversed();
  const shownOpen = fitting(open, AGENT_PAGE_CHARS / 2);
  const past = items.filter(isPast).toReversed();
  const newest = past[0];
  let { kept } = fitting(past, AGENT_PAGE_CHARS - shownOpen.used);
  if (kept.length === 0 && newest) {
    kept = [newest];
  }
  // Older entries are still unread (`nextEntries`): a cut at `oldest` would skip any unread entry sharing it.
  if (kept.length < past.length && nextEntries !== undefined) {
    const { beforeId } = nextEntries;
    const oldest =
      items.find((i) => i.kind === "entry" && i.id === beforeId)?.at ??
      items.find((i) => i.kind === "entry")?.at ??
      "";
    const newer = kept.filter((i) => i.at > oldest);
    kept = newer.length > 0 ? newer : kept.filter((i) => i.at >= oldest);
  }
  const isCut = kept.length < past.length;
  // `before` excludes its instant, so everything of the oldest instant shown is shown.
  const from = isCut ? (kept.at(-1)?.at ?? "") : "";
  const shown = new Set<Item>([...shownOpen.kept, ...kept]);
  const openRequestsLeftOut = open.length - shownOpen.kept.length;
  return {
    ...rest,
    earlier: isCut ? from : earlier,
    ...(isCut || nextEntries === undefined ? {} : { nextEntries }),
    items: items.filter(
      (i) => shown.has(i) || (isPast(i) ? i.at === from : i.isOpen !== true)
    ),
    ...(openRequestsLeftOut > 0 ? { openRequestsLeftOut } : {}),
  };
}
