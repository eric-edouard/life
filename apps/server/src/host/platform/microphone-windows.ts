import { exec, execOk } from "../../core/proc";
import type { AccessStatus } from "../../memory/asks/access";

// Windows' microphone privacy switches, read from where Settings keeps them. Life reads them and opens their page; it never
// flips them, since they stand for every app on the PC, not for Life.

const CONSENT =
  "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";
/** The PC's own switch, his, and his for desktop apps like Life: any of them off keeps the microphone from Life. */
const SWITCHES = [
  `HKLM\\${CONSENT}`,
  `HKCU\\${CONSENT}`,
  `HKCU\\${CONSENT}\\NonPackaged`,
];

const query = async (key: string) => {
  const { stdout } = await exec(["reg", "query", key, "/v", "Value"], {
    timeout: 10_000,
  });
  return stdout;
};

/** Whether Life may hear the microphone; a switch Windows never wrote is on, as Windows takes it. */
export const readMicrophoneOnWindows = async (
  read = query
): Promise<AccessStatus> =>
  (await Promise.all(SWITCHES.map(read))).some((said) =>
    /\bREG_SZ\s+Deny\b/iu.test(said)
  )
    ? "refused"
    : "done";

/** Settings, at the microphone's switches. */
export const openMicrophoneSettings = async () => {
  await execOk(["cmd", "/c", "start", "", "ms-settings:privacy-microphone"]);
};
