let build = "dev";

export const serverBuild = () => build;

export const setServerBuild = (sha: string | undefined) => {
  build = sha?.slice(0, 7) ?? "dev";
};
