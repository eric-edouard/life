import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import { changeSetting } from "../settings/settings-gate";

// Both a deliberate link and a successful text import enable reading. Neither enables sends.
export async function enableWhatsapp() {
  const name = SOURCES.find((s) => Boolean(s.linked))?.name;
  if (name === undefined) {
    return;
  }
  const { sources } = settings();
  if (!sources.includes(name)) {
    await changeSetting(
      [{ key: "sources", value: [...sources, name] }],
      "setup: read WhatsApp",
      "setup",
      { by: "tap" }
    );
  }
}
