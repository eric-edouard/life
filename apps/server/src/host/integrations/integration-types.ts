import type {
  IntegrationAppearance,
  Requirement,
} from "../../wire/integration";

export type PendantChoice = "held" | "none" | "undecided";

/** What a broken source's "Try again" can actually repair: `"voice"` refreshes/starts the voice server, `"none"` means no automatic retry can fix it. */
export type BrokenRetry = "none" | "voice";

export type IntegrationStateWire =
  | "off"
  | "waiting_on_user"
  | "connecting"
  | "working"
  | "broken";

export type MetRequirementWire = Requirement & {
  done: boolean;
  isUnread?: true;
};

export type NetworkSetupWire =
  | "connected"
  | "finish"
  | "needs_keys"
  | "off"
  | "offered"
  | "sign_in_again"
  | "unknown";

/**
 * Whether this computer has a pendant: a held pendant on a paired phone beats a saved `phone.noPendant` choice
 * (another phone may have saved it), so only when no pendant is held does `phone.noPendant` mean `"none"`.
 */
export function pendantChoiceOf({
  hasPendant,
  noPendant,
}: {
  hasPendant: boolean | undefined;
  noPendant: boolean | undefined;
}): PendantChoice {
  if (hasPendant === true) {
    return "held";
  }
  return noPendant === true ? "none" : "undecided";
}

/** A range "How far back" offers the AI's integration: its first day, its label, and what reading from it costs. */
export interface HowFarBackChoice {
  from: string;
  hours: number;
  label: string;
  /** Life's recommended default range for setup. */
  pick?: true;
  tokens: number;
  usd?: number;
}

/**
 * "How far back" in the AI's integration: the ranges to read his history from (none while his sources are still
 * counted), and the day he picked.
 */
export interface HowFarBack {
  choices: HowFarBackChoice[];
  picked?: string;
}

/** An integration as every surface shows it: its terms, its state now, and why when it waits on him or is broken. */
export interface Integration {
  /** A settings link only navigates. A computer step opens through open_mac_setup_step on request. */
  fixAt?: string;
  openStep?: string;
  /** Optional visual metadata (accent colour and symbol) supplied by a built-in or plugin source. */
  appearance?: IntegrationAppearance;
  /** The backfill's line for a source: "reading 2019, about 3 hours left", or its paused import's. */
  backfill?: string;
  /** On a messaging integration: whether its bridge or linked device holds an active session; none where this host can link neither. */
  bridgeLinked?: boolean;
  /** When `state === "broken"`, overrides the default archive/bridge retry: `"voice"` retries the voice server, `"none"` shows `why` with no misleading retry. */
  brokenRetry?: BrokenRetry;
  /** On a messaging integration: true when his phone can add it (`reconnect_messaging_network`), nothing being there yet. */
  canAddFromPhone?: true;
  /** On a messaging integration: true when its added bridge needs signing in and can reconnect from his phone (`reconnect_messaging_network`). */
  canReconnectFromPhone?: true;
  /** On a messaging integration: true when its bridge folder exists on disk and can be removed from the app (`remove_messaging_network`). */
  canRemove?: true;
  group: "ai" | "voice" | "sources" | "messaging";
  /** What a source holds, as one line: "48,000 messages since 2014". */
  holds?: string;
  /** "How far back" the AI's integration offers: the ranges, and the one he picked. */
  howFarBack?: HowFarBack;
  icon: string;
  id: string;
  /** Setup never offers it: Gmail (Google's row turns it on), Apple Health (the phone does), Payments (its plugin switch), an export source not imported. */
  isHiddenInSetup?: true;
  /** On a messaging integration: true while the homeserver isn't installed, so its first sign-in downloads it first. */
  isHomeserverMissing?: true;
  /** One of the checks could not answer. No action was established. */
  isUnread?: true;
  name: string;
  /** On a messaging integration: true only when its bridge needs app keys or sign-in (never missing FDA or a down store). */
  needsSignIn?: true;
  privacy: string;
  requirements: MetRequirementWire[];
  /** On a messaging integration: what setting it up asks next (`network-setup.ts`); none when this host can't offer it. */
  setup?: NetworkSetupWire;
  state: IntegrationStateWire;
  /** The source it reads (`SourceName`), a messaging network's its own: what Your data's Hide from memory names (`memory.hiddenSources`); none for the AI or payments. */
  source?: string;
  /** True when the underlying local store path itself is absent (`ENOENT`), distinct from missing Full Disk Access. */
  storeAbsent?: true;
  value: { answer: string; ask: string };
  why?: string;
}

/** Whether a pendant integration has a paired pendant (`device`/`pendant` requirement done). */
export const isPendantPaired = (
  integration: Pick<Integration, "requirements">,
  defaultWhenAbsent = false
): boolean => {
  const req = integration.requirements.find(
    (r) => r.kind === "device" && r.what === "pendant"
  );
  return req ? req.done : defaultWhenAbsent;
};
