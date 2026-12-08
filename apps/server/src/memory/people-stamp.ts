import { join } from "node:path";
import { readChangeStamp } from "../core/files";
import { OWNER_DATA_DIR } from "../core/paths";
import { LID_MAP_DB } from "../sources/whatsapp";
import {
  CONTACT_PEOPLE,
  CORRECTIONS,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INFERRED,
} from "./memory-files";
import { PERSON_PICTURES_INDEX } from "./party";

// The people stamp (glossary): what last changed in the files `readPeople` (`memory/who.ts`) reads, so a cache of who
// people are (the chat list's merged rows) knows when to fold again without reading them. Stats only.

/** The files `readPeople` reads: truth/, his Contacts' people, Life's inferred people, his corrections and fact-check answers, the lid map, the pictures' index. */
const PEOPLE_READS = [
  join(OWNER_DATA_DIR, "truth"),
  CONTACT_PEOPLE,
  CORRECTIONS,
  FACT_CHECKS,
  FACT_CHECK_ANSWERS,
  INFERRED,
  LID_MAP_DB,
  `${LID_MAP_DB}-wal`,
  PERSON_PICTURES_INDEX,
];

/** The people stamp now: it moves whenever one of `readPeople`'s files does. */
export const peopleStampOf = () => readChangeStamp(PEOPLE_READS);
