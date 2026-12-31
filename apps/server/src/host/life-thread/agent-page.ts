// `read_life_conversation` as any caller but his phone reads it (#3522). His phone draws the whole page; an agent reads
// it as one tool result, so its page is held to a size. Nothing is lost: what happened is cut at an instant that
// `earlier` pages back from, and open requests left out are counted and read with `read_pending_owner_requests`.

/** About how long an agent's page may be, in characters of JSON. One longer item is still shown. */
export const AGENT_PAGE_CHARS = 80_000;

interface Item {
  at: string;
  isOpen?: boolean;
  kind: string;
  ref?: string;
  state?: string;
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

/** `page` held to about `chars`. Pure. */
export function agentPageOf<
  P extends {
    earlier: string | null;
    items: readonly Item[];
    nextEntries?: unknown;
  },
>(page: P, chars = AGENT_PAGE_CHARS) {
  const open = page.items.filter((i) => i.isOpen === true).toReversed();
  const shownOpen = fitting(open, chars / 2);
  const past = page.items.filter(isPast).toReversed();
  const newest = past[0];
  let { kept } = fitting(past, chars - shownOpen.used);
  if (kept.length === 0 && newest) {
    kept = [newest];
  }
  // Older entries are still unread (`nextEntries`): a cut below the oldest one here would skip them.
  if (kept.length < past.length && page.nextEntries !== undefined) {
    const oldest = page.items.find((i) => i.kind === "entry")?.at ?? "";
    kept = kept.filter((i) => i.at >= oldest);
  }
  const isCut = kept.length < past.length;
  // `before` excludes its instant, so everything of the oldest instant shown is shown.
  const from = isCut ? (kept.at(-1)?.at ?? "") : "";
  const shown = new Set<Item>([...shownOpen.kept, ...kept]);
  const openRequestsLeftOut =
    open.filter((i) => i.state !== "scheduled").length -
    shownOpen.kept.filter((i) => i.state !== "scheduled").length;
  return {
    ...page,
    ...(isCut ? { earlier: from, nextEntries: undefined } : {}),
    items: page.items.filter(
      (i) => shown.has(i) || (isPast(i) ? i.at === from : i.isOpen !== true)
    ),
    ...(openRequestsLeftOut > 0 ? { openRequestsLeftOut } : {}),
  };
}

/** Every text inside `value` longer than `max` cut there, in place. */
function clipTexts(value: object, max: number) {
  for (const key of Object.keys(value)) {
    const v: unknown = Reflect.get(value, key);
    if (typeof v === "string" && v.length > max) {
      Reflect.set(value, key, `${v.slice(0, max)} [cut]`);
    } else if (typeof v === "object" && v !== null) {
      clipTexts(v, max);
    }
  }
}

/**
 * `agentPageOf` whole within `budget` characters, so no later cut drops its newest items while `earlier` skips them.
 * One item alone over it keeps the head of its long texts. Pure.
 * shortcut: about 100 entries sharing one millisecond would still be cut, and the answer's `cut` says so; split an
 * instant in the cursor if that ever happens.
 */
export function agentPageWithin<P extends Parameters<typeof agentPageOf>[0]>(
  page: P,
  budget: number
) {
  let chars = budget;
  let shown = agentPageOf(page, chars);
  const isOver = (p: unknown) => JSON.stringify(p).length > budget;
  while (isOver(shown) && chars > 1000) {
    chars /= 2;
    shown = agentPageOf(page, chars);
  }
  for (let most = 8000; isOver(shown) && most >= 125; most /= 2) {
    shown = structuredClone(shown);
    clipTexts(shown, most);
  }
  return shown;
}
