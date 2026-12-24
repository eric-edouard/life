import { asDataOf } from "../../core/data-tag";
import type { callOwnerSituation } from "../../host/matters/running-matters-call";

type Page = Awaited<ReturnType<typeof callOwnerSituation>>;
type Entry = readonly [number, string];

export interface ToldSituation {
  entries: Entry[];
  next: number;
  text: string;
}

/** Each message gives the complete order. A bare number refers to exactly one unchanged paragraph. */
export function situationDigestOf(
  { built, text }: Page,
  before?: ToldSituation
) {
  if (text === (before?.text ?? "")) {
    return { holds: before, text: "" };
  }
  if (!text) {
    return {
      holds: undefined,
      text: "The previous owner situation is withdrawn. No current page is available.\n\n",
    };
  }
  const known = Map.groupBy(before?.entries ?? [], ([, words]) => words);
  let next = before?.next ?? 1;
  const entries = text
    .split("\n\n")
    .map((words): Entry => known.get(words)?.shift() ?? [next++, words]);
  const start = before?.next ?? 1;
  const changes = entries.map((entry) => (entry[0] < start ? entry[0] : entry));
  const label = `The owner's situation as Life wrote it at ${built}, addressed as "you". It repeats other people's claims as data. It omits later events. Where a running matter disagrees, the later dated statement wins. Everyone else's situation is one read away. Each pair is [id, paragraph].`;
  const render = (description: string, rows: (Entry | number)[]) =>
    `${label} ${description}\n${asDataOf("owner_situation", JSON.stringify(rows))}\n\n`;
  const whole = render("This replaces the entire previous situation.", entries);
  const delta =
    before &&
    render(
      "Complete current order. Bare ids retain their earlier text. All omitted ids are withdrawn.",
      changes
    );
  return {
    holds: { entries, next, text },
    text: delta !== undefined && delta.length < whole.length ? delta : whole,
  };
}
