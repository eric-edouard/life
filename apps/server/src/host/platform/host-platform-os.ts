/** Whether this host process runs on Windows; kept separate from `host-platform.ts` so setup helpers read it without cycling back into `MAC_HOST`. */
export { WINDOWS as isWindowsHost } from "../../core/platform";
