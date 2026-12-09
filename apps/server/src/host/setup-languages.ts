import { z } from "zod";
import { ME } from "../records/truth";
import { changeDirectoryEntry } from "./change-directory-entry";
import { setupLanguageCodesOf } from "./computer";
import { changeSetting } from "./settings-gate";
import { voiceCommand } from "./voice";

/** The setup tap's labels, before anything is written or allowed through Windows' setup door. */
export function parseSetupLanguages(text: string): string[] {
  const names = z
    .array(z.string().min(1))
    .min(1)
    .max(100)
    .parse(JSON.parse(text));
  const codes = setupLanguageCodesOf(names);
  if (names.some((name, i) => name !== "Other" && codes[i] === undefined)) {
    throw new Error("Unknown setup language.");
  }
  return names;
}

/** Setup's language answer uses the directory's one writer; Other selects the existing cloud transcription pin. */
export async function setupLanguages(
  text: string,
  startVoice: () => Promise<number> = () => voiceCommand(["start"])
) {
  const names = parseSetupLanguages(text);
  const said = `Setup languages: ${names.join(", ")}`;
  const languages = [
    ...new Set(
      setupLanguageCodesOf(names).filter((code) => code !== undefined)
    ),
  ];
  if (languages.length) {
    await changeDirectoryEntry({
      action: "edit",
      id: ME,
      kind: "person",
      languages,
      said,
    });
  }
  const exitCode = await startVoice();
  if (exitCode !== 0) {
    return exitCode;
  }
  if (names.includes("Other")) {
    await changeSetting(
      [{ key: "voice.transcriber", value: "scribe" }],
      said,
      "setup",
      { by: "tap" }
    );
  }
  return 0;
}
