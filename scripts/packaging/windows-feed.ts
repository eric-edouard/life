const PACKAGE_ID = "LifeApp";
const SHA256_HEX = /^[0-9a-f]{64}$/iu;

interface VelopackFeed {
  Assets?: unknown;
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Packaging and release notes must target the same Full asset. Keep the
// publish job independent of installed workspace dependencies.
export function windowsFeedWith(
  feedJson: string,
  version: string,
  fields: { RollbackShape: string } | { ReleaseNotes: string }
) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(feedJson);
  } catch (error: unknown) {
    throw new Error("releases.win.json is not valid JSON", { cause: error });
  }
  if (!(isRecord(parsed) && Array.isArray((parsed as VelopackFeed).Assets))) {
    throw new Error("releases.win.json is missing an Assets array");
  }

  const assets = (parsed as { Assets: unknown[] }).Assets;
  const matching = assets.filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      entry.PackageId === PACKAGE_ID &&
      entry.Type === "Full" &&
      entry.Version === version
  );
  if (matching.length !== 1) {
    throw new Error(
      `releases.win.json must contain exactly one ${PACKAGE_ID} Full asset for version ${version}, found ${matching.length}`
    );
  }

  const asset = matching[0];
  if (!asset) {
    throw new Error(`releases.win.json has no Full asset for ${version}`);
  }
  if (
    typeof asset.FileName !== "string" ||
    asset.FileName.trim() === "" ||
    typeof asset.SHA256 !== "string" ||
    !SHA256_HEX.test(asset.SHA256) ||
    typeof asset.Size !== "number" ||
    !Number.isInteger(asset.Size) ||
    asset.Size <= 0
  ) {
    throw new Error(
      `releases.win.json Full asset for ${version} is missing valid integrity fields`
    );
  }

  Object.assign(asset, fields);
  return `${JSON.stringify(parsed, null, 2)}\n`;
}
