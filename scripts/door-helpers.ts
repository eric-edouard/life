import process from "node:process";

export const PIPE = { stderr: "pipe", stdout: "pipe" } as const;
const FENCE = /^\s*(`{3,})([^`]*)$/;
const UNTICKED_BOX = /^\s*(?:>\s*)*(?:[-*+]|\d+\.)\s+\[ \]\s*(.*)$/;

export function runOrExit(cmd: string[]): string {
  const proc = Bun.spawnSync(cmd, PIPE);
  if (proc.exitCode !== 0) {
    console.error(proc.stderr.toString().trim() || `${cmd.join(" ")} failed`);
    process.exit(proc.exitCode || 1);
  }
  return proc.stdout.toString();
}

export function unfencedLines(body: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  let fence = 0;
  for (const [i, text] of body.replaceAll("\r\n", "\n").split("\n").entries()) {
    const m = FENCE.exec(text);
    const ticks = m?.[1]?.length ?? 0;
    if (fence > 0) {
      if (ticks >= fence && !m?.[2]?.trim()) {
        fence = 0;
      }
      continue;
    }
    if (ticks > 0) {
      fence = ticks;
      continue;
    }
    out.push({ line: i + 1, text });
  }
  return out;
}

export const findUntickedCheckboxes = (body: string) =>
  unfencedLines(body).flatMap(({ line, text }) => {
    const m = UNTICKED_BOX.exec(text);
    return m ? [{ line, text: (m[1] ?? "").trim() }] : [];
  });

export function reportDoorResult(
  verb: string,
  label: string,
  errors: string[],
  checkOnly: boolean
): boolean {
  if (errors.length > 0) {
    console.error(
      [`Refusing to ${verb} ${label}:`, ...errors.map((e) => `  - ${e}`)].join(
        "\n"
      )
    );
    process.exit(1);
  }
  if (checkOnly) {
    console.log(`OK: ${label} passes ${verb} checks`);
    return true;
  }
  return false;
}
