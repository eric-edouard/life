const TRAILING_SEP = /[\\/]+$/;

const DRIVE_LETTERS = "DEFGHIJKLMNOPQRSTUVWXYZ".split("");

export const windowsCloudFolders = (
  home: string,
  env: Record<string, string | undefined>
) => {
  const oneDrives = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
    .flatMap((name) => {
      const value = env[name];
      return value !== undefined && value !== "" ? [value] : [];
    })
    .filter((path, i, all) => all.indexOf(path) === i);
  // Windows' own separator, whatever system this runs on: these are Windows paths.
  const mine = home.replace(TRAILING_SEP, "");
  return [
    ...oneDrives.map((path) => ({ name: "OneDrive", path })),
    ...DRIVE_LETTERS.map((letter) => ({
      name: "Google Drive",
      path: `${letter}:\\My Drive`,
    })),
    // Google Drive's mirror mode: `My Drive` in his own folder.
    { name: "Google Drive", path: `${mine}\\My Drive` },
  ];
};
