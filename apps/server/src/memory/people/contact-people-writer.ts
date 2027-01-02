import { clock } from "../../core/clock";
import { readGoogleAccounts } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceName } from "../../core/source-name";
import {
  readContactRecords,
  readGoogleDirectory,
  writtenContactKeyOf,
} from "../../sources/contacts/contacts";
import type { Contact } from "../../sources/shared/normalize";
import { readIndex } from "../store/read-index";
import { enabledSources, sourceOf } from "../units/sources";
import { UNKNOWN } from "../units/units";
import { contactPeopleOf } from "./contact-people";
import { readContactLines, readInferred } from "./inferred-people";
import { recordContactPeople } from "./record-contact-people";

// The night's step of the contact people (`contact-people.ts`): his Contacts read once, what changed appended.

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
            Boolean(sourceOf(r.source).hasPhoneHandles)
          )
        )
    ) ?? [];
  const guessed = readInferred().flatMap((p) =>
    p.namesAndHandles.map((s) => writtenContactKeyOf(s))
  );
  return new Set(
    [...unknown, ...guessed].flatMap((key) =>
      typeof key === "string" && key !== "" ? [key] : []
    )
  );
}

/**
 * The cards of his Google Contacts, while the `gmail` source is on (its off switch): names and handles only, so a
 * birthday and the rest still come from his Mac's Contacts (`memory/people/details.ts`).
 */
async function googleCards(): Promise<Contact[]> {
  return enabledSources().some((s) => s.googleAccount)
    ? await readGoogleDirectory(await readGoogleAccounts())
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
