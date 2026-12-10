import { statfsSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { parse } from "node:path";
import { Command } from "commander";
import { z } from "zod";
import { APP_DATA, HOME, WINDOWS } from "../core/platform";
import { exec } from "../core/proc";
import { baseLanguageOf, languageCodeOf } from "../memory/languages";
import { type ExitSlot, runCommander, setExit } from "./cli-output";

// What this computer is, for setup's first step: its name, chip, memory and free space, and whether it can hear his
// voice itself. The Mac app and a Windows host read it through `life computer`, so neither keeps its own copy.

const GB = 1e9;
const APPLE = /^Apple /;
/** Languages local speech (Parakeet) hears on a capable Mac without ElevenLabs; the one list setup reads. */
export const LOCAL_LANGUAGES = [
  "English",
  "French",
  "German",
  "Spanish",
  "Italian",
  "Portuguese",
] as const;
/** Languages the speech service routes to Scribe (`speech` mode) while local speech hears the rest. */
export const ROUTED_LANGUAGES = ["Thai"] as const;

/** Voice's language modes, its `transcriber` switch (`apps/voice/apps/server/openapi.json`, `Switches`). */
const LANGUAGE_MODES = ["scribe", "speech", "local"] as const;
export type LanguageMode = (typeof LANGUAGE_MODES)[number];

const codesOf = (names: readonly string[]) =>
  new Set(names.flatMap((n) => languageCodeOf(n) ?? []));
const LOCAL_CODES = codesOf(LOCAL_LANGUAGES);
const ROUTED_CODES = codesOf(ROUTED_LANGUAGES);

/**
 * Voice's automatic language mode (`transcriber` switch) from his BCP 47 `languages`: `scribe` when this computer
 * cannot hear speech locally, when no languages are listed, or when any falls outside `LOCAL_LANGUAGES` and
 * `ROUTED_LANGUAGES`; `local` when all are local; `speech` when local plus routed. Pure.
 */
export function automaticTranscriberOf(
  languages: readonly string[] | undefined,
  capable = !WINDOWS && isCapableHere()
): LanguageMode {
  if (!(capable && languages && languages.length > 0)) {
    return "scribe";
  }
  const bases = languages.map(baseLanguageOf);
  if (bases.every((c) => LOCAL_CODES.has(c))) {
    return "local";
  }
  return bases.every((c) => LOCAL_CODES.has(c) || ROUTED_CODES.has(c))
    ? "speech"
    : "scribe";
}

/** A number of bytes as the Finder writes a free space: in GB, or in TB with one decimal. */
export const freeSpaceOf = (bytes: number) => {
  const gigabytes = bytes / GB;
  return gigabytes >= 1000
    ? `${(gigabytes / 1000).toFixed(1)} TB`
    : `${Math.round(gigabytes)} GB`;
};

/** "MacBook Air · M2 · 16 GB · 212 GB free": the parts the system answered, the chip without "Apple". */
export const computerLineOf = (parts: {
  chip?: string;
  free: string;
  memory?: string;
  name?: string;
}) =>
  `${[parts.name, parts.chip?.replace(APPLE, ""), parts.memory, parts.free]
    .filter(Boolean)
    .join(" · ")} free`;

/** Whether this computer can hear his voice itself: an Apple chip, macOS 14 or later, 16 GB of memory or more. */
export const isCapable = (facts: {
  chip: string;
  gigabytes: number;
  macosMajor: number;
}) =>
  facts.chip.startsWith("Apple") &&
  facts.macosMajor >= 14 &&
  facts.gigabytes >= 16;

/** Fast synchronous check on this machine, using the same `isCapable` rule: Apple Silicon macOS 14+ (Darwin 23+) with at least 16 GB RAM. */
export const isCapableHere = () =>
  isCapable({
    chip:
      process.platform === "darwin" && process.arch === "arm64" ? "Apple" : "",
    gigabytes: Math.round(totalmem() / 1024 ** 3),
    macosMajor:
      process.platform === "darwin" ? Number.parseInt(release(), 10) - 9 : 0,
  });

/** The Mac's hardware as `system_profiler` answers it, or empty when it didn't. */
async function machineOf() {
  const answered = await exec([
    "/usr/sbin/system_profiler",
    "SPHardwareDataType",
    "-json",
  ]);
  try {
    return JSON.parse(answered.stdout).SPHardwareDataType?.[0] ?? {};
  } catch {
    return {};
  }
}

/** The facts `life computer` prints, read from this computer. */
export async function readComputer() {
  const { bavail, bsize } = statfsSync(WINDOWS ? parse(APP_DATA).root : HOME);
  const free = freeSpaceOf(bavail * bsize);
  if (WINDOWS) {
    return {
      // No local speech on Windows yet.
      capable: false,
      line: computerLineOf({
        // Windows has no machine name of its own here: only its CPU's model.
        chip: cpus()[0]?.model,
        free,
        memory: `${Math.round(totalmem() / 1024 ** 3)} GB`,
      }),
      localLanguages: [] as string[],
    };
  }
  const [machine, version] = await Promise.all([
    machineOf(),
    exec(["/usr/bin/sw_vers", "-productVersion"]),
  ]);
  return macComputerOf(machine, version.stdout, free);
}

/** A Mac's `life computer` answer from what `system_profiler` and `sw_vers` said and its free space. Pure. */
export function macComputerOf(
  machine: {
    chip_type?: string;
    machine_name?: string;
    physical_memory?: string;
  },
  macosVersion: string,
  free: string
) {
  const chip = machine.chip_type ?? "";
  const capable = isCapable({
    chip,
    gigabytes: Number.parseInt(machine.physical_memory ?? "", 10),
    macosMajor: Number.parseInt(macosVersion.trim(), 10),
  });
  return {
    capable,
    line: computerLineOf({
      chip,
      free,
      memory: machine.physical_memory,
      name: machine.machine_name,
    }),
    localLanguages: capable ? [...LOCAL_LANGUAGES] : [],
  };
}

/** Builds `bun life computer` (`[--languages <json> --capable <true|false>]`). */
export function buildComputerCommand(slot: ExitSlot): Command {
  return new Command("computer")
    .description("What this computer is, as JSON for setup")
    .option("--languages <json>", "JSON array of setup language names")
    .option("--capable <bool>", "whether the computer supports local speech")
    .action(
      setExit(
        slot,
        async (
          opts: { capable?: string; languages?: string },
          cmd: Command
        ) => {
          if (opts.languages === undefined && opts.capable === undefined) {
            console.log(JSON.stringify(await readComputer()));
            return 0;
          }
          if (
            opts.languages !== undefined &&
            (opts.capable === "true" || opts.capable === "false")
          ) {
            const names = z.array(z.string()).parse(JSON.parse(opts.languages));
            console.log(
              JSON.stringify(
                setupLanguageModeOf(names, opts.capable === "true")
              )
            );
            return 0;
          }
          cmd.outputHelp({ error: true });
          return 2;
        }
      )
    );
}

/** `life computer`: what this computer is, as JSON for setup's first step. */
export const computerCommand = (args: string[] = []) =>
  runCommander(buildComputerCommand, args);

/** Setup's names mapped on the server; an unknown language makes the whole choice need Scribe. */
export function setupLanguageModeOf(
  names: readonly string[],
  capable: boolean
): LanguageMode {
  const codes = setupLanguageCodesOf(names);
  return automaticTranscriberOf(
    codes.every((code) => code !== undefined) ? codes : undefined,
    capable
  );
}

/** Setup labels resolved to real language codes; Other remains unspecified. */
export const setupLanguageCodesOf = (names: readonly string[]) =>
  names.map(languageCodeOf);
