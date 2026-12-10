// Public mac surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export { MAC_PROTOCOL, type MacSocket, macSocket } from "./mac-socket";
export { MacGone, type ModelReply } from "./mac-types";
export { macView } from "./mac-watch-view";
export {
  type MacModel,
  type ModelCall,
  type ModelSession,
  macProvider,
} from "./providers";
