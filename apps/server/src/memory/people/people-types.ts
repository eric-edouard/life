import type { Correction } from "../../records/correction";
import type {
  InferredPerson,
  peopleOutsideDirectoryOf,
} from "../../records/inferred-person";
import type { partyOf, pictureChoicesOf } from "../identity/party";
import type { Truth } from "../identity/read-truth";
import type { HandleFrom } from "../units/units";
import type { ContactNow } from "./contact-people";
import type { foldsOf, holdersIn, requestOwnerOf } from "./who";

type Folds = ReturnType<typeof foldsOf>;

/**
 * The owner's directory (`truth/`), Contacts, inferred people and corrections, folded once with their resolvers and
 * party/picture helpers (`readPeople`).
 */
export interface People {
  /** The Contacts cards Life cannot place: their whole name and their handles say more than one person (`foldsOf`). */
  ambiguousCards: Folds["ambiguousCards"];
  /** Who a name could be, as he knows them (`nearNames` over `nameable`): their refs as they read today. */
  candidatesFor: (name: string) => string[];
  canon: Folds["canon"];
  /** The people his Contacts name (`contact-people.ts`), for the folds. */
  contacts: ContactNow[];
  corrections: Correction[];
  /** Everyone whose directory entry or Contacts card holds a phone or mail address (`holdersIn`): `resolve` names one even when several share it. */
  holdersOf: ReturnType<typeof holdersIn>;
  inferred: InferredPerson[];
  /** Whether a person ref, as it reads today, is only a guess (`guessTestOf`). */
  isGuess: (ref: string) => boolean;
  /** Whether a person ref, as it reads today, is someone he knows (`knownTestOf`). */
  isKnownToHim: (ref: string) => boolean;
  /** Whether who wrote a message (`speakerOf`, as written in `from`) reads today as someone he knows: never a sender Life can't place. */
  isKnownWriter: (by: string, from?: HandleFrom) => boolean;
  /** Whether a person ref, as it reads today, is an organization (`organizationTestOf`): personal steps skip it. */
  isOrganization: (ref: string) => boolean;
  /** An episode's person ref as a reader sees it: the readable name of who it is today, else the bare id. */
  nameOf: (ref: string) => string;
  /** A readable name for each person (inferred ones too), project and area ref. */
  names: Map<string, string>;
  /** Everyone outside the directory (`peopleOutsideDirectoryOf`), folded or not: what every listing of people reads. */
  outsideDirectory: ReturnType<typeof peopleOutsideDirectoryOf>;
  /** Whose a Contacts card is (`requestOwnerOf`). */
  ownerOfCard: ReturnType<typeof requestOwnerOf>;
  /** A ref as every app is shown it (`partyOf`), over the pictures read once. */
  partyOf: ReturnType<typeof partyOf>;
  /** The pictures he can pick from for a ref as it reads today (`pictureChoicesOf`), from the index `partyOf` reads. */
  pictureChoicesOf: (
    ref: string
  ) => ReturnType<ReturnType<typeof pictureChoicesOf>>;
  /** What a name as written reads as now (`resolve`), with which source said so and whether the name is shared. */
  readingNow: Folds["readingNow"];
  /** Who an episode's person ref is as of today: a name since resolved, a person since folded into another. */
  refOf: (ref: string, from?: HandleFrom, inConversation?: string) => string;
  /** What a person is to him, in one line (his directory's relation, his Contacts, or Life's guess); null when nothing says. */
  relationOf: (ref: string) => string | null;
  resolve: Folds["resolve"];
  truth: Truth;
}
