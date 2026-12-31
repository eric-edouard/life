import { SECOND } from "../../core/clock";
import { errorOf } from "../../core/log-line";
import { permissionsHelperPath } from "../../core/platform";
import { exec } from "../../core/proc";
import type { Entry } from "../../memory/identity/read-truth";
import { ME } from "../../records/people-file";

// The phones and mails he gives Life for a person go into his Mac's Contacts too (his yes of 31 Dec 2026), which iCloud
// carries to his phone. `life-eventkit contacts` picks the card and only ever adds (apps/mac/Sources/ContactRules).

/** What a directory change added to a person, for Contacts; `known` are the handles they already had. */
export interface ContactAddition {
  emails: string[];
  known: string[];
  name: string;
  phones: string[];
}

const HELPER_MS = 20 * SECOND;

const listOf = (v: unknown): string[] =>
  [v].flat().filter((h): h is string => typeof h === "string");
/** Their phones, each once; a network's own id (`…@s.whatsapp.net`) is none. */
const phonesOf = (e: Entry | undefined) => [
  ...new Set(
    [...listOf(e?.handles?.phone), ...listOf(e?.handles?.whatsapp)].filter(
      (h) => h.startsWith("+")
    )
  ),
];

/** The phones and mails `now` holds for one person that `was` didn't; none for himself or a change that added none. */
export function contactAdditionOf(
  was: Entry[],
  now: Entry[]
): ContactAddition | undefined {
  for (const entry of now) {
    const before = was.find((e) => e.id === entry.id);
    const [hadPhones, hadEmails] = [
      phonesOf(before),
      listOf(before?.handles?.email),
    ];
    const phones = phonesOf(entry).filter((h) => !hadPhones.includes(h));
    const emails = listOf(entry.handles?.email).filter(
      (h) => !hadEmails.includes(h)
    );
    if (entry.id !== ME && phones.length + emails.length > 0) {
      const known = [...hadPhones, ...hadEmails];
      return { emails, known, name: entry.name ?? entry.id, phones };
    }
  }
  return undefined;
}

const SAVED: Record<string, string> = {
  added: "Also added to their card in Contacts.",
  already: "Contacts already has it.",
  new: "Also in Contacts, on a new card.",
  no_access:
    "Not in Contacts: Life has no access to them (an `access` card with `contacts` asks for it).",
};

/** Saves `addition` in Contacts and says how that went. Never throws: the directory change is done. */
export async function saveInContacts(
  addition: ContactAddition,
  helper = permissionsHelperPath()
): Promise<string> {
  if (helper === undefined || helper === "") {
    return "Not in Contacts: only Life on a Mac saves there.";
  }
  try {
    const r = await exec([helper, "contacts"], {
      stdin: JSON.stringify(addition),
      timeout: HELPER_MS,
    });
    if (r.killed !== null) {
      return "Contacts didn't answer: it may not be there.";
    }
    const said: unknown = r.code === 0 ? JSON.parse(r.stdout) : undefined;
    const status =
      typeof said === "object" && said !== null && "status" in said
        ? SAVED[String(said.status)]
        : undefined;
    return status ?? `Not in Contacts: ${r.stderr.trim().slice(-200)}`;
  } catch (error) {
    return `Not in Contacts: ${errorOf(error).error}`;
  }
}
