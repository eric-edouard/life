import { MAC_HOST } from "./host-platform-mac";
import { isWindowsHost } from "./host-platform-os";
import { WINDOWS_HOST } from "./host-platform-windows";

/** The single operating-system selection for host jobs; tests can select either contract. */
export const hostPlatformFor = (windows: boolean) =>
  windows ? WINDOWS_HOST : MAC_HOST;
export const hostPlatform = hostPlatformFor(isWindowsHost);
export { isValidBcp47Tag } from "./screen-windows";
