// The environment a child CLI needs, without Life paths, startup effects or secrets.

export const MODEL_ENV = [
  ..."HOME LANG LC_ALL LOGNAME PATH SHELL TERM TMPDIR USER".split(" "),
  ..."APPDATA LOCALAPPDATA PATHEXT SystemRoot TEMP TMP USERPROFILE".split(" "),
];

export const cliEnv = () =>
  Object.fromEntries(
    MODEL_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))
  );
