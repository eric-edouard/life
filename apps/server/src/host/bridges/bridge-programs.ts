import { join } from "node:path";

import { WINDOWS } from "../../core/platform";
import { matrixService } from "../../sources/matrix/matrix-service";

const { BRIDGES } = matrixService;

// Where each installed messaging program sits in his data folder: the one place that spells those paths, on both systems.

const EXE = WINDOWS ? ".exe" : "";
/** The scripts folder of the homeserver's Python environment. */
const VENV = join(
  BRIDGES,
  "synapse",
  ".venv",
  WINDOWS ? "Scripts" : "bin"
);

/** `network`'s bridge, copied out of the app into its own folder. */
export const bridgeProgram = (network: string): string =>
  join(BRIDGES, network, `bridge${EXE}`);

/** The homeserver's own Python. */
export const HOMESERVER_PYTHON = join(VENV, `python${EXE}`);

/** Makes his account on the homeserver; there once Synapse is installed. */
export const HOMESERVER_REGISTER = join(VENV, `register_new_matrix_user${EXE}`);
