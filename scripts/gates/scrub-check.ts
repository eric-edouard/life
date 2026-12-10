// Fails if a credential (a private key, an API key or token, a bearer header) or a name, phone, email, handle or chat id
// from his truth/ appears in a tracked file of the current repo (`bun run check`), limited to the git pathspecs given as
// arguments. The credential pass always runs and prints only paths; the personal pass skips when his data is absent
// (other machines). `--mask` copies stdin to stdout with credentials masked: logs and failure mails go through it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { git } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import {
  handlesOf,
  loadTruth,
} from "@life/server/src/memory/identity/read-truth";
import { parseArgsOrThrow } from "../shared/script-cli";

const WORDS = "/usr/share/dict/words";
const NOT_A_NAME = /[(\d]/;
const PHONE = /^\+?\d+$/;
// One source for git grep's PCRE and JavaScript's RegExp.
const CREDENTIAL_SOURCE = [
  "-----BEGIN [A-Z ]*PRIVATE KEY-----",
  "\\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}",
  "\\bgh[pousr]_[A-Za-z0-9]{30,}",
  "\\bAKIA[0-9A-Z]{16}\\b",
  "\\b[Bb]earer\\s+[A-Za-z0-9._~+/-]{30,}=*",
  "\\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}", // Resend
  "\\bFlyV1 [A-Za-z0-9_+/=,-]{40,}|\\bfo1_[A-Za-z0-9_-]{30,}", // Fly
  "\\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}", // Stripe
  "\\bxox[abprs]-[A-Za-z0-9-]{20,}", // Slack
  "\\bAIza[0-9A-Za-z_-]{35}\\b", // Google
  "\\bnpm_[A-Za-z0-9]{36}\\b", // npm
].join("|");
const CREDENTIAL = new RegExp(CREDENTIAL_SOURCE, "g");
// Made-up keys a test reads (never real ones). Only shrinks.
const FAKE_CREDENTIALS = [
  "apps/server/src/host/processes/voice.test.ts",
  "apps/voice/apps/server/src/mac/mac-llm.test.ts",
];

/** `text` with every credential-shaped string replaced. */
export const maskCredentials = (text: string) =>
  text.replace(CREDENTIAL, "[credential]");

/** The tracked files (under `pathspecs`) holding a credential-shaped string, fakes left out. */
export function readCredentialFiles(pathspecs: string[]) {
  const grep = git(".", [
    "grep",
    "-I",
    "-l",
    "-P",
    "-e",
    CREDENTIAL_SOURCE,
    "--",
    ...pathspecs,
  ]);
  if (grep.exitCode > 1) {
    throw new Error(`scrub: git grep failed: ${grep.stderr.toString()}`);
  }
  return grep.stdout
    .toString()
    .split("\n")
    .filter((f) => f && !FAKE_CREDENTIALS.includes(f));
}

async function scrub(pathspecs: string[]) {
  const leaked = readCredentialFiles(pathspecs);
  if (leaked.length > 0) {
    console.error(`scrub: credentials in\n${leaked.join("\n")}`);
    process.exit(1);
  }
  if (!existsSync(join(OWNER_DATA_DIR, "truth"))) {
    console.log(
      `scrub: no credentials; personal pass skipped, no ${OWNER_DATA_DIR}/truth`
    );
    return;
  }
  const { people, chats } = await loadTruth();
  const english = new Set(
    existsSync(WORDS)
      ? (await Bun.file(WORDS).text()).toLowerCase().split("\n")
      : []
  );
  /** A surname: the last word of a full name ("Ann Smith", not "Shop (team)"), unless it is an English word. */
  const surname = (name: string) => {
    const last = name.split(" ").at(-1) ?? "";
    const plain = name.includes(" ") && !NOT_A_NAME.test(name);
    return plain && !english.has(last.toLowerCase()) ? [last] : [];
  };
  /** A phone matches with or without its "+" and spaces, dots or dashes between digits. */
  const term = (t: string) =>
    PHONE.test(t)
      ? t.replace("+", "").split("").join("[ .-]?")
      : RegExp.escape(t);
  const terms = new Set(
    [
      ...people.flatMap((p) => [p.name, ...p.aliases, ...surname(p.name)]),
      ...people.flatMap(handlesOf),
      ...chats.flatMap((c) => [c.id, c.whatsapp ?? ""]),
    ].filter((t) => t.length > 2)
  );
  const pattern = `(?<![\\p{L}\\d])(${[...terms].map(term).join("|")})(?![\\p{L}\\d])`;
  // git grep reads the tracked text files (binaries skipped); exit 1 means no match.
  const grep = git(".", [
    "grep",
    "-I",
    "-n",
    "-o",
    "-P",
    pattern,
    "--",
    ...pathspecs,
  ]);
  if (grep.exitCode > 1) {
    throw new Error(`scrub: git grep failed: ${grep.stderr.toString()}`);
  }
  const hits = grep.stdout.toString().trim();
  if (hits) {
    console.error(`scrub: personal traces\n${hits}`);
    process.exit(1);
  }
  console.log(`scrub: clean (${terms.size} terms, no credentials)`);
}

if (import.meta.main) {
  const { positionals, values } = parseArgsOrThrow({
    allowPositionals: true,
    options: { mask: { type: "boolean" } },
  });
  if (values.mask) {
    process.stdout.write(maskCredentials(await Bun.stdin.text()));
  } else {
    await scrub(positionals);
  }
}
