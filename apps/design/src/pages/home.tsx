// Home (`#/`): how the app and its design stand (the sync counts), the designs changed last, and the proposals waiting
// on the owner's pick.
import pages from "virtual:shown-kinds";
import { agoOf, latestOf } from "../catalog";
import { SYNC_STATUSES } from "../shown-kind";
import { ENTRIES, entriesOf, hrefOf } from "../site";
import { Header, StatusChip, statusOf, useBoard, useStamps } from "./parts";

/** A proposal waits on a pick while its row says Open, or says nothing yet. */
const WAITING = entriesOf("Explorations").filter(
  (e) => !e.stands || e.stands === "Open"
);

const listClass = "m-0 flex list-none flex-col p-0";
const rowClass =
  "flex items-baseline justify-between gap-3 py-2.5 text-fg no-underline shadow-[inset_0_-1px_var(--line)] hover:text-muted";

export function Home() {
  const board = useBoard();
  const stamps = useStamps("home");
  const statuses = pages.map((p) => statusOf(p, board));
  return (
    <div className="flex max-w-3xl flex-col gap-12">
      <Header
        about={`What Life's host can make the phone show: ${pages.length} shown kinds, and how each stands between its design and the app.`}
        title="Designs"
      />
      <section className="flex flex-col gap-3">
        <h2 className="m-0 font-semibold text-heading text-muted">Sync</h2>
        <div className="flex flex-wrap gap-2">
          {SYNC_STATUSES.map((s) => (
            <a
              className="no-underline"
              href={hrefOf(`sync/${encodeURIComponent(s)}`)}
              key={s}
            >
              <StatusChip status={s} />{" "}
              <span className="text-fg text-meta">
                {statuses.filter((t) => t === s).length}
              </span>
            </a>
          ))}
        </div>
        <p className="m-0 text-faint text-meta">
          {board.at
            ? `Parity board checked ${agoOf(board.at)}.`
            : "The parity board never ran here."}
        </p>
      </section>
      <section className="flex flex-col gap-1">
        <h2 className="m-0 font-semibold text-heading text-muted">
          Latest designs
        </h2>
        <ul className={listClass}>
          {latestOf(ENTRIES, stamps, 5).map(({ at, entry }) => (
            <li key={entry.path}>
              <a className={rowClass} href={hrefOf(entry.path)}>
                <span>{entry.title}</span>
                <span className="text-faint text-meta">{agoOf(at)}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-1">
        <h2 className="m-0 font-semibold text-heading text-muted">
          Proposals waiting on a pick
        </h2>
        <ul className={listClass}>
          {WAITING.map((e) => (
            <li key={e.path}>
              <a className={rowClass} href={hrefOf(e.path)}>
                <span>{e.title}</span>
                <span className="text-faint text-meta">{e.stands ?? ""}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
