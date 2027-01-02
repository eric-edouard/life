import { LIFE_ASKER } from "../../core/life-names";

/**
 * What an option has the owner's app carry out itself, where a plain answer is refused (`pickProblemOf`). Each app names
 * the ones it can (`_meta` `life/carriesOut`); `card-for-app.test.ts` holds both apps' lists to this one.
 */
export const APP_ACTS = [
  "open_encryption",
  "runsAdmin",
  "showsComputer",
  "signsIn",
  "unlocksHost",
  "verifiesOwner",
] as const;
type AppAct = (typeof APP_ACTS)[number];

/** What an app that names nothing can carry out: every act older than the list itself. Never add one here. */
const BEFORE_THE_LIST: readonly string[] = [
  "runsAdmin",
  "showsComputer",
  "signsIn",
  "unlocksHost",
  "verifiesOwner",
];

/** His phone's alone, by each one's own route: no version of the Mac app carries them out. */
const PHONE_ONLY: readonly string[] = [
  "open_encryption",
  "runsAdmin",
  "showsComputer",
  "unlocksHost",
];

/** Every shipped app opens this link from a card's words. */
const UPDATES_LINK = "life://open?screen=settings/computer/updates";

/** The app that reads, as its call says it (`Caller`). */
interface ReadingApp {
  carriesOut?: readonly string[];
  isHisPhone?: boolean;
  isMacApp?: boolean;
}
interface ActOption {
  id: string;
  runsAdmin?: boolean;
  showsComputer?: boolean;
  signsIn?: boolean;
  unlocksHost?: boolean;
  verifiesOwner?: boolean;
}
interface ShownCard {
  asker?: string | null;
  context?: string | null;
  options?: readonly ActOption[];
  recommended?: string | null;
}

const actsOf = (asker: ShownCard["asker"], o: ActOption): AppAct[] =>
  APP_ACTS.filter((act) =>
    act === "open_encryption"
      ? asker === LIFE_ASKER && o.id === act
      : o[act] === true
  );

/**
 * A card as the calling app can carry it out: an option it can't is left out, and the card's words open with what to do
 * instead. It hides and grants nothing. Applied before a read's `version`, so an updated app gets the whole card;
 * `cardVersion` stays the stored card's, so the options left still answer it.
 */
export const cardForApp =
  (call: ReadingApp) =>
  <C extends ShownCard>(card: C): C => {
    const isMac = call.isMacApp === true;
    if ((!isMac && call.isHisPhone !== true) || card.options === undefined) {
      return card;
    }
    const can = call.carriesOut ?? BEFORE_THE_LIST;
    const isPhones = (act: AppAct) => isMac && PHONE_ONLY.includes(act);
    const missing = new Set<AppAct>();
    const options = card.options.filter((o) => {
      const lacks = actsOf(card.asker, o).filter(
        (act) => isPhones(act) || !can.includes(act)
      );
      for (const act of lacks) {
        missing.add(act);
      }
      return lacks.length === 0;
    });
    if (missing.size === 0) {
      return card;
    }
    const first = [...missing].some(isPhones)
      ? "Do this from Life on your phone."
      : `Update Life on this ${isMac ? "Mac" : "phone"} first.\n\n[Update Life](${UPDATES_LINK})`;
    return {
      ...card,
      context:
        (card.context ?? "") !== "" ? `${first}\n\n${card.context}` : first,
      options,
      recommended: options.some((o) => o.id === card.recommended)
        ? card.recommended
        : null,
    };
  };
