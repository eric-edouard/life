import { localAdmission } from "../../host/connector/local-key";

// What the request handlers of the agent tool server's port share: the local key's admission, and a body read by its wire.

/** The admission of the paths his own apps call (the main session, T3's pairing and setup), built once (`keyRefusal` reads the key once): loopback `Host`, no `Origin`, the local key. */
let admission: ReturnType<typeof localAdmission> | undefined;
export const admissionOf = () => {
  admission ??= localAdmission();
  return admission;
};

/** A request's JSON body parsed by the agent tool server's wire (`parse`), or none (no JSON, or not its shape). */
export const portBodyOf = async <T>(
  req: Request,
  parse: (v: unknown) => T | undefined
): Promise<T | undefined> => parse(await req.json().catch(() => null));
