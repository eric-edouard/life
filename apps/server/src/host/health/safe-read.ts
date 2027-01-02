import { thrownErrorOf } from "../../core/thrown-error";

/** A read that may fail: its error, never a throw (one broken store never blanks the status snapshot). */
export async function safe<T>(read: () => Promise<T> | T) {
  try {
    return { ok: true as const, value: await read() };
  } catch (e) {
    return { error: thrownErrorOf(e).message, ok: false as const };
  }
}
