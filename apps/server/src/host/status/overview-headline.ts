import type { Overview, OverviewNode } from "../../wire/overview";
import { countWordsOf, listOf } from "./overview-words";

// The window's first two lines, from its nodes alone: what is wrong first, in the order it matters, else what came in.

export interface HeadlineRead {
  /** This computer's node: broken only while Life is half started. */
  computer?: OverviewNode;
  hasBrokenTools?: boolean;
  /** Life never reviewed a day yet. */
  isNew: boolean;
  /** Life's own watcher stopped: nothing new is noticed at all, so it comes first. */
  isWatcherStopped: boolean;
  life: readonly OverviewNode[];
  sources: readonly OverviewNode[];
  /** Today's amounts that could be read; each absent when it could not. */
  today: { emails?: number; messages?: number; speech?: string };
}

const ORDERED_LIFE = new Set(["memory", "ai", "agents", "phone-app", "backup"]);

const inOrder = (r: HeadlineRead) => {
  const lifeNode = (id: string) => r.life.filter((n) => n.id === id);
  return [
    ...(r.isWatcherStopped ? lifeNode("memory") : []),
    ...lifeNode("ai"),
    ...r.sources.filter((n) => n.id !== "voice"),
    ...r.sources.filter((n) => n.id === "voice"),
    ...(r.isWatcherStopped ? [] : lifeNode("memory")),
    ...lifeNode("agents"),
    ...r.life.filter((n) => !ORDERED_LIFE.has(n.id)),
    ...lifeNode("phone-app"),
    ...lifeNode("backup"),
  ];
};

const uncheckedLineOf = (unknown: readonly OverviewNode[]) =>
  unknown.length === 0
    ? undefined
    : `Life couldn’t check ${
        unknown.length > 3
          ? countWordsOf(unknown.length, "thing")
          : listOf(unknown.map((n) => n.name))
      } just now.`;

/** What one broken node means for him, beyond its name. */
const consequenceOf = (n: OverviewNode) =>
  n.action?.does.kind === "sign_in"
    ? `New ${n.id === "gmail" ? "emails" : "messages"} come in once you sign in again.`
    : n.status;

function todayLineOf({ emails, messages, speech }: HeadlineRead["today"]) {
  const parts = [
    ...(messages !== undefined && messages > 0
      ? [countWordsOf(messages, "message")]
      : []),
    ...(emails !== undefined && emails > 0
      ? [countWordsOf(emails, "email")]
      : []),
    ...(speech !== undefined && speech !== "" ? [`${speech} of speech`] : []),
  ];
  if (parts.length > 0) {
    return `Today: ${listOf(parts)}.`;
  }
  // "Nothing" is said only of what was all counted.
  return [emails, messages, speech].includes(undefined)
    ? "Everything works."
    : "Everything works. Nothing new yet today.";
}

export function headlineOf(
  r: HeadlineRead
): Pick<Overview, "detail" | "headline" | "needsHim"> {
  // Half started, the phone reaches next to nothing: nothing else he could fix matters first.
  if (r.computer?.health === "broken") {
    return {
      detail: r.computer.line,
      headline: r.computer.status,
      needsHim: r.computer.id,
    };
  }
  const nodes = inOrder(r);
  const broken = nodes.filter((n) => n.health === "broken");
  const unchecked = uncheckedLineOf(
    nodes.filter((n) => n.health === "unknown")
  );
  const [first] = broken;
  if (first && broken.length > 1) {
    return {
      detail: [`Start with ${first.name}.`, unchecked]
        .filter((x) => x !== undefined)
        .join(" "),
      headline: `${broken.length} things need you`,
      needsHim: first.id,
    };
  }
  if (first) {
    return {
      detail: `${unchecked ?? "Everything else works."} ${consequenceOf(first)}`,
      headline:
        first.id === "agents" && r.hasBrokenTools === true
          ? "Some agent tools don’t work"
          : first.id === "agents" && first.line === "Browser broken"
            ? "Life’s browser failed verification"
            : first.id === "agents" && first.line === "CLI missing"
              ? "Agent CLI not installed"
              : first.id === "agents" && first.line === "Not ready"
                ? "Agent AI not ready"
                : first.id === "ai"
                  ? "AI usage needs you"
                  : first.id === "memory" && first.line === "Mail failed"
                    ? "Nightly report email failed"
                    : `${first.name} stopped`,
      needsHim: first.id,
    };
  }
  if (unchecked !== undefined) {
    return { detail: unchecked, headline: "No problem found", needsHim: null };
  }
  if (r.isNew) {
    const more = r.sources.filter((n) => n.health === "off").length;
    return {
      detail:
        more === 0
          ? "Everything is connected."
          : `Connect more on the left, any time. ${more} to choose from.`,
      headline: "Life is ready",
      needsHim: null,
    };
  }
  return {
    detail: todayLineOf(r.today),
    headline: "All good",
    needsHim: null,
  };
}
