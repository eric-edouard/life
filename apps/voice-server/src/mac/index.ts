// Public mac surface; other zones import only this entry. Workers use their narrow leaves.
export { MAC_PROTOCOL, type MacSocket, macSocket } from "./mac-socket";
export { MacGone, type ModelReply } from "./mac-types";
export { macView } from "./mac-watch-view";
export {
  type MacModel,
  type ModelCall,
  type ModelSession,
  macProvider,
} from "./providers";
