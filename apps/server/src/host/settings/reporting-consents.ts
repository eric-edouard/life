import { clock } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";

/**
 * Developer reporting is on unless he turned it off (`false`): where a switch holds no consent yet (a fresh install, or
 * one restored, whose backup leaves consents out), Life writes its random ID and start, from now. Run at the watcher's
 * start.
 */
export const mintReportingConsents = (): void => {
  const now = settings().reporting;
  if (now?.analytics !== undefined && now.diagnostics !== undefined) {
    return;
  }
  setSettings(({ reporting }) => {
    const minted = (): [string, number] => [
      crypto.randomUUID(),
      clock().getTime(),
    ];
    return {
      reporting: {
        ...reporting,
        analytics: reporting?.analytics ?? minted(),
        diagnostics: reporting?.diagnostics ?? minted(),
      },
    };
  });
};
