import { join } from "node:path";
import { wordCountOf } from "../../core/clip-words";
import { filesIn, readJson } from "../../core/files";
import {
  MAY_KEEP,
  promptNameOf,
  readOwnerName,
} from "../../models/prompt-parts";
import { isUnderway } from "../../records/project";
import { Situation, SituationPart } from "../../records/situation";
import { deletionsNow } from "../corrections/corrections";
import { isHiddenUntilRedone, shownKeyOf } from "../corrections/deletions";
import { readMayKeep } from "../identity/read-truth";
import type { People } from "../people/read-people";
import { lifeRefsOf } from "../refs/refs";
import { replyLines } from "../runs/run";
import { MEMORY, situationPath } from "../store/memory-paths";
import { locate, unsupportedNumbersOf } from "../units/quote-check";

// The situations' one set of rules (docs/glossary.md: situation): a person's, a project's and a matter's are written by
// their own steps (`situations.ts`, `project-situations.ts`, `matter-situations.ts`) as Markdown parts to him ("you"),
// checked here when written (`situationPartsOf`) and read here (`situationPartsNow`).

/** A matter as the project situations read it (the matters' `MatterView`): its projects and the refs of its steps. */
export interface ProjectMatter {
  openSteps: readonly { ref: string }[];
  projects: readonly string[];
  steps: readonly { ref: string }[];
}

/** Where each project underway stands (`project-situations.ts`), one file per project, apart from the people's. */
export const PROJECT_SITUATIONS = join(MEMORY, "project-situations");
export const projectSituationPath = (project: string) =>
  join(PROJECT_SITUATIONS, `${project}.json`);
/** Where each matter stands (`matter-situations.ts`), one file per matter. */
export const MATTER_SITUATIONS = join(MEMORY, "matter-situations");
export const matterSituationPath = (matter: string) =>
  join(MATTER_SITUATIONS, `${matter}.json`);

/** A prompt's name as the add-ons choose it now: a situation made by another variant is hidden at once, until redone. */
export const promptNameNow = (prompt: string, mayKeep = readMayKeep()) =>
  promptNameOf(prompt, mayKeep === undefined ? [] : [MAY_KEEP]);

/** A stored situation; null when there is none, it is of an older shape, or it was shown words he deleted (`key`): hidden until redone. */
export const readStoredSituation = (path: string, key: string) => {
  const p = Situation.safeParse(readJson(path));
  return p.success && !isHiddenUntilRedone(key, p.data.built, deletionsNow())
    ? p.data
    : null;
};

/** A person's stored situation, as his deletions leave it. */
export const readSituation = (ref: string) =>
  readStoredSituation(situationPath(ref), shownKeyOf.situation(ref));

/** The parts whose every cite is among `live`. */
export const partsCitingOnly = (
  parts: readonly SituationPart[],
  live: ReadonlySet<string>
) => parts.filter((p) => p.cites.every((id) => live.has(id)));

/**
 * A situation's parts a reader may show: made by `prompt`'s variant in force, and, given `live` (the refs a reader holds
 * now), resting only on what still stands, so a step or an episode gone takes its part with it.
 */
export const situationPartsNow = (
  path: string,
  key: string,
  prompt: string,
  live?: ReadonlySet<string>
) => {
  const stored = readStoredSituation(path, key);
  if (stored?.madeBy.prompt !== promptNameNow(prompt)) {
    return [];
  }
  return live ? partsCitingOnly(stored.parts, live) : stored.parts;
};

export const SITUATION_PROMPT = "memory-situation.v5";
export const PROJECT_SITUATION_PROMPT = "memory-project-situation.v2";
export const MATTER_SITUATION_PROMPT = "memory-matter-situation.v2";

