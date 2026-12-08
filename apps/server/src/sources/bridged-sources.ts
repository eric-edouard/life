import { bridgedSource } from "./bridged";
import type { Descriptor, ExportDoor } from "./contract";
import { instagramExportDoor } from "./instagram-export";
import { NETWORKS, type Network } from "./networks";

// The bridged networks as sources: above both the bridge reader and an export that lands in a bridge's archive.

/** The networks whose own export `import` brings into their archive. */
const EXPORTS: Partial<Record<Network["name"], ExportDoor>> = {
  instagram: instagramExportDoor,
};

/** Every bridged network as a source, in NETWORKS order: all but the one read by its own app (WhatsApp). */
export const bridgedSources = NETWORKS.filter(
  (n: Network) => !n.readByItsApp
).map((n): Descriptor => {
  const exports = EXPORTS[n.name];
  return { ...bridgedSource(n), ...(exports ? { exports } : {}) };
});
