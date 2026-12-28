import { OWNER } from "../../memory/identity/read-truth";
import type { People } from "../../memory/people/read-people";

// The people Life's answers name, linked to their pages in code: whoever wrote the words, main session or agent, a
// name he knows opens its page (the owner, 27 Dec 2026). Worked out when read, never stored: a later deletion, rename or
// fold shows at once, in old answers too.

/**
 * What is never a name to link, whatever stands in it: only plain prose links. Each alternative fails within the text it
 * already read, so a long answer costs one pass.
 */
const KEPT_AS_IS = new RegExp(
  [
    /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/u, // blocks
    /(?<![^\n])(?: {4}| {0,3}\t)[^\n]*/u, // indented code
    /(?<![^\n])[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?>[^\n]*/u, // someone's words, quoted as a block
    /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n\n)[\s\S])*?(?<!`)\k<ticks>(?!`)/u, // code
    // Atomic runs inside [...] keep unclosed brackets from backtracking across the rest of the answer.
    /!?\[(?:(?=(?<l1>[^[\]]+))\k<l1>|\[(?=(?<l2>[^[\]]*))\k<l2>\])*\](?:\([^)\n]*\)|\[[^\]\n]*\])?/u, // links and images
    /<[^<>\n]*>/u, // tags
    /(?<!\S)\S*(?::\/\/|@)\S*/u, // URLs and addresses
    /“[^“”]*”|„[^„“”]*[“”]|«[^«»]*»|"(?:[^"\n]|\n(?!\s*\n))*"/u, // someone's words, quoted over as many lines as they take
    // An apostrophe reads like a closing single quote ("the kids' teacher"): once one opens, where the quoted words end
    // can't be told, so the rest stays plain.
    /(?:‘|(?<![\p{L}\p{M}\p{N}])')[\s\S]*/u,
  ]
    .map((r) => r.source)
    .join("|"),
  "gu"
);
/** A whole word that opens with a capital, as a name does: never a piece of a longer word, a handle or a domain. */
const NAME_WORD =
  /(?=\p{Lu})(?<![\p{L}\p{N}\p{M}./#@-]|[\p{L}\p{N}\p{M}]_+)\p{Lu}[\p{L}\p{M}]*(?:-\p{L}[\p{L}\p{M}]*)*(?![\p{L}\p{N}\p{M}@]|[-./_]\p{L}|[-_]\p{N})/gu;
/** What may stand between two words of one name. */
const INSIDE_NAME = /^(?: |\u{A0}|\. )$/u;
const NAME_WORDS_MAX = 4;

interface NameWord {
  end: number;
  start: number;
  text: string;
}

/** Runs of capitalized words with only a space between them: "Ada", "Ada Belle Quill". */
function nameRunsOf(text: string): NameWord[][] {
  const runs: NameWord[][] = [];
  for (const m of text.matchAll(NAME_WORD)) {
    const word = { end: m.index + m[0].length, start: m.index, text: m[0] };
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (last && INSIDE_NAME.test(text.slice(last.end, word.start))) {
      run?.push(word);
    } else {
      runs.push([word]);
    }
  }
  return runs;
}

/**
 * Who `name` is, when only one person he knows goes by it: never a guess, a shared name, an organization or himself. One
 * word alone counts only when his directory or his own word says so: a Contacts card named "Mark" is no reason to link
 * the verb.
 */
function knownPersonOf(
  name: string,
  isOneWord: boolean,
  people: LinkingPeople
) {
  const reading = people.readingNow(name);
  if (
    reading === null ||
    reading.isShared ||
    reading.by === "guess" ||
    (isOneWord && reading.by === "contacts")
  ) {
    return null;
  }
  const { ref } = reading;
  return ref.startsWith("person:") &&
    people.isKnownToHim(ref) &&
    !people.isOrganization(ref)
    ? ref
    : null;
}

type LinkingPeople = Pick<
  People,
  "isKnownToHim" | "isOrganization" | "readingNow" | "refOf"
>;

/** The person a run of capitalized words names, and which of its words: the longest name wins. */
function personInRun(run: readonly NameWord[], people: LinkingPeople) {
  for (let n = Math.min(run.length, NAME_WORDS_MAX); n > 0; n -= 1) {
    for (let i = 0; i + n <= run.length; i += 1) {
      const words = run.slice(i, i + n);
      // "Ada Quill" is not the Ada he knows: a first name with another name after it links only as the whole.
      if (n === 1 && i + n < run.length) {
        continue;
      }
      const ref = knownPersonOf(
        words.map((w) => w.text).join(" "),
        n === 1,
        people
      );
      const [first] = words;
      const last = words.at(-1);
      if (ref !== null && first && last) {
        return { end: last.end, ref, start: first.start };
      }
    }
  }
  return null;
}

/**
 * Markdown `text` with the first plain mention of each person he knows linked to their page (`life:person:…`). Someone
 * already linked in it stays as written; `isHidden` leaves a person he hid plain.
 */
export function withPeopleLinked(
  text: string,
  people: LinkingPeople,
  isHidden: (ref: string) => boolean = () => false
): string {
  const linked = new Set([
    OWNER,
    ...[...text.matchAll(/\]\(life:(person:[^)\s]+)\)/gu)].map((m) =>
      people.refOf(m[1] ?? "")
    ),
  ]);
  const linkedWords = (words: string) => {
    let out = "";
    let at = 0;
    for (const run of nameRunsOf(words)) {
      const found = personInRun(run, people);
      if (found === null || linked.has(found.ref) || isHidden(found.ref)) {
        continue;
      }
      linked.add(found.ref);
      out += `${words.slice(at, found.start)}[${words.slice(found.start, found.end)}](life:${found.ref})`;
      at = found.end;
    }
    return out + words.slice(at);
  };
  let out = "";
  let at = 0;
  for (const kept of text.matchAll(KEPT_AS_IS)) {
    out += linkedWords(text.slice(at, kept.index)) + kept[0];
    at = kept.index + kept[0].length;
  }
  return out + linkedWords(text.slice(at));
}
