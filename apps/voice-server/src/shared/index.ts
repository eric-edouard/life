// Public shared surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export {
  BinaryUuid,
  Build,
  Count,
  Heartbeat,
  HeartbeatUpload,
  MAX_DIAGNOSTIC_BYTES,
  MAX_HEARTBEAT_BYTES,
  Short,
} from "./device-reports";
export { type Interval, overlaps, subtracting, unioned } from "./intervals";
export { captureRange, startsOf } from "./job-map";
export type { MacView } from "./mac-watch";
export { singleFlight } from "./single-flight";
export { type SpanFacts, TimelineSpan } from "./timeline-span";
export { concatTypedArrays } from "./typed-arrays";
export { cosine, type Vector } from "./voice-vectors";
export { Hex64, Instant, OffsetInstant } from "./wire";
