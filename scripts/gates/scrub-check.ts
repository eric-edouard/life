import { Database } from "bun:sqlite";
// Fails if a credential (a private key, an API key or token, a bearer header) or a name, phone, email, handle or chat id
// from his truth/ appears in a tracked file of the current repo (`bun run check`), limited to the git pathspecs given as
// arguments. The credential pass always runs and prints only paths; the personal pass skips when his data is absent
// (other machines). `--mask` copies stdin to stdout with credentials masked: logs and failure mails go through it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

import { git } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import {
  handlesOf,
  loadTruth,
} from "@life/server/src/memory/identity/read-truth";
import type { Chat } from "@life/server/src/records/chats";
import { ChatsFile } from "@life/server/src/records/chats";
import type { Organization } from "@life/server/src/records/organizations";
import { OrganizationsFile } from "@life/server/src/records/organizations";
import type { Person } from "@life/server/src/records/people-file";
import { PeopleFile } from "@life/server/src/records/people-file";
import { parse as parseYaml } from "yaml";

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
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
const BINARY_SAMPLE_BYTES = 8192;
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

export interface ScanFinding {
  file: string;
  kind: "credential" | "home-path" | "personal";
  term?: string;
}

export interface ScanDirectoryOptions {
  home?: string;
  truthDir?: string;
}

export interface ScanDirectoryResult {
  clean: boolean;
  findings: ScanFinding[];
}

const loadEnglishWords = async (): Promise<Set<string>> =>
  new Set(
    existsSync(DICTIONARY_PATH)
      ? (await Bun.file(DICTIONARY_PATH).text()).toLowerCase().split("\n")
      : []
  );

/** A phone matches with or without its "+" and spaces, dots or dashes between digits. */
const termToPattern = (t: string) =>
  PHONE.test(t)
    ? t.replace("+", "").split("").join("[ .-]?")
    : RegExp.escape(t);

function personalTermsOf(
  {
    chats,
    organizations = [],
    people,
  }: {
    chats: Chat[];
    organizations?: Organization[];
    people: Person[];
  },
  english: Set<string>
): Set<string> {
  /** A surname: the last word of a full name ("Ann Smith", not "Shop (team)"), unless it is an English word. */
  const surname = (name: string) => {
    const last = name.split(" ").at(-1) ?? "";
    const plain = name.includes(" ") && !NOT_A_NAME.test(name);
    return plain && !english.has(last.toLowerCase()) ? [last] : [];
  };
  return new Set(
    [
      ...people.flatMap((p) => [p.name, ...p.aliases, ...surname(p.name)]),
      ...people.flatMap(handlesOf),
      ...organizations.flatMap((o) => [
        o.name,
        ...o.aliases,
        ...o.domains,
        ...handlesOf(o),
      ]),
      ...chats.flatMap((c) => [c.id, c.whatsapp ?? ""]),
    ].filter((t) => t.length > 2)
  );
}

const personalPatternOf = (terms: Set<string>): string | undefined =>
  terms.size === 0
    ? undefined
    : `(?<![\\p{L}\\d])(${[...terms].map(termToPattern).join("|")})(?![\\p{L}\\d])`;

async function loadPersonalTerms(truthDir?: string): Promise<Set<string>> {
  let truthFolder: string;
  let dataDir: string;
  if (truthDir === undefined) {
    dataDir = OWNER_DATA_DIR;
    truthFolder = join(OWNER_DATA_DIR, "truth");
  } else if (existsSync(join(truthDir, "people.yaml"))) {
    truthFolder = truthDir;
    dataDir = dirname(truthDir);
  } else if (existsSync(join(truthDir, "truth", "people.yaml"))) {
    dataDir = truthDir;
    truthFolder = join(truthDir, "truth");
  } else {
    return new Set();
  }
  if (!existsSync(join(truthFolder, "people.yaml"))) {
    return new Set();
  }
  const english = await loadEnglishWords();
  const hasFullTruth =
    existsSync(join(truthFolder, "chats.yaml")) &&
    existsSync(join(truthFolder, "areas.yaml")) &&
    existsSync(join(truthFolder, "me.md")) &&
    existsSync(join(truthFolder, "projects"));
  if (hasFullTruth) {
    const truth = await loadTruth(dataDir);
    return personalTermsOf(truth, english);
  }
  const people = PeopleFile.parse(
    parseYaml(readFileSync(join(truthFolder, "people.yaml"), "utf8"))
  ).people;
  const chatsPath = join(truthFolder, "chats.yaml");
  const chats = existsSync(chatsPath)
    ? ChatsFile.parse(parseYaml(readFileSync(chatsPath, "utf8"))).chats
    : [];
  const orgsPath = join(truthFolder, "organizations.yaml");
  const organizations = existsSync(orgsPath)
    ? OrganizationsFile.parse(parseYaml(readFileSync(orgsPath, "utf8")))
        .organizations
    : [];
  return personalTermsOf({ chats, organizations, people }, english);
}

