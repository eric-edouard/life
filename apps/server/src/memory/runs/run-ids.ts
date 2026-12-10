// memory/ on disk and its search index: every path, the readers of the ledgers and of the index, and what the ledgers
// say of an observation (`observationStatusOf`: where it stands), and commits them to the data repo (`commitMemory`). It appends only what
// the steps that write hand it.

/** A run's id: its start instant with ":" written "-" (also its folder name and the `madeBy.run` of what it wrote). */
export const runId = (d: Date) => d.toISOString().replaceAll(":", "-");

const RUN_TIME = /T(\d\d)-(\d\d)-(\d\d)/;

/** The start instant of a run id. */
export const runAt = (run: string) => run.replace(RUN_TIME, "T$1:$2:$3");
