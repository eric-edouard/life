import type { ContactPerson } from "../../records/contact-person";
import { contactIdOf } from "../../records/contact-person";
import { contactKeyOf, ownersOf } from "../../sources/contacts/contacts";
import type { Contact } from "../../sources/shared/normalize";
import { nameKey } from "../identity/unit-names";

// The contact people (docs/glossary.md): who a handle is, as his Contacts name it, for the handles his messages hold.
// Contacts answer once and Life keeps the answer (memory/people-contacts.jsonl, appended each night): no read opens
// Contacts, a card he deletes keeps its person, and a ref stored for good never loses its name. Who a contact person
// is among everyone (someone in truth/, an earlier guess) is `who.ts`'s to say. A birthday once held is carried
// forward (a card that later loses it keeps it, as a deleted card keeps its person); a changed one appends a line.
// The night's step that appends them is `contact-people-writer.ts`.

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
    if (typeof key === "string" && key !== "" && !holder.has(key)) {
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
    .flatMap((c) =>
      typeof c.name === "string" && c.name !== ""
        ? [{ ...c, name: c.name }]
        : []
    )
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
        who !== undefined &&
        (isKept
          ? who.card === c.id
          : nameKey(c.name) !== "" && nameKey(who.name) === nameKey(c.name))
      );
    });
    const card = isKept
      ? c.id
      : (kept
          .map((h) => holderOf(h)?.card)
          .find(
            (id) => typeof id === "string" && id !== "" && before.has(id)
          ) ?? holderOf(kept[0] ?? "")?.card);
    if (typeof card !== "string" || card === "") {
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
    if (
      typeof c.birthday === "string" &&
      c.birthday !== "" &&
      (c.id === card ||
        typeof person.birthday !== "string" ||
        person.birthday === "")
    ) {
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
