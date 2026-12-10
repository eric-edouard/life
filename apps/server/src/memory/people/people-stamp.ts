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
import { lidPhonesNow } from "./who";

// The people stamp (glossary): what last changed in what `readPeople` (`memory/people/who.ts`) reads, so a cache of who people
// are (the chat list's merged rows) knows when to fold again without reading them. Stats, and the lid map's own rows:
// the bridge's database changes on every message it bridges, its lid map rarely.

/** The files `readPeople` reads: truth/, his Contacts' people, Life's inferred people, his corrections and fact-check answers, the pictures' index. */
const PEOPLE_READS = [
  join(OWNER_DATA_DIR, "truth"),
  CONTACT_PEOPLE,
  CORRECTIONS,
  FACT_CHECKS,
  FACT_CHECK_ANSWERS,
  INFERRED,
  PERSON_PICTURES_INDEX,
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
export const peopleStampOf = (lids: Map<string, string> = lidPhonesNow()) =>
  `${readChangeStamp(PEOPLE_READS)}/${lidHashOf(lids)}`;
