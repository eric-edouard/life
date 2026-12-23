import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import { changeSetting } from "../settings/settings-gate";

/** WhatsApp's source, by what it is: the one network whose bridge writes an archive of its own. */
export const whatsappHere = () =>
  SOURCES.find((s) => s.bridge?.hasOwnArchive === true);

// Both a deliberate link and a successful text import enable reading. Neither enables sends.
export async function enableWhatsapp() {
  const name = whatsappHere()?.name;
  const { sources } = settings();
  if (name !== undefined && !sources.includes(name)) {
    await changeSetting(
      [{ key: "sources", value: [...sources, name] }],
      "setup: read WhatsApp",
      "setup",
      { by: "tap" }
    );
  }
}
