// Public phone surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export { storeHistory, visitsTo, whereVisits } from "./location";
export { placeName } from "./places";
