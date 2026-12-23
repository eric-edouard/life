import { settings } from "../../core/settings";
import { changeSetting } from "../settings/settings-gate";

// Both a deliberate link and a successful text import enable reading. Neither enables sends.
export async function enableWhatsapp() {
  const { sources } = settings();
  if (!sources.includes("whatsapp")) {
    await changeSetting(
      [{ key: "sources", value: [...sources, "whatsapp"] }],
      "setup: read WhatsApp",
      "setup",
      { by: "tap" }
    );
  }
}
