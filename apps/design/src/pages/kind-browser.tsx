// A group or kind can be opened by its existing URL. The In code heading returns to the last group.
import pages from "virtual:shown-kinds";
import { useEffect, useState } from "react";
import type { ShownKindPage } from "../../../../scripts/shown-kinds";
import { SYNC_STATUSES } from "../shown-kind";
import { hrefOf } from "../site";
import { KindPreview, Section } from "./in-code";
import {
  type Board,
  groupRouteOf,
  Header,
  kindHrefOf,
  rowsOf,
  rowWordsOf,
  StatusChip,
  slugOf,
  statusOf,
  useBoard,
} from "./parts";

export const GROUPS = [...new Set(pages.map((p) => p.group))];
const ALL = "all";

function Details({ page, board }: { page: ShownKindPage; board: Board }) {
  const rows = rowsOf(page, board);
  const states = page.entry.states?.length ?? 0;
  const code =
    "m-0 whitespace-pre-wrap break-words rounded-control bg-bg p-3 font-mono text-row-line";
  return (
    <aside
      aria-label="Kind details"
      className="@3xl:sticky @3xl:top-3 order-2 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1 flex @3xl:max-h-[calc(100dvh-1.5rem)] min-w-0 flex-col gap-5 self-start @3xl:overflow-y-auto rounded-panel bg-card p-5"
    >
      <div>
        <h2 className="m-0 font-semibold text-title">{page.kind}</h2>
        <p className="mt-2 mb-0 text-muted text-row-line">{page.description}</p>
      </div>
      <Section title="Sync">
        <div>
          <StatusChip at={board.at} status={statusOf(page, board)} />
        </div>
        <p className="m-0 text-muted text-row-line">
          {page.drawn
            ? "App coverage found."
            : (page.missingViewReason ?? "No app coverage recorded.")}{" "}
          {states} design {states === 1 ? "state" : "states"}.{" "}
          {rows.length
            ? rows.map((r) => `${r.id} (${rowWordsOf(r)})`).join(", ")
            : "No comparison on the parity board."}
        </p>
      </Section>
      <Section title="Swift view">
        <span className="font-mono text-row-line">
          {page.swiftView ?? "No Swift view recorded"}
        </span>
      </Section>
      <Section title="Main session brief">
        {page.block ? (
          <pre className={code}>{page.block.brief}</pre>
        ) : (
          <p className="m-0 text-muted text-row-line">
            This kind has no answer-block instruction or fence.
          </p>
        )}
      </Section>
      {page.block || page.example !== undefined ? (
        <Section title={page.block ? "Fenced example" : "Wire example"}>
          <pre className={code}>
            {page.block?.fence ?? JSON.stringify(page.example, null, 2)}
          </pre>
        </Section>
      ) : null}
      <Section title="JSON schema">
        {page.schema ? (
          <pre className={code}>{JSON.stringify(page.schema, null, 2)}</pre>
        ) : (
          <p className="m-0 text-muted text-row-line">
            No schema registered for this kind.
          </p>
        )}
      </Section>
    </aside>
  );
}

function Filter({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { label: string; value: string; count: number }[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-faint text-meta">
      {label}
      <select
        className="rounded-control bg-card px-3 py-2 text-fg text-row-line"
        onChange={(e) => onChange(e.target.value)}
        value={value}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.count})
          </option>
        ))}
      </select>
    </label>
  );
}

function saved(key: string) {
  try {
    return localStorage.getItem(key) ?? ALL;
  } catch {
    return ALL;
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* The current selection still works without storage. */
  }
}
const GROUP_KEY = "design.in-code.group";
const STATUS_KEY = "design.in-code.status";
export function InCode({ group, kind }: { group: string; kind?: string }) {
  const board = useBoard();
  const [status, setStatus] = useState(() => {
    const value = saved(STATUS_KEY);
    return SYNC_STATUSES.find((s) => s === value) ?? ALL;
  });
  const [hovered, setHovered] = useState<string>();
  const activeGroup = group || saved(GROUP_KEY);
  useEffect(() => {
    if (group && !kind) {
      remember(GROUP_KEY, group);
    }
  }, [group, kind]);
  const catalog = pages.map((page) => ({
    page,
    status: statusOf(page, board),
  }));
  const inGroup = catalog.filter(
    (r) => activeGroup === ALL || slugOf(r.page.group) === activeGroup
  );
  const inStatus = catalog.filter((r) => status === ALL || r.status === status);
  const visible = inGroup.filter((r) => status === ALL || r.status === status);
  const selected = kind
    ? pages.find((p) => p.kind === kind)
    : (visible.find((r) => r.page.kind === hovered)?.page ?? visible[0]?.page);
  const openGroup = (g: string) => {
    location.hash = hrefOf(groupRouteOf(g));
  };
  return (
    <div className="@container flex flex-col gap-5">
      <Header title={kind ?? "In code"} />
      <div className="flex flex-wrap items-end gap-3">
        <Filter
          label="Group"
          onChange={openGroup}
          options={[
            { count: inStatus.length, label: "All groups", value: ALL },
            ...GROUPS.map((g) => ({
              count: inStatus.filter((r) => r.page.group === g).length,
              label: g,
              value: slugOf(g),
            })),
          ]}
          value={activeGroup}
        />
        <Filter
          label="Sync status"
          onChange={(v) => {
            const next = SYNC_STATUSES.find((s) => s === v) ?? ALL;
            setStatus(next);
            remember(STATUS_KEY, next);
            openGroup(activeGroup);
          }}
          options={[
            { count: inGroup.length, label: "All statuses", value: ALL },
            ...SYNC_STATUSES.map((s) => ({
              count: inGroup.filter((r) => r.status === s).length,
              label: s,
              value: s,
            })),
          ]}
          value={status}
        />
        {kind ? (
          <a
            className="py-2 text-fg text-row-line"
            href={hrefOf(groupRouteOf(activeGroup))}
          >
            Back to list ({visible.length})
          </a>
        ) : null}
      </div>
      <div className="grid @3xl:grid-cols-[minmax(16rem,1fr)_minmax(18rem,1fr)] items-start gap-6">
        {kind && selected ? (
          <KindPreview board={board} key={kind} page={selected} />
        ) : null}
        {kind && !selected ? <p>No shown kind is named {kind}.</p> : null}
        {kind ? null : (
          <ul
            aria-label="Shown kinds"
            className="m-0 flex min-w-0 list-none flex-col p-0"
          >
            {visible.map(({ page, status: s }) => (
              <li key={page.kind}>
                <a
                  className={`flex flex-wrap items-baseline justify-between gap-2 rounded-control px-3 py-2.5 text-fg no-underline hover:bg-wash ${selected === page ? "bg-tint" : ""}`}
                  href={kindHrefOf(page, activeGroup)}
                  onFocus={() => setHovered(page.kind)}
                  onMouseEnter={() => setHovered(page.kind)}
                >
                  <span>{page.kind}</span>
                  <StatusChip status={s} />
                </a>
              </li>
            ))}
            {visible.length ? null : (
              <li className="py-4 text-muted">
                No shown kinds match these filters.
              </li>
            )}
          </ul>
        )}
        {selected ? (
          <Details
            board={board}
            key={`details-${selected.kind}`}
            page={selected}
          />
        ) : null}
      </div>
    </div>
  );
}
