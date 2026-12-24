// Whether this gateway is stuck half started: its full routes were refused, so it serves only sign-in and updates and
// every other call answers 404. The process looks alive, so the Mac's menu and window are told here.

let hasFailed = false;

export const noteGatewayStart = (failed: boolean): void => {
  hasFailed = failed;
};

export const hasGatewayStartFailed = (): boolean => hasFailed;

/** What the Mac says about it. */
export const HALF_STARTED =
  "Didn't fully start. Your phone can't use it yet. It keeps trying.";
