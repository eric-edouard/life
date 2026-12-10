// The setup catalog, as this folder's modules import it. The page never loads this file: its server answers
// `/setup-catalog.js` with the same values written out (`setup-server.ts`), since the page can't reach `core/`. Here, for
// Bun (the tests), it is the catalog itself.
import { SETUP_CATALOG as CATALOG } from "../../../core/mac-step-catalog";

export const SETUP_CATALOG = CATALOG;
