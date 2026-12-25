// Fails if a credential (a private key, an API key or token, a bearer header) or a name, phone, email, handle or chat id
// from his truth/ appears in a tracked file of the current repo (`bun run check`), limited to the git pathspecs given as
// arguments. The credential pass always runs and prints only paths; the personal pass skips when his data is absent
// (other machines). `--mask` copies stdin to stdout with credentials masked: logs and failure mails go through it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { git } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import {
  handlesOf,
  loadTruth,
} from "@life/server/src/memory/identity/read-truth";

import { parseScriptArgs } from "../shared/script-cli";

const DICTIONARY_PATH = "/usr/share/dict/words";
const NOT_A_NAME = /[(\d]/u;
const PHONE = /^\+?\d+$/u;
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
  "\\bhf_[A-Za-z0-9]{20,}", // Hugging Face
  "\\bnpm_[A-Za-z0-9]{36}\\b", // npm
  "\\bops_[A-Za-z0-9_-]{40,}\\b", // 1Password service account
].join("|");
const PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu;
const CREDENTIAL = new RegExp(CREDENTIAL_SOURCE, "g");

/** `text` with every credential-shaped string replaced. */
export const maskCredentials = (text: string): string =>
  text.replace(PRIVATE_KEY, "[credential]").replace(CREDENTIAL, "[credential]");

/** Buffers complete log lines so a credential split across chunks is never written in parts. */
export function credentialLines(write: (text: string) => void) {
  let pending = "";
  let isPrivateKey = false;
  const emit = (line: string) => {
    if (line.includes("-----BEGIN ") && line.includes("PRIVATE KEY-----")) {
      isPrivateKey = true;
    }
    if (isPrivateKey) {
      write("[credential]\n");
      if (line.includes("-----END ") && line.includes("PRIVATE KEY-----")) {
        isPrivateKey = false;
      }
    } else {
      write(maskCredentials(line));
    }
  };
  return {
    write(chunk: string) {
      pending += chunk;
      let end = pending.indexOf("\n");
      while (end >= 0) {
        emit(pending.slice(0, end + 1));
        pending = pending.slice(end + 1);
        end = pending.indexOf("\n");
      }
    },
    end() {
      if (pending.length > 0) {
        emit(pending);
      }
      pending = "";
    },
  };
}

/** The tracked files (under `pathspecs`) holding a credential-shaped string. */
export function readCredentialFiles(
  pathspecs: string[],
  cwd = ".",
  ref?: string
) {
  const grep = git(cwd, [
    "grep",
    "-I",
    "-l",
    "-P",
    "-e",
    CREDENTIAL_SOURCE,
    ...(ref === undefined ? [] : [ref]),
    "--",
    ...pathspecs,
  ]);
  if (grep.exitCode !== 0 && grep.exitCode !== 1) {
    throw new Error(`scrub: git grep failed: ${grep.stderr.toString()}`);
  }
  return grep.stdout
    .toString()
    .split("\n")
    .filter((f) => f.length > 0);
}

const CI_HOME_LOGINS = new Set(["runner", "root"]);

/** Pattern matching the owner's home path (and `/Users/<login>`, `/home/<login>`, `C:\Users\<login>`), skipping generic CI runner homes. */
export function homePathPatternOf(home = homedir()): string | undefined {
  const clean = home.replace(/[\\/]+$/, "");
  if (clean.length <= 1) {
    return undefined;
  }
  const login = basename(clean);
  if (CI_HOME_LOGINS.has(login)) {
    return undefined;
  }
  const parts = [RegExp.escape(clean)];
  if (login.length > 2) {
    const escapedLogin = RegExp.escape(login);
    parts.push(
      `(?:/Users/|/home/|[A-Za-z]:[\\\\/]Users[\\\\/])${escapedLogin}(?![A-Za-z0-9_.-])`
    );
  }
  return parts.join("|");
}

/** The tracked files (under `pathspecs`) holding the owner's home directory path. */
export function readHomePathFiles(
  pathspecs: string[],
  cwd = ".",
  ref?: string,
  home = homedir()
) {
  const pattern = homePathPatternOf(home);
  if (pattern === undefined) {
    return [];
  }
  const grep = git(cwd, [
    "grep",
    "-I",
    "-l",
    "-P",
    "-e",
    pattern,
    ...(ref === undefined ? [] : [ref]),
    "--",
    ...pathspecs,
  ]);
  if (grep.exitCode !== 0 && grep.exitCode !== 1) {
    throw new Error(`scrub: git grep failed: ${grep.stderr.toString()}`);
  }
  return grep.stdout
    .toString()
    .split("\n")
    .filter((f) => f.length > 0);
}

export async function scrub(pathspecs: string[], ref?: string): Promise<void> {
  const leaked = readCredentialFiles(pathspecs, ".", ref);
  if (leaked.length > 0) {
    console.error(`scrub: credentials in\n${leaked.join("\n")}`);
    process.exit(1);
  }
  const homeLeaks = readHomePathFiles(pathspecs, ".", ref);
  if (homeLeaks.length > 0) {
    process.stderr.write(`scrub: home path in\n${homeLeaks.join("\n")}\n`);
    process.exit(1);
  }
  if (!existsSync(join(OWNER_DATA_DIR, "truth"))) {
    if (ref !== undefined) {
      return;
    }
    console.log(
      `scrub: no credentials; personal pass skipped, no ${OWNER_DATA_DIR}/truth`
    );
    return;
  }
  await personal(pathspecs, ref);
}
const personal = async (pathspecs: string[], ref?: string): Promise<void> => {
  const { people, chats } = await loadTruth();
  const english = new Set(
    existsSync(DICTIONARY_PATH)
      ? (await Bun.file(DICTIONARY_PATH).text()).toLowerCase().split("\n")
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
  const grep = git(
    ".",
    [
      "grep",
      "-I",
      "-l",
      "-P",
      "-f",
      "-",
      ...(ref === undefined ? [] : [ref]),
      "--",
      ...pathspecs,
    ],
    `${pattern}\n`,
    // Without a UTF-8 locale git matches bytes, and a name right before ’ or – is no match.
    { LC_ALL: "C.UTF-8" }
  );
  if (grep.exitCode !== 0 && grep.exitCode !== 1) {
    throw new Error("scrub: git grep failed");
  }
  const hits = grep.stdout.toString().trim();
  if (hits.length > 0) {
    console.error(`scrub: personal traces\n${hits}`);
    process.exit(1);
  }
  if (ref === undefined) {
    console.log(`scrub: clean (${terms.size} terms, no credentials)`);
  }
};

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: { mask: { type: "boolean" } },
  });
  if (values.mask) {
    const lines = credentialLines((text) => process.stdout.write(text));
    const decoder = new TextDecoder();
    for await (const chunk of Bun.stdin.stream()) {
      lines.write(decoder.decode(chunk, { stream: true }));
    }
    lines.write(decoder.decode());
    lines.end();
  } else {
    await scrub(positionals);
  }
}
