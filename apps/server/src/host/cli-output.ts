// Output and refusal handling shared by the owner-write CLI commands (`bun life settings`, `instructions`, `agents`,
// `pair`, `send-guard`).

/** Prints `value` as formatted JSON and returns exit code 0. */
export const printJson = (value: unknown) => {
  console.log(JSON.stringify(value, null, 2));
  return 0;
};

/** Runs a CLI command body; a thrown refusal prints its message to stderr and exits 2. */
export async function refusingCommand(run: () => number | Promise<number>) {
  try {
    return await run();
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}
