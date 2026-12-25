import type { Descriptor, ExportDoor } from "../shared/contract";
import type { Network } from "../shared/networks";
import { NETWORKS } from "../shared/networks";
import { bridgedSource } from "./bridged";
import { bridgedMessaging } from "./bridged-chats";

// The bridged networks as sources: above the bridge reader and its chat reads; network-specific export doors are wired by the source registry.

/** Every bridged network as a source, in NETWORKS order: WhatsApp has its own archive descriptor. */
export const bridgedSourcesOf = (
  exportsByNetwork: Partial<Record<Network["name"], ExportDoor>> = {}
): Descriptor[] =>
  NETWORKS.filter((n: Network) => n.name !== "whatsapp").map(
    (n): Descriptor => {
      const exports = exportsByNetwork[n.name];
      return {
        ...bridgedSource(n),
        messaging: bridgedMessaging(n),
        ...(exports ? { exports } : {}),
      };
    }
  );
