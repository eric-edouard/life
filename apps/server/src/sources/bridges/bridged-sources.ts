import { instagramExportDoor } from "../instagram/instagram-export-copy";
import type { Descriptor, ExportDoor } from "../shared/contract";
import type { Network } from "../shared/networks";
import { NETWORKS } from "../shared/networks";
import { bridgedSource } from "./bridged";
import { bridgedMessaging } from "./bridged-chats";

// The bridged networks as sources: above the bridge reader, its chat reads and an export that lands in a bridge's archive.

/** The networks whose own export `import` brings into their archive. */
const EXPORTS: Partial<Record<Network["name"], ExportDoor>> = {
  instagram: instagramExportDoor,
};

/** Every bridged network as a source, in NETWORKS order: WhatsApp has its own archive descriptor. */
export const bridgedSources = NETWORKS.filter(
  (n: Network) => n.name !== "whatsapp"
).map((n): Descriptor => {
  const exports = EXPORTS[n.name];
  return {
    ...bridgedSource(n),
    messaging: bridgedMessaging(n),
    ...(exports ? { exports } : {}),
  };
});
