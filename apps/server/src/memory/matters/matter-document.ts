import { sliceWellFormedOf } from "../../core/clip-words";
import type { MatterNow } from "../../records/matter-event";
import {
  activeWaitsOfMatter,
  MatterWatch,
  titleOfMatter,
} from "../../records/matter-event";
import type { WaitFilter, WaitSchedule } from "../../records/registered-agent";
import { eventFilterOf } from "../../records/registered-agent";

const MAX_WATCH_TRIGGERS = 20;
const tagOf = (prefix: string, value?: string, suffix = ""): string =>
  value !== undefined && value.length > 0 ? prefix + value + suffix : "";
const optField = (key: string, value?: string): Record<string, string> =>
  value !== undefined && value.length > 0 ? { [key]: value } : {};

/** An agent wait as a canonical Matter watch (full EventFilter incl. places, standing triggers, time-only fallbacks, anchors, stepId). Pure. */
const matterWatchOf = (wait: {
  afterRef?: string;
  effectiveAt?: string;
  events: readonly WaitFilter[];
  fallbackReason?: string;
  origin?: "standing" | "inferred";
  reason: string;
  schedule?: WaitSchedule;
  scheduleZone?: string;
  stepId?: string;
  until?: string;
}): MatterWatch | undefined => {
  const capped = wait.events.slice(0, MAX_WATCH_TRIGGERS);
  const standingTriggers = capped
    .filter((f) => f.standing === true)
    .map(eventFilterOf);
  const parsed = MatterWatch.safeParse({
    ...optField("afterRef", wait.afterRef),
    ...optField("effectiveAt", wait.effectiveAt),
    ends: false,
    expects: wait.reason,
    ...optField("fallbackReason", wait.fallbackReason),
    ...optField("origin", wait.origin),
    ...(wait.schedule === undefined ? {} : { schedule: wait.schedule }),
    ...optField("scheduleZone", wait.scheduleZone),
    ...(standingTriggers.length > 0 ? { standingTriggers } : {}),
    ...optField("stepId", wait.stepId),
    triggers: capped.map(eventFilterOf),
    ...optField("until", wait.until),
  });
  return parsed.success ? parsed.data : undefined;
};

/** Prose lines written by a model on a matter, for long-number grounding checks. Pure. */
const writtenLinesOfMatter = (m: {
  goal?: string;
  nextStep?: { text?: string; waitsOn?: string } | null;
  steps?: readonly { text?: string }[];
  title?: string;
  unknowns?: readonly string[];
  watch?: { expects?: string } | null;
}): string[] =>
  [
    m.title,
    m.goal,
    m.nextStep?.text,
    m.nextStep?.waitsOn,
    m.watch?.expects,
    ...(m.unknowns ?? []),
    ...(m.steps ?? []).map((s) => s.text),
  ].filter((x): x is string => x !== undefined && x.length > 0);

/** A line without its heading marks, bold, case or spacing, to tell the same words. Pure. */
const plainLineOf = (line: string): string =>
  line
    .replace(/^#+\s*/, "")
    .replaceAll("**", "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** `body` without the lines it opens with that repeat `printed`, the title and goal above it. Pure. */
const bodyBeyond = (body: string, printed: readonly string[]): string => {
  const said = new Set(["", ...printed.map(plainLineOf)]);
  const lines = body.split("\n");
  const first = lines.findIndex((line) => !said.has(plainLineOf(line)));
  return first === -1 ? "" : lines.slice(first).join("\n");
};

/**
 * Renders the durable working Markdown document for `m` (deletion-safe; shared by `read_matter` and fresh turns). When its
 * open steps' words together pass `openStepChars`, each is cut to an equal share: every step, its owner and due stay. Pure.
 */
const renderMatterDocument = (
  m: MatterNow,
  openStepChars = Number.POSITIVE_INFINITY
): string => {
  const sections: string[] = [`# ${titleOfMatter(m)}`, `Goal: ${m.goal}`];
  if (m.body !== undefined && m.body.length > 0 && m.bodySuppressed !== true) {
    const body = bodyBeyond(m.body, [...sections, m.goal]);
    if (body.length > 0) {
      sections.push(body);
    }
  }
  if (m.ownerNotes !== undefined && m.ownerNotes.length > 0) {
    sections.push(
      `## Owner corrections\n${m.ownerNotes.map((n) => `- ${n.text}`).join("\n")}`
    );
  }
  const openSteps = m.steps.filter((s) => s.ending === undefined);
  if (openSteps.length > 0) {
    const words = openSteps.map((s) => s.text ?? s.id);
    const isLong = words.join("").length > openStepChars;
    const share = Math.floor(openStepChars / openSteps.length);
    const lines = openSteps.map((s, i) => {
      const text = words[i] ?? s.id;
      const shown =
        isLong && text.length > share
          ? `${sliceWellFormedOf(text, share)}…`
          : text;
      return `- [${s.owes}] ${shown}${tagOf(" (due ", s.due, ")")}`;
    });
    sections.push(`## Open steps\n${lines.join("\n")}`);
  }
  const waits = activeWaitsOfMatter(m);
  if (waits.length > 0) {
    const lineOf = ([key, w]: (typeof waits)[number]): string => {
      const prefix = key === "default" ? "" : `[${key}] `;
      return `${prefix}${w.expects}${tagOf(" (from ", w.who, ")")}${tagOf(" — fallback ", w.until)}${tagOf(" (", w.fallbackReason, ")")}`;
    };
    const body =
      waits.length === 1 && waits[0]?.[0] === "default"
        ? lineOf(waits[0])
        : waits.map((entry) => `- ${lineOf(entry)}`).join("\n");
    sections.push(`## Waiting\n${body}`);
  }
  if (m.control === "owner") {
    sections.push(
      `## Control\nOwner is handling this directly${tagOf(" (since ", m.heldSince, ")")}.`
    );
  }
  const deadlineLine = tagOf("Deadline: ", m.deadline ?? undefined);
  if (deadlineLine.length > 0) {
    sections.push(deadlineLine);
  }
  if (m.unknowns !== undefined && m.unknowns.length > 0) {
    sections.push(
      `## Open questions\n${m.unknowns.map((u) => `- ${u}`).join("\n")}`
    );
  }
  return sections.join("\n\n");
};

export { matterWatchOf, renderMatterDocument, writtenLinesOfMatter };
