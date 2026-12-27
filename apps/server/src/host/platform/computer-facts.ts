import { LOCAL_SPEECH_LANGUAGES } from "../../core/local-speech-languages";
import type { ComputerShape, HostComputer } from "../../wire/host-computer";

export type { ComputerShape, HostComputer } from "../../wire/host-computer";

const GB = 1e9;
const GB_PER_TB = 1000;

const APPLE = /^Apple /;

export const LOCAL_LANGUAGES = LOCAL_SPEECH_LANGUAGES.map(([, name]) => name);

export const freeSpaceOf = (bytes: number) => {
  const gigabytes = bytes / GB;
  return gigabytes >= GB_PER_TB
    ? `${(gigabytes / GB_PER_TB).toFixed(1)} TB`
    : `${Math.round(gigabytes)} GB`;
};

export const computerLineOf = (parts: {
  chip?: string;
  free: string;
  memory?: string;
  name?: string;
}) =>
  `${[parts.name, parts.chip?.replace(APPLE, ""), parts.memory, parts.free]
    .filter(Boolean)
    .join(" · ")} free`;

/** Whether a Mac can recognize a voice: the speaker model is small, so any memory does. */
export const canRecognize = (facts: { chip: string; macosMajor: number }) =>
  facts.chip.startsWith("Apple") && facts.macosMajor >= 14;

/** Whether a Mac can transcribe by itself, recognizing voices too. */
export const isCapable = (facts: {
  chip: string;
  gigabytes: number;
  macosMajor: number;
}) => canRecognize(facts) && facts.gigabytes >= 16;

/** What the speech service runs here: transcription and voice recognition (`full`), or `recognition` alone. */
export type SpeechMode = "full" | "recognition";

/**
 * Which of them this computer needs, if any. One that can transcribe runs both, whatever is chosen, since a Mac also
 * hears dictation with them; Windows hears none, so on cloud transcription it only recognizes. One that can't
 * transcribe only recognizes, while the cloud transcribes and he keeps recognition on. Pure.
 */
export const speechModeOf = (of: {
  capable: boolean;
  recognizes: boolean;
  speakers: boolean;
  transcriber?: string;
  /** The host's `hearsDictation`. */
  hearsDictation: boolean;
}): SpeechMode | undefined => {
  const isCloud = of.transcriber === "mai";
  if (of.capable && (of.hearsDictation || !isCloud)) {
    return "full";
  }
  return isCloud && of.recognizes && of.speakers ? "recognition" : undefined;
};

/** Whether a Mac's `machine_name` names a desktop Mac (Mac mini, iMac, Mac Studio, Mac Pro) vs a laptop (pure). */
export const computerShapeOf = (machineName?: string): ComputerShape =>
  /\b(mac\s*mini|imac|mac\s*studio|mac\s*pro)\b/i.test(machineName ?? "")
    ? "mini"
    : "laptop";

/** What the phone draws for this computer: Mac mini (with or without a screen) or a laptop (pure). */
export const hostComputerOf = (
  machine: { machine_name?: string },
  displays?: readonly { spdisplays_ndrvs?: readonly unknown[] }[]
): HostComputer => {
  const shape = computerShapeOf(machine.machine_name);
  if (shape !== "mini") {
    return { shape };
  }
  const hasScreen = displays
    ? displays.some((display) => (display.spdisplays_ndrvs?.length ?? 0) > 0)
    : undefined;
  return hasScreen === undefined ? { shape } : { hasScreen, shape };
};

export const macComputerOf = (
  machine: {
    chip_type?: string;
    machine_name?: string;
    physical_memory?: string;
  },
  isCapableHere: boolean,
  free: string
) => {
  const chip = machine.chip_type ?? "";
  return {
    capable: isCapableHere,
    line: computerLineOf({
      chip,
      free,
      memory: machine.physical_memory,
      name: machine.machine_name,
    }),
    localLanguages: isCapableHere ? [...LOCAL_LANGUAGES] : [],
  };
};