const isSqliteBuffer = (bytes: Buffer): boolean =>
  bytes.byteLength >= SQLITE_HEADER.byteLength &&
  bytes.subarray(0, SQLITE_HEADER.byteLength).equals(SQLITE_HEADER);

const hasNullByte = (bytes: Buffer): boolean => {
  const sample = bytes.subarray(
    0,
    Math.min(bytes.byteLength, BINARY_SAMPLE_BYTES)
  );
  return sample.includes(0);
};

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  };
  visit(root);
  return out.toSorted();
}

function collectTextFindings(
  file: string,
  text: string,
  credentialRe: RegExp,
  homeRe: RegExp | undefined,
  personalRe: RegExp | undefined,
  seen: Set<string>,
  findings: ScanFinding[]
) {
  const add = (finding: ScanFinding) => {
    const key = `${finding.kind}:${finding.term ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push(finding);
    }
  };
  if (credentialRe.test(text)) {
    add({ file, kind: "credential" });
  }
  if (homeRe?.test(text) === true) {
    add({ file, kind: "home-path" });
  }
  if (personalRe) {
    personalRe.lastIndex = 0;
    for (const match of text.matchAll(personalRe)) {
      add({ file, kind: "personal", term: match[0] });
    }
  }
}

function scanSqliteText(
  file: string,
  fullPath: string,
  credentialRe: RegExp,
  homeRe: RegExp | undefined,
  personalRe: RegExp | undefined,
  findings: ScanFinding[]
) {
  const seen = new Set<string>();
  const db = new Database(fullPath, { readonly: true });
  try {
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .all();
    for (const { name } of tables) {
      const quoted = `"${name.replaceAll('"', '""')}"`;
      const rows = db
        .query<Record<string, unknown>, []>(`SELECT * FROM ${quoted}`)
        .all();
      for (const row of rows) {
        for (const value of Object.values(row)) {
          if (typeof value === "string" && value.length > 0) {
            collectTextFindings(
              file,
              value,
              credentialRe,
              homeRe,
              personalRe,
              seen,
              findings
            );
          }
        }
      }
    }
  } finally {
    db.close();
  }
}

/**
 * Scans an arbitrary directory outside a git repo for credentials, owner home paths, and personal terms from `truth/`.
 * Skips binary/non-UTF8 files cleanly and scans text columns inside SQLite databases.
 */
export async function scanDirectory(
  dir: string,
  options: ScanDirectoryOptions = {}
): Promise<ScanDirectoryResult> {
  const credentialRe = new RegExp(CREDENTIAL_SOURCE, "u");
  const homePattern = homePathPatternOf(options.home);
  const homeRe =
    homePattern === undefined ? undefined : new RegExp(homePattern, "u");
  const terms = await loadPersonalTerms(options.truthDir);
  const personalPattern = personalPatternOf(terms);
  const personalRe =
    personalPattern === undefined
      ? undefined
      : new RegExp(personalPattern, "gu");

  const findings: ScanFinding[] = [];
  for (const fullPath of walkFiles(dir)) {
    const file = relative(dir, fullPath).replaceAll("\\", "/");
    const bytes = readFileSync(fullPath);
    if (isSqliteBuffer(bytes)) {
      scanSqliteText(
        file,
        fullPath,
        credentialRe,
        homeRe,
        personalRe,
        findings
      );
      continue;
    }
    if (hasNullByte(bytes)) {
      continue;
    }
    let text: string;
    try {
      text = UTF8_FATAL.decode(bytes);
    } catch {
      continue;
    }
    collectTextFindings(
      file,
      text,
      credentialRe,
      homeRe,
      personalRe,
      new Set(),
      findings
    );
  }
  return { clean: findings.length === 0, findings };
}

const personal = async (pathspecs: string[], ref?: string): Promise<void> => {
  const { people, chats } = await loadTruth();
  const english = await loadEnglishWords();
  const terms = personalTermsOf({ chats, people }, english);
  const pattern = personalPatternOf(terms);
  if (pattern === undefined) {
    if (ref === undefined) {
      process.stdout.write("scrub: clean (0 terms, no credentials)\n");
    }
    return;
  }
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
    options: { mask: { type: "boolean" }, ref: { type: "string" } },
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
    await scrub(positionals, values.ref);
  }
}
