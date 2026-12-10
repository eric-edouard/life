import { WINDOWS } from "../../core/platform";
import { WINDOWS_HOST } from "../windows/host-platform-windows";
import { MAC_HOST } from "./host-platform-mac";

/** The single operating-system selection for host jobs; tests can select either contract. */
export const hostPlatformFor = (windows: boolean) =>
  windows ? WINDOWS_HOST : MAC_HOST;
export const hostPlatform = hostPlatformFor(WINDOWS);
