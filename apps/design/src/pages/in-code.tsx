// In code (`#/in-code/<group>[/<kind>]`): what Life's host can make the phone show. A group lists its shown kinds; a
// kind's page has its parameters (from its zod schema's JSON schema), a form of them starting from its example (a wire
// fixture), each change checked by the server against the real zod schema, the library component drawing them live, its
// design states in App v4, its sync status, and the component link that opens it in the Debug app.
import pages from "virtual:shown-kinds";
import { useEffect, useRef, useState } from "react";
import type {
  checkShownKind,
  ShownKindPage,
} from "../../../../scripts/shown-kinds";
import { CHECK_URL } from "../catalog";
import { componentLinkOf, previewPropsOf, propsOf } from "../shown-kind";
import { Live } from "./glow";
import {
  type Board,
  Drawing,
  Header,
  kindHrefOf,
  rowsOf,
  rowWordsOf,
  StatusChip,
  slugOf,
  statusOf,
  useBoard,
} from "./parts";

/** The JSON schema `z.toJSONSchema` writes, as far as the form reads it. */
interface Schema {
  anyOf?: Schema[];
  const?: unknown;
  description?: string;
  enum?: unknown[];
  items?: Schema;
  maximum?: number;
  maxLength?: number;
  minimum?: number;
  minLength?: number;
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  type?: string;
}
interface Issue {
  message: string;
  path: string[];
}

const typeOfValue = (v: unknown) => {
  if (v === null) {
    return "null";
  }
  if (Array.isArray(v)) {
    return "array";
  }
  return typeof v;
};

/** A schema read off a value, for a kind the server has no zod schema for: its form follows its example. */
const inferOf = (v: unknown): Schema => {
  if (Array.isArray(v)) {
    return { items: v.length ? inferOf(v[0]) : {}, type: "array" };
  }
  if (typeOfValue(v) === "object") {
    const entries = Object.entries(v as object);
    return {
      properties: Object.fromEntries(entries.map(([k, x]) => [k, inferOf(x)])),
      required: entries.map(([k]) => k),
      type: "object",
    };
  }
  return v === null || v === undefined ? {} : { type: typeOfValue(v) };
};

const branchesOf = (s: Schema) => s.anyOf ?? s.oneOf;
const fitsBranch = (s: Schema, v: unknown) =>
  s.enum?.includes(v) ||
  s.const === v ||
  s.type === typeOfValue(v) ||
  (s.type === "integer" && typeof v === "number");

/** A new value for a schema: its first choice, else an empty one of its type. */
const defaultOf = (s: Schema): unknown => {
  if (s.enum) {
    return s.enum[0];
  }
  if (s.const !== undefined) {
    return s.const;
  }
  const branches = branchesOf(s);
  if (branches) {
    return defaultOf(branches.find((b) => b.type !== "null") ?? {});
  }
  switch (s.type) {
    case "object":
      return Object.fromEntries(
        (s.required ?? []).map((k) => [k, defaultOf(s.properties?.[k] ?? {})])
      );
    case "array":
      return [];
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    default:
      return null;
  }
};

/** A schema in words: its type, its choices or its bounds. */
const wordsOf = (s: Schema): string => {
  if (s.enum) {
    return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  }
  if (s.const !== undefined) {
    return JSON.stringify(s.const);
  }
  const branches = branchesOf(s);
  if (branches) {
    return branches.map(wordsOf).join(" or ");
  }
  if (s.type === "array") {
    return `list of ${wordsOf(s.items ?? {})}`;
  }
  const low = s.minLength ?? s.minimum;
  const high = s.maxLength ?? s.maximum;
  const bounds =
    low === undefined && high === undefined
      ? ""
      : ` (${low ?? ""}–${high ?? ""})`;
  return `${s.type ?? "any"}${bounds}`;
};

const inputClass =
  "min-w-0 flex-1 rounded-control bg-card px-2.5 py-1.5 text-fg text-row-line outline-none focus-visible:outline-2 focus-visible:outline-ai";
const smallButton =
  "rounded-full bg-tint px-2.5 py-0.5 text-fg text-meta hover:bg-glass";

/** One parameter's control, from its schema: text, number, on/off, pick-one, a list with add and remove, an object's
 *  fields, else its JSON. Its issues from the check show under it. */
interface FieldProps {
  issues: Issue[];
  label: string;
  onChange: (v: unknown) => void;
  path: string[];
  schema: Schema;
  value: unknown;
}

