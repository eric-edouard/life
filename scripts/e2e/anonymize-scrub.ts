// Deterministic bijective PII replacement table and SQLite/text scrubbing helpers for `anonymize-dataset.ts`.
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { AreasFile } from "@life/server/src/records/areas";
import type { Chat } from "@life/server/src/records/chats";
import { ChatsFile } from "@life/server/src/records/chats";
import type { Organization } from "@life/server/src/records/organizations";
import { OrganizationsFile } from "@life/server/src/records/organizations";
import type { Person } from "@life/server/src/records/people-file";
import { ME, PeopleFile } from "@life/server/src/records/people-file";
import { parse as parseYaml } from "yaml";

import { homePathPatternOf, maskCredentials } from "../gates/scrub-check";

export const TEXT_EXTENSIONS = new Set([
  ".json",
  ".jsonl",
  ".md",
  ".txt",
  ".yaml",
  ".yml",
]);
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
const PHONE = /^\+?\d+$/u;
const NOT_A_NAME = /[(\d]/u;

const SYNTHETIC_PEOPLE: readonly [string, string][] = [
  ["Kestrel", "Bramwell"],
  ["Vesper", "Halvorsen"],
  ["Solis", "Darrow"],
  ["Alder", "Fenwick"],
  ["Corvus", "Elswick"],
  ["Linden", "Harrow"],
  ["Sorrel", "Whitlock"],
  ["Tamsin", "Pell"],
  ["Orin", "Quill"],
  ["Bryn", "Caldwell"],
  ["Maren", "Sutton"],
  ["Torin", "Lockwood"],
];

export interface ReplacementRule {
  pattern: RegExp;
  replacement: string;
  source: string;
}

export interface ReplacementTable {
  bijection: Map<string, string>;
  rules: ReplacementRule[];
}

export function isSqliteFile(path: string): boolean {
  try {
    const bytes = readFileSync(path);
    return (
      bytes.byteLength >= SQLITE_HEADER.byteLength &&
      bytes.subarray(0, SQLITE_HEADER.byteLength).equals(SQLITE_HEADER)
    );
  } catch {
    return false;
  }
}

function readTruthInputs(truthDir: string): {
  chats: Chat[];
  organizations: Organization[];
  people: Person[];
} {
  const peoplePath = join(truthDir, "people.yaml");
  const people = existsSync(peoplePath)
    ? PeopleFile.parse(parseYaml(readFileSync(peoplePath, "utf8"))).people
    : [];
  const orgsPath = join(truthDir, "organizations.yaml");
  const organizations = existsSync(orgsPath)
    ? OrganizationsFile.parse(parseYaml(readFileSync(orgsPath, "utf8")))
        .organizations
    : [];
  const chatsPath = join(truthDir, "chats.yaml");
  const chats = existsSync(chatsPath)
    ? ChatsFile.parse(parseYaml(readFileSync(chatsPath, "utf8"))).chats
    : [];
  // Validate areas.yaml when present so malformed truth fails early.
  const areasPath = join(truthDir, "areas.yaml");
  if (existsSync(areasPath)) {
    AreasFile.parse(parseYaml(readFileSync(areasPath, "utf8")));
  }
  return { chats, organizations, people };
}

function syntheticNameFor(index: number): [string, string] {
  const pair = SYNTHETIC_PEOPLE[index];
  if (pair) {
    return pair;
  }
  return [`Person${index + 1}`, `Synthetic${index + 1}`];
}

function syntheticUuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function syntheticChatId(original: string, index: number): string {
  if (original.startsWith("!")) {
    return `!synthetic_chat_${index}:example.test`;
  }
  const at = original.indexOf("@");
  const suffix = at !== -1 ? original.slice(at) : "@g.us";
  return `1555999${String(index).padStart(4, "0")}${suffix}`;
}

/**
 * Builds a deterministic bijective replacement table from `truth/` (`people.yaml`, `organizations.yaml`,
 * `chats.yaml`, `areas.yaml`, `me.md`) plus the owner's home path.
 */
export function buildReplacementTable(
  truthDir: string,
  home = homedir()
): ReplacementTable {
  const { people, organizations, chats } = readTruthInputs(truthDir);
  const bijection = new Map<string, string>();
  const usedTargets = new Set<string>();
  const rules: ReplacementRule[] = [];

  const register = (
    source: string,
    target: string,
    opts: { caseInsensitive?: boolean; isPhone?: boolean } = {}
  ) => {
    const trimmed = source.trim();
    if (trimmed.length <= 2) {
      return;
    }
    const existing = bijection.get(trimmed);
    if (existing !== undefined) {
      return;
    }
    let uniqueTarget = target;
    let suffix = 2;
    while (usedTargets.has(uniqueTarget)) {
      uniqueTarget = `${target}_${suffix}`;
      suffix += 1;
    }
    bijection.set(trimmed, uniqueTarget);
    usedTargets.add(uniqueTarget);

    const flags = opts.caseInsensitive === true ? "giu" : "gu";
    const body =
      opts.isPhone === true || PHONE.test(trimmed)
        ? `\\+?${trimmed.replace("+", "").split("").join("[ .-]?")}`
        : RegExp.escape(trimmed);
    rules.push({
      pattern: new RegExp(`(?<![\\p{L}\\d])${body}(?![\\p{L}\\d])`, flags),
      replacement: uniqueTarget,
      source: trimmed,
    });
  };

  let phoneSeq = 1;
  let uuidSeq = 1;
  const nextPhone = () => {
    const p = `+1555000${String(phoneSeq).padStart(4, "0")}`;
    phoneSeq += 1;
    return p;
  };
  const nextUuid = () => {
    const u = syntheticUuid(uuidSeq);
    uuidSeq += 1;
    return u;
  };

  const sortedPeople = [...people].toSorted((a, b) => {
    if (a.id === ME) return -1;
    if (b.id === ME) return 1;
    return a.id.localeCompare(b.id);
  });

  for (const [idx, person] of sortedPeople.entries()) {
    const [first, last] =
      person.id === ME ? ["Synth", "Owner"] : syntheticNameFor(idx - 1);
    const fullName = `${first} ${last}`;
    register(person.name, fullName);
    if (person.called !== undefined) {
      register(person.called, first);
    }
    if (person.name.includes(" ") && !NOT_A_NAME.test(person.name)) {
      const surname = person.name.split(" ").at(-1) ?? "";
      if (surname.length > 2) {
        register(surname, last);
      }
    }
    for (const [aIdx, alias] of person.aliases.entries()) {
      register(alias, `${first}Alias${aIdx + 1}`);
    }
    for (const [eIdx, email] of person.handles.email.entries()) {
      register(email, `person${idx + 1}_${eIdx + 1}@example.test`, {
        caseInsensitive: true,
      });
    }
    for (const phone of person.handles.phone) {
      register(phone, nextPhone(), { isPhone: true });
    }
    for (const wa of person.handles.whatsapp) {
      register(wa, nextPhone(), { isPhone: true });
    }
    if (person.handles.github !== undefined) {
      register(person.handles.github, `synth-user-${idx + 1}`, {
        caseInsensitive: true,
      });
    }
    if (person.handles.telegram !== undefined) {
      register(person.handles.telegram, `synth_tg_${idx + 1}`);
    }
    if (person.handles.voice !== undefined) {
      register(person.handles.voice, nextUuid());
    }
  }

  const sortedOrgs = [...organizations].toSorted((a, b) =>
    a.id.localeCompare(b.id)
  );
  for (const [idx, org] of sortedOrgs.entries()) {
    const orgName = `Northstar Org ${idx + 1}`;
    register(org.name, orgName);
    for (const [aIdx, alias] of org.aliases.entries()) {
      register(alias, `NorthstarAlias${idx + 1}_${aIdx + 1}`);
    }
    for (const [dIdx, domain] of org.domains.entries()) {
      register(domain, `org${idx + 1}-${dIdx + 1}.example.test`, {
        caseInsensitive: true,
      });
    }
    for (const [eIdx, email] of org.handles.email.entries()) {
      register(email, `org${idx + 1}_${eIdx + 1}@example.test`, {
        caseInsensitive: true,
      });
    }
    for (const phone of org.handles.phone) {
      register(phone, nextPhone(), { isPhone: true });
    }
    for (const wa of org.handles.whatsapp) {
      register(wa, nextPhone(), { isPhone: true });
    }
    if (org.handles.github !== undefined) {
      register(org.handles.github, `synth-org-${idx + 1}`, {
        caseInsensitive: true,
      });
    }
    if (org.handles.telegram !== undefined) {
      register(org.handles.telegram, `synth_org_tg_${idx + 1}`);
    }
  }

  const sortedChats = [...chats].toSorted((a, b) => a.id.localeCompare(b.id));
  for (const [idx, chat] of sortedChats.entries()) {
    register(chat.id, syntheticChatId(chat.id, idx + 1));
    if (chat.whatsapp !== undefined) {
      register(chat.whatsapp, syntheticChatId(chat.whatsapp, idx + 1001));
    }
    if (chat.name.trim().length > 2) {
      register(chat.name, `Synthetic Chat ${idx + 1}`);
    }
  }

  // Longer terms replace first so full names/emails replace before surnames/fragments.
  rules.sort((a, b) => b.source.length - a.source.length);

  const homePattern = homePathPatternOf(home);
  if (homePattern !== undefined) {
    rules.push({
      pattern: new RegExp(homePattern, "gu"),
      replacement: "/Users/synthetic",
      source: home,
    });
  }

  return { bijection, rules };
}

/** Applies deterministic PII replacement and credential masking to `text`. */
export function applyDeterministicScrub(
  text: string,
  table: ReplacementTable
): string {
  let out = maskCredentials(text);
  for (const rule of table.rules) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
}

const FTS5_SHADOW_SUFFIXES = [
  "_data",
  "_idx",
  "_docsize",
  "_config",
  "_content",
] as const;

export function rewriteSqliteDatabase(
  path: string,
  table: ReplacementTable
): boolean {
  const db = new Database(path);
  let modified = false;
  try {
    const tables = db
      .query<{ name: string; sql: string | null }, []>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .all();
    const externalFtsTables = new Set<string>();
    const ftsShadowTables = new Set<string>();
    for (const { name, sql } of tables) {
      if (sql !== null && /\bUSING\s+fts5\b/iu.test(sql)) {
        if (/\bcontent\s*=/iu.test(sql)) {
          externalFtsTables.add(name);
        }
        for (const suffix of FTS5_SHADOW_SUFFIXES) {
          ftsShadowTables.add(`${name}${suffix}`);
        }
      }
    }
    for (const { name, sql } of tables) {
      if (
        externalFtsTables.has(name) ||
        ftsShadowTables.has(name) ||
        (sql !== null && /\bWITHOUT\s+ROWID\b/iu.test(sql))
      ) {
        continue;
      }
      const quotedTable = `"${name.replaceAll('"', '""')}"`;
      const columns = db
        .query<{ name: string }, []>(`PRAGMA table_info(${quotedTable})`)
        .all()
        .map((c) => c.name);
      if (columns.length === 0) {
        continue;
      }
      const rows = db
        .query<Record<string, unknown>, []>(
          `SELECT rowid AS __life_rowid, * FROM ${quotedTable}`
        )
        .all();
      for (const row of rows) {
        const rowid = row.__life_rowid;
        const updates: [string, string][] = [];
        for (const col of columns) {
          const val = row[col];
          if (typeof val === "string" && val.length > 0) {
            const scrubbed = applyDeterministicScrub(val, table);
            if (scrubbed !== val) {
              updates.push([col, scrubbed]);
            }
          }
        }
        if (
          updates.length > 0 &&
          (typeof rowid === "number" || typeof rowid === "string")
        ) {
          const setClause = updates
            .map(([col]) => `"${col.replaceAll('"', '""')}" = ?`)
            .join(", ");
          const params: (number | string)[] = [
            ...updates.map(([, val]) => val),
            rowid,
          ];
          db.run(
            `UPDATE ${quotedTable} SET ${setClause} WHERE rowid = ?`,
            params
          );
          modified = true;
        }
      }
    }
    for (const fts of externalFtsTables) {
      const quoted = `"${fts.replaceAll('"', '""')}"`;
      db.run(`INSERT INTO ${quoted}(${quoted}) VALUES('rebuild')`);
    }
  } finally {
    db.close();
  }
  return modified;
}
