import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Desktop OAuth app registration only. Reject exports containing user credentials. */
export async function copyGoogleClient(
  dir: string,
  file = process.env.LIFE_GOOGLE_CLIENT
) {
  if (file === undefined || file === "") {
    process.stdout.write("no Google client in this build\n");
    return;
  }
  const raw = await readFile(file, "utf8");
  let doc: { installed?: Record<string, unknown> } | null;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new Error("Invalid Google Desktop OAuth JSON");
  }
  const app = doc?.installed;
  const fields = new Set([
    "client_id",
    "client_secret",
    "project_id",
    "auth_uri",
    "token_uri",
    "auth_provider_x509_cert_url",
  ]);
  if (
    !doc ||
    !app ||
    Object.keys(doc).length !== 1 ||
    typeof app.client_id !== "string" ||
    !app.client_id.endsWith(".apps.googleusercontent.com") ||
    typeof app.client_secret !== "string" ||
    !app.client_secret ||
    !Object.entries(app).every(([key, value]) =>
      key === "redirect_uris"
        ? Array.isArray(value) &&
          value.every((item) => typeof item === "string")
        : fields.has(key) && typeof value === "string"
    )
  ) {
    throw new Error(
      "Expected a Google Desktop OAuth registration without user tokens"
    );
  }
  await writeFile(
    join(dir, "google-client.json"),
    JSON.stringify({ installed: app }),
    { mode: 0o600 }
  );
}
