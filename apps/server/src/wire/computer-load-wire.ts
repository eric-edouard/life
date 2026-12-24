/** How loaded a part of the computer is, worked out on the host so every phone reads the same. */
export type LoadLevel = "fine" | "orange" | "red";

/** A part's use in percent, and its level. */
export interface LoadPart {
  level: LoadLevel;
  percent: number;
}

/** The computer's processor, memory and disk as its page draws them; null where no reading is current. */
export interface ComputerLoad {
  cpu: LoadPart | null;
  disk: (LoadPart & { freeGb: number }) | null;
  memory: LoadPart | null;
}
