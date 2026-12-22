// What Claude Code's login prints on Windows, where its page can't be caught: the page to open, or why it failed.

/** Only return known explanations. Raw login output may contain a private link or code. */
export function claudeLoginProblemOf(line: string) {
  if (/git.bash/i.test(line)) {
    return "Claude couldn’t start Git Bash on this PC. Reinstall Life or install Git for Windows, then try again.";
  }
  if (
    /timed? ?out|network|ENOTFOUND|ECONN|certificate|fetch failed/i.test(line)
  ) {
    return "Claude couldn’t reach Anthropic. Check your connection and try again.";
  }
  if (/permission denied|access is denied|EACCES|EPERM/i.test(line)) {
    return "Windows blocked Claude’s login. Check that you can run Claude Code on this PC.";
  }
  return undefined;
}

/** Windows Claude Code also prints a single-use fallback URL. No other CLI output goes to setup. */
export function windowsClaudePageOf(line: string): string | undefined {
  const page = line.trim();
  return /^https:\/\/claude\.ai\/oauth\/authorize\?[A-Za-z0-9_-]{32,160}$/u.test(
    page
  )
    ? page
    : undefined;
}
