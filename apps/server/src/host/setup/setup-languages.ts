import { z } from "zod";
import { settings } from "../../core/settings";
import { ME } from "../../records/people-file";
import { changeDirectoryEntry } from "../acts/change-directory-entry";
import { startVoice as startVoiceJobs } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { changeSetting } from "../settings/settings-gate";
import { setupLanguageCodesOf } from "./computer";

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
  startVoice: () => Promise<number> = () => startVoiceJobs()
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
  const hasOther = names.includes("Other");
  if (hasOther || settings().voice?.transcriber === "scribe") {
    if (
      !(await reconcileVoiceSwitches(settings(), { tries: 5, waitMs: 1000 }))
    ) {
      throw new Error("The voice server is not answering.");
    }
    await changeSetting(
      [{ key: "voice.transcriber", value: hasOther ? "scribe" : null }],
      said,
      "setup",
      { by: "tap" }
    );
  }
  return 0;
}
