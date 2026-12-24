import { join } from "node:path";

import { z } from "zod";

import { abortError, execOk } from "../../core/proc";
import { writeSecret } from "../../core/secret";
import { matrixService } from "../../sources/matrix/matrix-service";
import { HOMESERVER_ENV, HOMESERVER_REGISTER } from "./bridge-programs";

const { BRIDGES, HOMESERVER_URL } = matrixService;
const SYNAPSE_DIR = join(BRIDGES, "synapse");
const HOMESERVER_YAML = join(SYNAPSE_DIR, "homeserver.yaml");

const MatrixLoginResponseSchema = z.object({
  access_token: z.string().optional(),
  errcode: z.string().optional(),
  error: z.string().optional(),
});

type MatrixLoginResponse = z.infer<typeof MatrixLoginResponseSchema>;

const loginOwnerToHomeserver = async (
  password: string,
  signal?: AbortSignal
): Promise<{ body: MatrixLoginResponse; ok: boolean; status: number }> => {
  const res = await fetch(`${HOMESERVER_URL}/_matrix/client/v3/login`, {
    body: JSON.stringify({
      identifier: { type: "m.id.user", user: "owner" },
      password,
      type: "m.login.password",
    }),
    method: "POST",
    signal,
  });
  const parsed = MatrixLoginResponseSchema.safeParse(
    await res.json().catch(() => ({}))
  );
  return {
    body: parsed.success ? parsed.data : {},
    ok: res.ok,
    status: res.status,
  };
};

const registerOwnerOnHomeserver = (
  password: string,
  signal?: AbortSignal
): Promise<string> =>
  execOk(
    [
      HOMESERVER_REGISTER,
      "-c",
      HOMESERVER_YAML,
      "-u",
      "owner",
      "-p",
      password,
      "-a",
      HOMESERVER_URL,
    ],
    {
      cwd: SYNAPSE_DIR,
      env: { ...process.env, ...HOMESERVER_ENV },
      group: true,
      signal,
    }
  );

/**
 * Ensures the homeserver's owner account is registered and returns its access token.
 * When `saved.password` exists without `saved.token` (a prior run died after saving the password, before registration
 * finished), tries login first and falls back to `register_new_matrix_user` on 403 / `M_FORBIDDEN` before retrying.
 */
export async function ensureOwnerHomeserverToken(
  saved: { password?: string; token?: string },
  deps: {
    login?: (
      password: string,
      signal?: AbortSignal
    ) => Promise<{ body: MatrixLoginResponse; ok: boolean; status: number }>;
    register?: (password: string, signal?: AbortSignal) => Promise<unknown>;
    save?: (data: { password: string; token?: string }) => void;
  } = {},
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted === true) {
    throw abortError();
  }
  if (saved.token !== undefined && saved.token !== "") {
    return saved.token;
  }
  const login = deps.login ?? loginOwnerToHomeserver;
  const register = deps.register ?? registerOwnerOnHomeserver;
  const save =
    deps.save ??
    ((data: { password: string; token?: string }) =>
      writeSecret("matrix", JSON.stringify(data)));
  const isFresh = saved.password === undefined || saved.password === "";
  const password =
    saved.password !== undefined && saved.password !== ""
      ? saved.password
      : crypto.randomUUID();
  if (isFresh) {
    save({ password });
    await register(password, signal);
  }
  let attempt = await login(password, signal);
  const isUnregistered =
    !isFresh &&
    !attempt.ok &&
    (attempt.status === 403 || attempt.body.errcode === "M_FORBIDDEN");
  if (isUnregistered) {
    await register(password, signal);
    attempt = await login(password, signal);
  }
  const token = attempt.body.access_token;
  if (!(attempt.ok && token !== undefined && token !== "")) {
    throw new Error(
      `the homeserver refused his login: ${attempt.body.error ?? attempt.status}`
    );
  }
  save({ password, token });
  return token;
}
