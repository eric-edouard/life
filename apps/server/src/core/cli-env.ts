// The environment a child CLI needs, without Life paths, startup effects or secrets.

export const MODEL_ENV = [
  ..."GIT_TEMPLATE_DIR HOME LANG LC_ALL LOGNAME PATH SHELL TERM TMPDIR USER".split(
    " "
  ),
  ..."APPDATA CLAUDE_CODE_GIT_BASH_PATH LOCALAPPDATA PATHEXT SystemRoot TEMP TMP USERPROFILE".split(
    " "
  ),
];

export const cliEnv = () =>
  Object.fromEntries(
    MODEL_ENV.flatMap((k) =>
      process.env[k] !== undefined &&
      (process.env[k] !== "" || k === "GIT_TEMPLATE_DIR")
        ? [[k, process.env[k]]]
        : []
    )
  );
