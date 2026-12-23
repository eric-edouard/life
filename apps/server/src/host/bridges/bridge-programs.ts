import { join } from "node:path";

import { matrixService } from "../../sources/matrix/matrix-service";
import { hostPlatform } from "../platform/host-platform";

const { BRIDGES } = matrixService;

// Where each installed messaging program sits in his data folder: the one place that spells those paths, on both systems.

const { exe: EXE, scripts: SCRIPTS } = hostPlatform.bridgeFiles;
/** The scripts folder of the homeserver's Python environment. */
const VENV = join(BRIDGES, "synapse", ".venv", SCRIPTS);

/** `network`'s bridge, copied out of the app into its own folder. */
export const bridgeProgram = (network: string): string =>
  join(BRIDGES, network, `bridge${EXE}`);

/** The homeserver's own Python. */
export const HOMESERVER_PYTHON = join(VENV, `python${EXE}`);

/** Its Python reads and writes files as UTF-8: Windows' own code page breaks on a folder named "Zoé". */
export const HOMESERVER_ENV = { PYTHONUTF8: "1" };

/** Makes his account on the homeserver; there once Synapse is installed. */
export const HOMESERVER_REGISTER = join(VENV, `register_new_matrix_user${EXE}`);