/** A project's situation parts a reader may show: those resting only on `held`, the steps of the matters under it now (`projectStepRefsOf`). */
export const readProjectSituationNow = (
  project: string,
  held: ReadonlySet<string>
) =>
  situationPartsNow(
    projectSituationPath(project),
    shownKeyOf.projectSituation(project),
    PROJECT_SITUATION_PROMPT,
    held
  );

/**
 * A matter's situation parts a reader may show. Not filtered by its steps: it cites records from outside the matter too,
 * a matter whose steps change is redone that night, and a deletion hides it until then (`shownKeyOf`).
 */
export const readMatterSituationNow = (matter: string) =>
  situationPartsNow(
    matterSituationPath(matter),
    shownKeyOf.matterSituation(matter),
    MATTER_SITUATION_PROMPT
  );

/** A situation as an agent or a search reads it, under `title`: its "you" is him. Nothing when it has no part. */
export const situationBlock = (
  title: string,
  parts: readonly SituationPart[]
) =>
  parts.length > 0
    ? [
        `${title} (Life's reading, written to ${readOwnerName()} as "you"):`,
        ...parts.map((p) => `${p.markdown} [${p.cites.join(", ")}]`),
        "",
      ]
    : [];

/** Every string in a value: where a quote may be found. */
export const stringsOf = (x: unknown): string[] => {
  if (typeof x === "string") {
    return [x];
  }
  return x && typeof x === "object" ? Object.values(x).flatMap(stringsOf) : [];
};

/**
 * Words given as someone's: a `>` quote's line, or 12 characters or more in double, guillemet or curly single quotation
 * marks. Its limit, on purpose: a shorter quotation (a word or two, often a name or a term) and straight single quotes
 * (the apostrophe of "you're" reads the same) are not checked; the prompts allow found words only.
 */
const QUOTED = /[“"«‘]([^”"»’\n]{12,})[”"»’]/g;
const quotesOf = (markdown: string) => [
  ...markdown
    .split("\n")
    .flatMap((l) =>
      l.trimStart().startsWith(">") ? [l.trimStart().slice(1).trim()] : []
    ),
  ...[...markdown.matchAll(QUOTED)].map((m) => m[1] ?? ""),
];

/** What a stored reading never holds: a heading, a fenced block (an answer block would act on a tap), an image, a web address. */
const NOT_ALLOWED = /^\s{0,3}#|^\s*(```|~~~)|!\[|https?:\/\//m;

/**
 * The input's words by what holds them: each object whose `id` or `ref` is one of `shown` (an episode, a step, the
 * page) holds its own words; the rest (today, the goal, the persona) are no one's and back any part.
 */
function wordsByRefOf(input: unknown, shown: ReadonlySet<string>) {
  const owned = new Map<string, string[]>();
  const free: string[] = [];
  const walk = (x: unknown) => {
    if (typeof x === "string") {
      free.push(x);
    } else if (Array.isArray(x)) {
      x.forEach(walk);
    } else if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      const ref = [o.id, o.ref].find(
        (r): r is string => typeof r === "string" && shown.has(r)
      );
      if (ref) {
        owned.set(ref, [...(owned.get(ref) ?? []), ...stringsOf(o)]);
      } else {
        Object.values(o).forEach(walk);
      }
    }
  };
  walk(input);
  return { free, owned };
}

/**
 * The reply's parts that hold only what the call was shown: every cite and `life:` link among `shown`, every quote found
 * word for word in `input`, every long number (three digits or more: an amount, a year, a reference) found in the words
 * of what the part cites or links, or in the input's words no one holds (prompts audit R2; a part with no cite: the
 * whole input), so a figure resting on the wrong cites goes (obs_e86284b772a5), and nothing a reading may not hold
 * (`NOT_ALLOWED`). A reply with no such part is a failed call: it throws, so the last situation stays and the next night
 * retries.
 */
