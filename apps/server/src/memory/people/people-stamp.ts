import { join } from "node:path";

import { readChangeStamp } from "../../core/file-stamp";
import { OWNER_DATA_DIR } from "../../core/paths";
import { PERSON_PICTURES_INDEX } from "../identity/party";
import {
  CONTACT_PEOPLE,
  CORRECTIONS,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INFERRED,
} from "../store/memory-paths";
import type { People } from "./read-people";
import { readPeople } from "./read-people";
import { lidPhonesNow } from "./who";

// The people stamp (glossary): what last changed in what `readPeople` (`memory/people/who.ts`) reads, so a cache of who people
// are (the chat list's merged rows) knows when to fold again without reading them. Stats, and the lid map's own rows:
// the bridge's database changes on every message it bridges, its lid map rarely.

/** The directory's files: truth/, his Contacts' people, Life's inferred people, the pictures' index. */
const DIRECTORY_READS = [
  join(OWNER_DATA_DIR, "truth"),
  CONTACT_PEOPLE,
  INFERRED,
  PERSON_PICTURES_INDEX,
];

/** The files `readPeople` reads: the directory's, his corrections and fact-check answers. */
const PEOPLE_READS = [
  ...DIRECTORY_READS,
  CORRECTIONS,
  FACT_CHECKS,
  FACT_CHECK_ANSWERS,
];

/** Each lid map's hash, once per map: the map is kept (`readWhatsappLidPhones`) until a store it reads moves. */
const lidHashes = new WeakMap<Map<string, string>, string>();
const lidHashOf = (lids: Map<string, string>) => {
  let hash = lidHashes.get(lids);
  if (hash === undefined) {
    hash = Bun.hash(JSON.stringify([...lids])).toString(36);
    lidHashes.set(lids, hash);
  }
  return hash;
};

/** The people stamp now: it moves whenever one of `readPeople`'s files does, or the lid map it reads (none while WhatsApp is off). */
export const readPeopleStamp = (lids: Map<string, string> = lidPhonesNow()) =>
  `${readChangeStamp(PEOPLE_READS)}/${lidHashOf(lids)}`;

/** The directory's stamp: the people stamp without his corrections (the index reads those by cursor). */
export const readDirectoryStamp = (
  lids: Map<string, string> = lidPhonesNow()
) => `${readChangeStamp(DIRECTORY_READS)}/${lidHashOf(lids)}`;

/** The night reads people before it writes episodes. Stamp each input just before its own read. */
export const readPeopleWithStamp = async (): Promise<
  People & { peopleStamp: string }
> => {
  const peopleStamp: string = readPeopleStamp();
  return { ...(await readPeople()), peopleStamp };
};