function Field({ issues, label, onChange, path, schema, value }: FieldProps) {
  const here = issues.filter((i) => i.path.join(".") === path.join("."));
  const branches = branchesOf(schema);
  const s = branches
    ? (branches.find((b) => b.type !== "null" && fitsBranch(b, value)) ??
      branches.find((b) => b.type !== "null") ??
      {})
    : schema;
  const canBeNone = branches?.some((b) => b.type === "null");
  let control: React.ReactNode;
  if (canBeNone && value === null) {
    control = (
      <button
        className={smallButton}
        onClick={() => onChange(defaultOf(s))}
        type="button"
      >
        None · set it
      </button>
    );
  } else if (s.enum) {
    control = (
      <select
        aria-label={label}
        className={inputClass}
        onChange={(e) => onChange(s.enum?.[Number(e.target.value)])}
        value={s.enum.indexOf(value)}
      >
        {s.enum.map((v, i) => (
          <option key={String(v)} value={i}>
            {String(v)}
          </option>
        ))}
      </select>
    );
  } else if (s.type === "boolean") {
    control = (
      <input
        aria-label={label}
        checked={value === true}
        onChange={(e) => onChange(e.target.checked)}
        type="checkbox"
      />
    );
  } else if (s.type === "number" || s.type === "integer") {
    control = (
      <input
        aria-label={label}
        className={inputClass}
        onChange={(e) => onChange(e.target.valueAsNumber)}
        type="number"
        value={typeof value === "number" ? value : ""}
      />
    );
  } else if (s.type === "string") {
    control = (
      <input
        aria-label={label}
        className={inputClass}
        onChange={(e) => onChange(e.target.value)}
        value={typeof value === "string" ? value : ""}
      />
    );
  } else if (s.type === "array") {
    control = (
      <ListField {...{ issues, label, onChange, path, schema: s, value }} />
    );
  } else if (s.type === "object" && s.properties) {
    control = (
      <ObjectField {...{ issues, label, onChange, path, schema: s, value }} />
    );
  } else {
    control = <JsonField label={label} onChange={onChange} value={value} />;
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-faint text-meta">{label}</span>
      <span className="flex min-w-0 items-start gap-2">
        {control}
        {canBeNone && value !== null ? (
          <button
            className={smallButton}
            onClick={() => onChange(null)}
            type="button"
          >
            None
          </button>
        ) : null}
      </span>
      {here.map((i) => (
        <span className="text-flag text-meta" key={i.message}>
          {i.message}
        </span>
      ))}
    </div>
  );
}

/** A list: each item its own control, removable, and Add for one more. */
function ListField({
  issues,
  label,
  onChange,
  path,
  schema: s,
  value,
}: FieldProps) {
  const list = Array.isArray(value) ? value : [];
  return (
    <div className="flex flex-1 flex-col gap-2">
      {list.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a list's items have no id; their place is their name
        <div className="flex items-start gap-2" key={i}>
          <Field
            issues={issues}
            label={`${label} ${i + 1}`}
            onChange={(v) => onChange(list.with(i, v))}
            path={[...path, String(i)]}
            schema={s.items ?? {}}
            value={item}
          />
          <button
            aria-label={`Remove ${label} ${i + 1}`}
            className={smallButton}
            onClick={() => onChange(list.toSpliced(i, 1))}
            type="button"
          >
            Remove
          </button>
        </div>
      ))}
      <button
        className={`self-start ${smallButton}`}
        onClick={() => onChange([...list, defaultOf(s.items ?? {})])}
        type="button"
      >
        Add
      </button>
    </div>
  );
}