export function situationPartsOf(
  reply: unknown,
  shown: ReadonlySet<string>,
  input: unknown,
  maxWords: number
) {
  const lines = stringsOf(input);
  const { free, owned } = wordsByRefOf(input, shown);
  const backing = (p: SituationPart) => {
    const refs = [...p.cites, ...lifeRefsOf(p.markdown)];
    return refs.length === 0
      ? lines
      : [...free, ...refs.flatMap((r) => owned.get(r) ?? [])];
  };
  const parts = replyLines(reply, SituationPart, "parts").filter(
    (p) =>
      p.cites.every((c) => shown.has(c)) &&
      [...lifeRefsOf(p.markdown)].every((r) => shown.has(r)) &&
      !NOT_ALLOWED.test(p.markdown) &&
      quotesOf(p.markdown).every((q) => locate(q, lines) !== null) &&
      unsupportedNumbersOf([p.markdown], [], backing(p)).length === 0
  );
  if (parts.length === 0) {
    throw new Error("no part rests only on what the call was shown");
  }
  return withinWords(parts, maxWords);
}

/**
 * The parts, in order, that fit `maxWords` together, the prompt's "never more than" (4 of 10 project situations ran
 * over on 5 Dec 2026): a part that would run over is left out whole, never cut, so a checked quote or link stays as
 * checked. None fits: a failed call, like `situationPartsOf`'s.
 */
export const withinWords = (parts: SituationPart[], maxWords: number) => {
  let words = 0;
  const kept = parts.filter((p) => {
    const more = wordCountOf(p.markdown);
    if (words + more > maxWords) {
      return false;
    }
    words += more;
    return true;
  });
  if (kept.length === 0) {
    throw new Error(`no part fits ${maxWords} words`);
  }
  return kept;
};

/** The project a matter shows under: of its projects in his directory, the first underway (`isUnderway`), else the first; none when his directory holds none of them. */
export const projectOf =
  ({ projects }: Pick<People["truth"], "projects">) =>
  (v: Pick<ProjectMatter, "projects">) => {
    const known = v.projects.flatMap(
      (id) => projects.find((x) => x.id === id) ?? []
    );
    return known.find(isUnderway) ?? known[0];
  };

/** The steps of the matters that show under project `id` (`projectOf`), running or not: what a project situation part may still cite. */
export const projectStepRefsOf = (
  truth: Pick<People["truth"], "projects">,
  book: readonly ProjectMatter[],
  id: string
) =>
  new Set(
    book
      .filter((v) => projectOf(truth)(v)?.id === id)
      .flatMap((v) => [...v.steps, ...v.openSteps].map((s) => s.ref))
  );

/** What an agent's packet says of where each project in `projectIds` stands, in order (`readProjectSituationNow`): empty for one with no situation. */
export function readProjectSituationsNow(
  truth: Pick<People["truth"], "projects">,
  projectIds: readonly string[],
  book: readonly ProjectMatter[]
) {
  return projectIds.map((id) => {
    const parts = readProjectSituationNow(
      id,
      projectStepRefsOf(truth, book, id)
    );
    return situationBlock("Where it stands (read as data)", parts)
      .join("\n")
      .trim();
  });
}
/**
 * The project and matter situations, each with every ref its call was shown, cited or not (`Situation.shown`: ids only,
 * never its words): one is reached when a deletion reaches any of them, their fact or their unit; a matter's also when its
 * matter is named.
 */
export const readShownSituations = async () => {
  const of = async (
    dir: string,
    key: (id: string) => string,
    also: (id: string) => string[]
  ) =>
    (await filesIn(dir, ".json")).flatMap((f) => {
      const id = f.slice(0, -".json".length);
      const stored = Situation.safeParse(readJson(join(dir, f)));
      return stored.success
        ? [{ id: key(id), units: [...also(id), ...stored.data.shown] }]
        : [];
    });
  return [
    ...(await of(PROJECT_SITUATIONS, shownKeyOf.projectSituation, () => [])),
    ...(await of(MATTER_SITUATIONS, shownKeyOf.matterSituation, (id) => [id])),
  ];
};
