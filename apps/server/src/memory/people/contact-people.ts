import { clock } from "../../core/clock";
import { readGoogleAccounts } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceName } from "../../core/source-name";
import type { ContactPerson } from "../../records/contact-person";
import { contactIdOf } from "../../records/contact-person";
import {
  contactKeyOf,
  ownersOf,
  readContactRecords,
  readGoogleDirectory,
  writtenContactKeyOf,
} from "../../sources/contacts/contacts";
import type { Contact } from "../../sources/shared/normalize";
import { nameKey } from "../identity/unit-names";
import { readIndex } from "../store/read-index";
import { enabledSources, sourceOf } from "../units/sources";
import { UNKNOWN } from "../units/units";
import { readContactLines, readInferred } from "./inferred-people";
import { recordContactPeople } from "./record-contact-people";

// The contact people (docs/glossary.md): who a handle is, as his Contacts name it, for the handles his messages hold.
// Contacts answer once and Life keeps the answer (memory/people-contacts.jsonl, appended each night): no read opens
// Contacts, a card he deletes keeps its person, and a ref stored for good never loses its name. Who a contact person
// is among everyone (someone in truth/, an earlier guess) is `who.ts`'s to say. A birthday once held is carried
// forward (a card that later loses it keeps it, as a deleted card keeps its person); a changed one appends a line.

/** A contact person as it stands: its id (from its card's), its latest name and birthday, every handle a line gave it. */
export interface ContactNow {
  birthday?: string;
  card: string;
  handles: string[];
  id: string;
  name: string;
}

/** The contact people as they stand, one per card: its latest line's name, its handles from every line. */
export function contactsNow(lines: ContactPerson[]): ContactNow[] {
  const now = new Map<string, ContactNow>();
  for (const l of lines) {
    now.set(l.card, {
      birthday: l.birthday,
      card: l.card,
      handles: [
        ...new Set([...(now.get(l.card)?.handles ?? []), ...l.handles]),
      ],
      id: contactIdOf(l.card),
      name: l.name,
    });
  }
  return [...now.values()];
}

/**
 * The lines to append for his Contacts as they are now. A card becomes a person when one of its handles is `seen` (a
 * sender Life cannot name, or a handle of someone it guessed), or it is one already; his whole address book is never
 * copied. A handle belongs to the person who has it (a stored one first, else `ownersOf`): a second card under the
 * same name (the same person in another account) joins it, one under another name does not get that handle. A line
 * is appended only when a person is new, renamed, or has a new handle or birthday; a card gone from Contacts appends nothing.
 */
export function contactPeopleOf(
  cards: Contact[],
  stored: ContactPerson[],
  seen: ReadonlySet<string>,
  at: string
): ContactPerson[] {
  const before = new Map(contactsNow(stored).map((p) => [p.card, p]));
  // Whose each handle is: a stored person's first, then the card that owns it in Contacts.
  const holder = new Map<string, { card: string; name: string }>();
  const hold = (nameOrHandle: string, card: string, name: string) => {
    const key = contactKeyOf(nameOrHandle);
    if (key && !holder.has(key)) {
      holder.set(key, { card, name });
    }
  };
  for (const p of before.values()) {
    for (const s of p.handles) {
      hold(s, p.card, p.name);
    }
  }
  for (const [key, c] of ownersOf(cards)) {
    hold(key, c.id, c.name);
  }
  const named = cards
    .flatMap((c) => (c.name ? [{ ...c, name: c.name }] : []))
    .toSorted((a, b) => a.id.localeCompare(b.id));
  const now = new Map<
    string,
    { birthday?: string; name: string; handles: string[] }
  >();
  for (const c of named) {
    const holderOf = (h: string) => holder.get(contactKeyOf(h) ?? "");
    // A person already kept is its card, whatever the card is called now; a new card is whoever holds one of its
    // handles under its name, else itself.
    const isKept = before.has(c.id);
    const kept = c.handles.filter((h) => {
      const who = holderOf(h);
      return (
        who &&
        (isKept
          ? who.card === c.id
          : nameKey(c.name) !== "" && nameKey(who.name) === nameKey(c.name))
      );
    });
    const card = isKept
      ? c.id
      : (kept
          .map((h) => holderOf(h)?.card)
          .find((id) => id && before.has(id)) ?? holderOf(kept[0] ?? "")?.card);
    if (!card) {
      continue;
    }
    const person = now.get(card) ?? {
      birthday: before.get(card)?.birthday,
      handles: [...(before.get(card)?.handles ?? [])],
      // A card's own name, when it is among the cards; a joined card has the same name.
      name: c.name,
    };
    person.handles = [...new Set([...person.handles, ...kept])];
    if (c.id === card) {
      person.name = c.name;
    }
    // The birthday is picked the way the name is: the person's own card first, else the first joined card with one.
    if (c.birthday && (c.id === card || !person.birthday)) {
      person.birthday = c.birthday;
    }
    now.set(card, person);
  }
  return [...now].flatMap(([card, p]): ContactPerson[] => {
    const was = before.get(card);
    const isSeen = p.handles.some((s) => seen.has(contactKeyOf(s) ?? ""));
    const changed =
      !was ||
      was.name !== p.name ||
      was.birthday !== p.birthday ||
      was.handles.length !== p.handles.length;
    return (was || isSeen) && changed
      ? [
          {
            at,
            birthday: p.birthday,
            card,
            handles: p.handles,
            name: p.name,
            schemaVersion: 1,
          },
        ]
      : [];
  });
}

/** The handles his messages hold that Life cannot name or only guessed, by their Contacts key: what makes a card a person. */
function seenHandles() {
  // Each unknown sender read as its source reads it (a bare number is a phone only where senders are phones), a
  // guess's names and handles as written.
  const unknown =
    readIndex((db) =>
      db
        .query<{ person: string; source: SourceName }, []>(
          `select distinct p.person, u.source from unit_people p join units u on u.id = p.unit
           where p.person like '${UNKNOWN}%'`
        )
        .all()
        .map((r) =>
          writtenContactKeyOf(
            r.person.slice(UNKNOWN.length),
            !!sourceOf(r.source)?.hasPhoneHandles
          )
        )
    ) ?? [];
  const guessed = readInferred().flatMap((p) =>
    p.namesAndHandles.map((s) => writtenContactKeyOf(s))
  );
  return new Set([...unknown, ...guessed].flatMap((key) => (key ? [key] : [])));
}

/**
 * The cards of his Google Contacts, while the `gmail` source is on (its off switch): names and handles only, so a
 * birthday and the rest still come from his Mac's Contacts (`memory/people/details.ts`).
 */
async function googleCards(): Promise<Contact[]> {
  return enabledSources().some((s) => s.googleAccount)
    ? readGoogleDirectory(await readGoogleAccounts())
    : [];
}

/**
 * The night's step: reads his Contacts and appends what changed (`contactPeopleOf`). Contacts unread (no Mac, no
 * access) gives no card, so nothing is appended and the people kept still read; a failure is logged and never stops
 * the night.
 */
export async function writeContactPeople() {
  try {
    const lines = contactPeopleOf(
      [...readContactRecords(), ...(await googleCards())],
      readContactLines(),
      seenHandles(),
      clock().toISOString()
    );
    recordContactPeople(lines);
    return { added: lines.length, failed: 0 };
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: "memory.contact-people",
    });
    return { added: 0, failed: 1 };
  }
}
