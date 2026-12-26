// Zero-dependency credential masker for stdin->stdout pipelines (release-main.sh, scrub-check.ts --mask).
// Runs with no node_modules or workspace links so masking never fails or SIGPIPEs before/during `bun install`.

/** One source for git grep's PCRE and JavaScript's RegExp. */
export const CREDENTIAL_SOURCE = [
  "-----BEGIN [A-Z ]*PRIVATE KEY-----",
  "\\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}",
  "\\bgh[pousr]_[A-Za-z0-9]{30,}",
  "\\bAKIA[0-9A-Z]{16}\\b",
  "\\b[Bb]earer\\s+[A-Za-z0-9._~+/-]{30,}=*",
  "\\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,}", // Resend
  "\\bFlyV1 [A-Za-z0-9_+/=,-]{40,}|\\bfo1_[A-Za-z0-9_-]{30,}", // Fly
  "\\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}", // Stripe
  "\\bxox[abprs]-[A-Za-z0-9-]{20,}", // Slack
  "\\bAIza[0-9A-Za-z_-]{35}\\b", // Google
  "\\bhf_[A-Za-z0-9]{20,}", // Hugging Face
  "\\bnpm_[A-Za-z0-9]{36}\\b", // npm
  "\\bops_[A-Za-z0-9_-]{40,}\\b", // 1Password service account
].join("|");

const PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu;
const CREDENTIAL = new RegExp(CREDENTIAL_SOURCE, "g");

/** `text` with every credential-shaped string replaced. */
export const maskCredentials = (text: string): string =>
  text.replace(PRIVATE_KEY, "[credential]").replace(CREDENTIAL, "[credential]");

/** Buffers complete log lines so a credential split across chunks is never written in parts. */
export function credentialLines(write: (text: string) => void) {
  let pending = "";
  let isPrivateKey = false;
  const emit = (line: string) => {
    if (line.includes("-----BEGIN ") && line.includes("PRIVATE KEY-----")) {
      isPrivateKey = true;
    }
    if (isPrivateKey) {
      write("[credential]\n");
      if (line.includes("-----END ") && line.includes("PRIVATE KEY-----")) {
        isPrivateKey = false;
      }
    } else {
      write(maskCredentials(line));
    }
  };
  return {
    write(chunk: string) {
      pending += chunk;
      let end = pending.indexOf("\n");
      while (end >= 0) {
        emit(pending.slice(0, end + 1));
        pending = pending.slice(end + 1);
        end = pending.indexOf("\n");
      }
    },
    end() {
      if (pending.length > 0) {
        emit(pending);
      }
      pending = "";
    },
  };
}

/** Copies stdin to stdout with credentials masked. */
export async function maskStdin(): Promise<void> {
  const lines = credentialLines((text) => {
    process.stdout.write(text);
  });
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    lines.write(decoder.decode(chunk, { stream: true }));
  }
  lines.write(decoder.decode());
  lines.end();
}

if (import.meta.main) {
  await maskStdin();
}
