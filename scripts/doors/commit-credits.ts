import { z } from "zod";

import { runGhOrExit } from "./door-helpers";

/** A commit's author: the GitHub account behind it, when GitHub knows one, and the name the commit claims. */
const COMMIT_AUTHOR = z.object({
  id: z.number().nullable(),
  login: z.string().nullable(),
  name: z.string().nullable(),
});
type CommitAuthor = z.infer<typeof COMMIT_AUTHOR>;

const LOGIN = /^[\w-]+(?:\[bot\])?$/u;
const NOT_NAME = /[^\p{L}\p{M} .'-]+/gu;
const NAME_MAX = 60;
const BOT_OPENER = /^app\/(?<bot>.+)$/u;

/**
 * The claimed name is a stranger's text: only a name's own characters stay, so it opens no line and forms no address.
 * No digit either: "fixes GH-12" would close an issue on main.
 */
const plainNameOf = (claimed: string): string => {
  // NFKC: a full-width "＠" is an address's too.
  const name = claimed.normalize("NFKC");
  return name.includes("@")
    ? ""
    : Array.from(name.replaceAll(NOT_NAME, " ").replaceAll(/ +/gu, " ").trim())
        .slice(0, NAME_MAX)
        .join("")
        .trim();
};

/**
 * The squash is the PR opener's alone: a line for each other commit author. An account gets GitHub's `Co-authored-by`
 * with its noreply address, made from its id and login; without one the author is named, never with an address
 * (`Also-by`, one word, so git still reads the block as trailers).
 */
export const creditLinesOf = (
  authors: CommitAuthor[],
  opener: string
): string[] => {
  // `gh pr view` names a bot "app/x", its commits "x[bot]".
  const openerLogin = opener.replace(BOT_OPENER, "$<bot>[bot]").toLowerCase();
  return [
    ...new Set(
      authors.flatMap(({ id, login, name }: CommitAuthor): string[] => {
        if (login?.toLowerCase() === openerLogin) {
          return [];
        }
        if (login !== null && LOGIN.test(login) && Number.isSafeInteger(id)) {
          return [
            `Co-authored-by: ${login} <${id}+${login}@users.noreply.github.com>`,
          ];
        }
        const plain = plainNameOf(name ?? "");
        return [
          plain === ""
            ? "Also-by: an author without a GitHub account"
            : `Also-by: ${plain}`,
        ];
      })
    ),
  ];
};

/** The PR's commit authors, as GitHub links them to accounts. */
export const readCommitAuthors = (
  pr: number,
  repository: string
): CommitAuthor[] =>
  runGhOrExit([
    "api",
    "--paginate",
    `repos/${repository}/pulls/${pr}/commits`,
    "--jq",
    ".[] | {id: .author.id, login: .author.login, name: .commit.author.name} | @json",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line: string): CommitAuthor => COMMIT_AUTHOR.parse(JSON.parse(line)));
