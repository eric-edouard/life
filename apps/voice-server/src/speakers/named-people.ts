// The people the owner named: as the feed and the routes send them, and by the names he uses.
import type { Db } from "@voice/db";
import type { people } from "@voice/db/schema";

import {
  inTransaction,
  logChange,
  personById,
  updatePersonName,
} from "../store/index";

// A person as the feed and the routes send them.
export const personRow = (p: typeof people.$inferSelect) => ({
  aliases: p.aliases,
  id: p.id,
  isOwner: p.isOwner,
  name: p.name,
});

// A person by any name the owner uses for them: theirs or an alias, case aside.
export const isCalled = (
  person: { aliases: string[]; name: string },
  word: string
) => {
  const wanted = word.trim().toLowerCase();
  return (
    wanted !== "" &&
    [person.name, ...person.aliases].some((n) => n.toLowerCase() === wanted)
  );
};

const firstTokenOf = (value: string) =>
  value.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

// Existing person matching a typed name: unique exact name/alias, else the owner's first name when no other person
// shares it (#266). Returns undefined on ambiguity so a typed name never silently corrupts the wrong person.
export function findExistingPersonByName<
  T extends { aliases: string[]; id: string; isOwner: boolean; name: string },
>(everyone: readonly T[], word: string): T | undefined {
  const wanted = word.trim().toLowerCase();
  if (!wanted) {
    return undefined;
  }
  const exactMatches = everyone.filter((p) => isCalled(p, wanted));
  if (exactMatches.length === 1) {
    return exactMatches[0];
  }
  if (exactMatches.length > 1) {
    return undefined;
  }
  const owner = everyone.find((p) => p.isOwner);
  const ownerFirst = owner ? firstTokenOf(owner.name) : "";
  if (!owner || !ownerFirst || ownerFirst !== wanted) {
    return undefined;
  }
  const otherSharesFirst = everyone.some(
    (p) =>
      !p.isOwner &&
      [p.name, ...p.aliases].some((n) => firstTokenOf(n) === ownerFirst)
  );
  return otherSharesFirst ? undefined : owner;
}

// Aliases trimmed, each once (case aside), never the name itself.
export function aliasesOf(name: string, aliases: string[]) {
  const seen = new Set([name.trim().toLowerCase()]);
  return aliases.flatMap((a) => {
    const alias = a.trim();
    const key = alias.toLowerCase();
    if (!alias || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [alias];
  });
}

// A person renamed (a name and/or their aliases), or undefined when there is none.
export function renamePerson(
  db: Db,
  id: string,
  { aliases, name }: { aliases?: string[]; name?: string }
) {
  const old = personById(db, id);
  if (!old) {
    return undefined;
  }
  const newName = name ?? old.name;
  return inTransaction(db, (tx) => {
    const renamed = updatePersonName(tx, id, {
      aliases: aliasesOf(newName, aliases ?? old.aliases),
      name: newName,
    });
    logChange(tx, "person", id);
    return renamed;
  });
}
