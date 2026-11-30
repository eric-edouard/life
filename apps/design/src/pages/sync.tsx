// Sync (`#/sync[/<status>]`): every shown kind with its sync status, worst first, and its parity rows; one status alone
// when the route names it.
import pages from "virtual:shown-kinds";
import { SYNC_STATUSES } from "../shown-kind";
import { hrefOf } from "../site";
import {
  Header,
  kindHrefOf,
  rowsOf,
  rowWordsOf,
  StatusChip,
  statusOf,
  useBoard,
} from "./parts";

export function Sync({ status }: { status?: string }) {
  const board = useBoard();
  const rows = pages
    .map((p) => ({ p, status: statusOf(p, board) }))
    .filter((r) => !status || r.status === status)
    .toSorted(
      (a, b) =>
        SYNC_STATUSES.indexOf(a.status) - SYNC_STATUSES.indexOf(b.status)
    );
  return (
    <div className="flex flex-col gap-8">
      <Header
        about="Computed, never typed: from each kind's design states, whether the app has a view for it, and its rows on the parity board's last run. A kind takes its worst row."
        title="Sync"
      />
      <nav className="flex flex-wrap gap-2">
        {[undefined, ...SYNC_STATUSES].map((s) => (
          <a
            aria-current={s === status ? "page" : undefined}
            className="rounded-full bg-tint px-3 py-1 text-fg text-meta no-underline aria-[current=page]:bg-fg aria-[current=page]:text-on"
            href={hrefOf(s ? `sync/${encodeURIComponent(s)}` : "sync")}
            key={s ?? "all"}
          >
            {s ?? "All"}
          </a>
        ))}
      </nav>
      <ul className="m-0 flex list-none flex-col p-0">
        {rows.map(({ p, status: s }) => (
          <li
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2.5 shadow-[inset_0_-1px_var(--line)]"
            key={p.kind}
          >
            <a
              className="text-fg text-row-line no-underline hover:text-muted"
              href={kindHrefOf(p)}
            >
              {p.kind}
            </a>
            <span className="text-faint text-meta">{p.group}</span>
            <span className="ml-auto flex flex-wrap items-baseline gap-2">
              {rowsOf(p, board).map((r) => (
                <span className="text-faint text-meta" key={r.id}>
                  {r.id} {rowWordsOf(r)}
                </span>
              ))}
              <StatusChip at={board.at} status={s} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
