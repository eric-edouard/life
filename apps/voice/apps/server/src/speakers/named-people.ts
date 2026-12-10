// The people the owner named: as the feed and the routes send them, and by the names he uses.
import type { Db } from "@voice/db";
import type { people } from "@voice/db/schema";
import {
  logChange,
  personById,
  updatePersonName,
  writePersonName,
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
    return;
  }
  const newName = name ?? old.name;
  return writePersonName(db, (tx) => {
    const renamed = updatePersonName(tx, id, {
      aliases: aliasesOf(newName, aliases ?? old.aliases),
      name: newName,
    });
    logChange(tx, "person", id);
    return renamed;
  });
}