/** An object: a control per field; an optional field absent shows as Add, present as removable. */
function ObjectField({ issues, onChange, path, schema: s, value }: FieldProps) {
  const object = (value ?? {}) as Record<string, unknown>;
  return (
    <div className="flex flex-1 flex-col gap-2 rounded-block bg-wash p-3">
      {Object.entries(s.properties ?? {}).map(([k, field]) => {
        const isRequired = s.required?.includes(k);
        if (!(isRequired || k in object)) {
          return (
            <button
              className={`self-start ${smallButton}`}
              key={k}
              onClick={() => onChange({ ...object, [k]: defaultOf(field) })}
              type="button"
            >
              Add {k}
            </button>
          );
        }
        return (
          <div className="flex items-start gap-2" key={k}>
            <Field
              issues={issues}
              label={k}
              onChange={(v) => onChange({ ...object, [k]: v })}
              path={[...path, k]}
              schema={field}
              value={object[k]}
            />
            {isRequired ? null : (
              <button
                aria-label={`Remove ${k}`}
                className={smallButton}
                onClick={() => {
                  const { [k]: _, ...rest } = object;
                  onChange(rest);
                }}
                type="button"
              >
                Remove
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A value the form has no control for, as JSON: changed once it parses. */
function JsonField({
  label,
  onChange,
  value,
}: {
  label: string;
  onChange: (v: unknown) => void;
  value: unknown;
}) {
  const [text, setText] = useState(JSON.stringify(value ?? null, null, 2));
  return (
    <textarea
      aria-label={label}
      className={`${inputClass} font-mono`}
      onChange={(e) => {
        setText(e.target.value);
        try {
          onChange(JSON.parse(e.target.value));
        } catch {
          // Not JSON yet: the value stays as it was until it is.
        }
      }}
      rows={Math.min(12, text.split("\n").length)}
      value={text}
    />
  );
}

/** A value checked by the server against its kind's zod schema at each change; a late answer is dropped. */
const useChecked = (page: ShownKindPage, value: unknown) => {
  const { kind } = page;
  const [checked, setChecked] = useState<{
    input: unknown;
    result: ReturnType<typeof checkShownKind>;
  } | null>(null);
  useEffect(() => {
    const asked = new AbortController();
    fetch(CHECK_URL, {
      body: JSON.stringify({ kind, value }),
      method: "POST",
      signal: asked.signal,
    })
      .then((r) => r.json())
      .then((result: ReturnType<typeof checkShownKind>) =>
        setChecked({ input: value, result })
      )
      .catch(() => undefined);
    return () => asked.abort();
  }, [kind, value]);
  const current =
    checked && checked.input === value ? checked.result : undefined;
  const checkedWire =
    current && "wireValue" in current ? current.wireValue : undefined;
  const isExample = value === page.example;
  const exampleWire = isExample ? page.wireExample : undefined;
  return {
    canLink:
      !kind.startsWith("need kind: ") || isExample || current?.ok === true,
    issues: current?.issues ?? [],
    wireValue: checkedWire ?? exampleWire ?? value,
  };
};

/** The states a component unfolds through, drawn side by side. */
const DISCLOSURE: Record<string, Record<string, unknown>[]> = {
  AskCard: [
    { state: "ask" },
    { state: "answered" },
    { state: "skipped" },
    { state: "later" },
  ],
  ItemRow: [{ isOpen: false }, { isOpen: true }],
  SentLine: [
    { phase: "sent" },
    { phase: "final" },
    { phase: "confirming" },
    { phase: "undoing" },
    { phase: "undone" },
  ],
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeOfValue(v) === "object";

function Section({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 font-semibold text-heading text-muted">{title}</h2>
      {children}
    </section>
  );
}

function ComponentLink({ kind, value }: { kind: string; value: unknown }) {
  const link = componentLinkOf(kind, { props: value });
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="flex gap-2">
      <input
        aria-label="Component link"
        className={`${inputClass} font-mono`}
        readOnly
        ref={field}
        value={link}
      />
      <button
        className={smallButton}
        onClick={() => {
          field.current?.select();
          navigator.clipboard?.writeText(link);
        }}
        type="button"
      >
        Copy
      </button>
    </div>
  );
}

function States({ board, page }: { board: Board; page: ShownKindPage }) {
  const [open, setOpen] = useState<string>();
  const rows = new Map(rowsOf(page, board).map((r) => [r.id, r]));
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {(page.entry.states ?? []).map((s) => {
        const row = s.parityRow ? rows.get(s.parityRow) : undefined;
        return (
          <li className="flex flex-col gap-2" key={s.name}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-row-line">{s.name}</span>
              <span className="text-faint text-meta">
                {[
                  s.parityRow &&
                    `${s.parityRow}${row ? `: ${rowWordsOf(row)}` : ""}`,
                  s.planned,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <button
                aria-expanded={open === s.name}
                className={`ml-auto ${smallButton}`}
                onClick={() => setOpen(open === s.name ? undefined : s.name)}
                type="button"
              >
                Open in App v4
              </button>
            </div>
            {open === s.name ? <Live v={s} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function KindPage({ page }: { page: ShownKindPage }) {
  const board = useBoard();
  const schema = (page.schema as Schema | null) ?? inferOf(page.example);
  const [value, setValue] = useState(() => page.example ?? defaultOf(schema));
  const { canLink, issues, wireValue } = useChecked(page, value);
  const params = schema.properties
    ? Object.entries(schema.properties).map(([name, s]) => ({
        name,
        required: schema.required?.includes(name),
        s,
      }))
    : [{ name: "(the value)", required: true, s: schema }];
  const { component } = page.entry;
  const props = previewPropsOf(page.kind, wireValue);
  return (
    <div className="flex max-w-4xl flex-col gap-10">
      <div className="flex flex-col gap-3">
        <a
          className="text-faint text-meta no-underline"
          href={`#/in-code/${slugOf(page.group)}`}
        >
          {page.group}
        </a>
        <Header title={page.kind} />
        <div className="flex flex-wrap items-baseline gap-2 text-meta text-muted">
          <StatusChip at={board.at} status={statusOf(page, board)} />
          <span>
            {component ? `Drawn by ${component}` : "No design component"} ·{" "}
            {page.drawn ? "the app has a view for it" : "no view in the app"}
            {page.schema
              ? ""
              : " · no zod schema: its form follows its example"}
          </span>
        </div>
      </div>
      <Section title="Parameters">
        <table className="w-full border-collapse text-row-line">
          <tbody>
            {params.map((p) => (
              <tr className="shadow-[inset_0_-1px_var(--line)]" key={p.name}>
                <td className="py-2 pr-4 align-top font-mono">{p.name}</td>
                <td className="py-2 pr-4 align-top text-muted">
                  {wordsOf(p.s)}
                  {p.required ? "" : " · optional"}
                </td>
                <td className="py-2 align-top text-faint">
                  {p.s.description ?? ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <div className="grid gap-8 lg:grid-cols-2">
        <Section
          title={
            issues.length
              ? `Controls · ${issues.length} issue${issues.length > 1 ? "s" : ""}`
              : "Controls"
          }
        >
          <Field
            issues={issues}
            label={page.kind}
            onChange={setValue}
            path={[]}
            schema={schema}
            value={value}
          />
          <button
            className={`self-start ${smallButton}`}
            onClick={() => setValue(page.example ?? defaultOf(schema))}
            type="button"
          >
            Back to the example
          </button>
        </Section>
        <Section title="Drawn by the library">
          {component ? (
            <>
              <Drawing component={component} props={props} />
              {isObject(props)
                ? DISCLOSURE[component]?.map((d) => (
                    <figure
                      className="m-0 flex flex-col gap-1"
                      key={JSON.stringify(d)}
                    >
                      <Drawing
                        component={component}
                        props={{ ...props, ...d }}
                      />
                      <figcaption className="text-faint text-meta">
                        {Object.entries(d).map(([k, v]) => `${k}: ${v}`)}
                      </figcaption>
                    </figure>
                  ))
                : null}
            </>
          ) : (
            <p className="m-0 text-muted">No library component draws it yet.</p>
          )}
        </Section>
      </div>
      <Section title="Open in app">
        <p className="m-0 text-meta text-muted">
          Opens the Debug app on this kind, drawn from the values above.
        </p>
        {canLink ? (
          <ComponentLink
            kind={page.kind}
            value={propsOf(page.kind, wireValue)}
          />
        ) : null}
      </Section>
      {page.entry.states?.length ? (
        <Section title="Design states">
          <States board={board} page={page} />
        </Section>
      ) : null}
    </div>
  );
}

export function InCode({ group, kind }: { group: string; kind?: string }) {
  const board = useBoard();
  if (kind) {
    const page = pages.find((p) => p.kind === kind);
    return page ? (
      <KindPage key={kind} page={page} />
    ) : (
      <p className="text-muted">No shown kind is named {kind}.</p>
    );
  }
  const inGroup = pages.filter((p) => slugOf(p.group) === group);
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <Header title={inGroup[0]?.group ?? group} />
      <ul className="m-0 flex list-none flex-col p-0">
        {inGroup.map((p) => (
          <li key={p.kind}>
            <a
              className="flex items-baseline justify-between gap-3 py-2.5 text-fg no-underline shadow-[inset_0_-1px_var(--line)] hover:text-muted"
              href={kindHrefOf(p)}
            >
              <span>{p.kind}</span>
              <StatusChip status={statusOf(p, board)} />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
