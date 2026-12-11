import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const macCloudFolders = (
  home: string
): { name: string; path: string }[] => {
  const storage = join(home, "Library/CloudStorage");
  const folders = existsSync(storage) ? readdirSync(storage).sort() : [];
  return [
    {
      name: "iCloud Drive",
      path: join(home, "Library/Mobile Documents/com~apple~CloudDocs"),
    },
    ...folders
      .filter((f) => f.startsWith("GoogleDrive-"))
      .map((f) => ({
        name: "Google Drive",
        path: join(storage, f, "My Drive"),
      })),
    ...folders
      .filter((f) => f.startsWith("OneDrive"))
      .map((f) => ({ name: "OneDrive", path: join(storage, f) })),
  ];
};
