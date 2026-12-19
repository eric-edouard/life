// Reserved by check.ts --promotion. A retry is never evidence that a check passed.
const INTERRUPTED_CHECK = 76;

const lintEcho = "$ bun scripts/gates/ts-static.ts lint";
const lintSignal =
  'error: script "check:lint" was terminated by signal SIGTERM (Polite quit request)';

const isInterruptedStep = (
  name: string,
  killed: NodeJS.Signals | number | null | undefined,
  output: string
): boolean => {
  if (killed === undefined || killed === null || killed === 0) {
    return false;
  }
  const text = output.trim();
  return (
    text === "" ||
    (name === "lint" &&
      (text === lintEcho ||
        text === lintSignal ||
        text === `${lintEcho}\n${lintSignal}`))
  );
};

export { INTERRUPTED_CHECK, isInterruptedStep };
