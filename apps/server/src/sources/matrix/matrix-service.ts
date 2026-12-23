import {
  BRIDGES,
  HOMESERVER_URL,
  joinRoom,
  memberNamesOf,
  OWNER,
  REFUSED,
  readInvitedRooms,
  readOwnerAccount,
  readSync,
  readYaml,
  SEND_STATUS,
  SERVER,
} from "./matrix-homeserver";
import {
  areSignedIn,
  bridgeBlockOf,
  cookieValues,
  hasStates,
  isBridgeAdded,
  isBridgeLinked,
  readBlock,
  readLogins,
  signInOf,
  startLogin,
  submitLoginStep,
  unlinkBridge,
} from "./matrix-login";
import { pastedValues } from "./matrix-pasted-request";
import {
  forgetForm,
  pinFromInstructions,
  readPin,
  rememberForm,
  signBackIn,
  submitRememberedForm,
} from "./matrix-remembered-sign-in";

// Public facade for the local Matrix homeserver & bridge sign-in/lifecycle service (`sources/matrix/matrix-service.ts`).
// Keeps homeserver/login/matrix-remembered-sign-in internals behind one documented public surface while preserving the
// `scripts/gates/imports.test.ts` pins on room joins (`joinMatrixRoom`) and `/sync` (`readMatrixSync`).

export type MatrixLogin = Awaited<ReturnType<typeof readLogins>>[number];
export type MatrixLoginStep = Awaited<ReturnType<typeof startLogin>>;
export type MatrixCookieStep = NonNullable<MatrixLoginStep["cookies"]>;
export type MatrixSyncAnswer = NonNullable<
  Awaited<ReturnType<typeof readSync>>
>;

/** The one public door to join a Matrix room from host (`host/messaging/chat-sync.ts` alone, pinned by `scripts/gates/imports.test.ts`). */
export const joinMatrixRoom: typeof joinRoom = (...args) => joinRoom(...args);

/** The one public door to `/sync` from host (`host/messaging/chat-sync.ts` alone, pinned by `scripts/gates/imports.test.ts`). */
export const readMatrixSync: typeof readSync = (...args) => readSync(...args);

/** Narrow public service object for Matrix homeserver & bridge lifecycle operations outside `sources/`. */
export const matrixService = {
  areSignedIn,
  BRIDGES,
  bridgeBlockOf,
  cookieValues,
  forgetForm,
  HOMESERVER_URL,
  hasStates,
  isBridgeAdded,
  isBridgeLinked,
  memberNamesOf,
  OWNER,
  pastedValues,
  pinFromInstructions,
  REFUSED,
  readBlock,
  readInvitedRooms,
  readLogins,
  readOwnerAccount,
  readPin,
  readYaml,
  rememberForm,
  SEND_STATUS,
  SERVER,
  signBackIn,
  signInOf,
  startLogin,
  submitLoginStep,
  submitRememberedForm,
  unlinkBridge,
} as const;
