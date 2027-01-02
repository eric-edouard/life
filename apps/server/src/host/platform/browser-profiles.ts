import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { isWindowsRenameBusy } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { WINDOWS } from "../../core/platform";
import { SECRET_DIRS } from "../../core/secret";
import { keepOutOfBackups, lockProfileDir } from "./browser-platform";

// The sign-ins he chose to keep ("Stay signed in"), each a profile folder of Life's own browser (D05).
// Owner rulings of 30 Dec 2026:
// - Persist explicitly opted-in account sessions as long as needed (no Life-imposed idle timeout).
// - Accept Life's existing same-user threat boundary for retained profiles (mode 0o700 / 0o600 under
//   `LIFE_STATE_DIR/browser-profiles/`, excluded from every backup (Time Machine too), export, sync and git, single-writer lease,
//   private CDP pipe).
// Never stores passwords or cookies in the registry; revocation denies new leases, closes active sessions,
// deletes the entire opaque profile folder, and leaves `state: "revoking"` if deletion is still pending.

const ProfileRecordSchema = z.object({
  account: z.string().min(1),
  createdAt: z.string().min(1),
  createdByRef: z.string().min(1).optional(),
  id: z.string().regex(/^prof_[0-9a-f]{24}$/u),
  lastUsedAt: z.string().min(1),
  origin: z.string().min(1),
  state: z.enum(["active", "pending", "revoking"]),
});

const RegistrySchema = z.object({
  profiles: z.array(ProfileRecordSchema),
  version: z.literal(1),
});

export type BrowserProfileRecord = z.infer<typeof ProfileRecordSchema>;

export interface ProfileLease {
  readonly dir: string;
  /** True once this lease's profile has been revoked while held. */
  isRevoked: () => boolean;
  readonly leaseId: string;
  readonly profile: BrowserProfileRecord;
  /** Releases the lease; when already revoked during launch, awaits profile cleanup. */
  release: () => Promise<void>;
  /** Binds the live browser's `close` handle; invokes it immediately if already revoked. */
  setRevoker: (onRevoke: () => Promise<void> | void) => void;
}

export interface BrowserProfileStoreOptions {
  /** Override base directory for tests (defaults to `LIFE_STATE_DIR/browser-profiles`). */
  baseDir?: string;
  /** Override directory deletion for testing pending-removal retry semantics. */
  removeDir?: (dir: string) => Promise<void>;
}

const REGISTRY_FILE = "registry.json";
const CLEANUP_RETRIES = 5;

/** Another browser holds this profile now: it frees when that one closes. */
export class ProfileInUse extends Error {}

/** Whether `a` and `b` keep the same person signed in to the same site. */
const isSameSignIn = (
  a: Pick<BrowserProfileRecord, "account" | "origin">,
  b: Pick<BrowserProfileRecord, "account" | "origin">
): boolean =>
  a.origin === b.origin && a.account.toLowerCase() === b.account.toLowerCase();

const canonicalOriginOf = (rawUrl: string): string => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Retained browser profiles require an https origin.");
  }
  return parsed.origin;
};

const defaultRemoveDir = async (dir: string): Promise<void> => {
  await rm(dir, {
    force: true,
    maxRetries: CLEANUP_RETRIES,
    recursive: true,
    retryDelay: 200,
  });
};

export class BrowserProfileStore {
  private readonly baseDir: string;
  private readonly removeDir: (dir: string) => Promise<void>;
  private readonly activeLeases = new Map<
    string,
    {
      leaseId: string;
      onRevoke?: () => Promise<void> | void;
      revoked: boolean;
    }
  >();
  private registryQueue: Promise<unknown> = Promise.resolve();

  constructor(options: BrowserProfileStoreOptions = {}) {
    this.baseDir = options.baseDir ?? SECRET_DIRS.browserProfiles;
    this.removeDir = options.removeDir ?? defaultRemoveDir;
  }

  /** Serializes read-modify-write mutations of `registry.json` without holding the lock across `onRevoke` or `rm`. */
  private withRegistryLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.registryQueue.then(fn, fn);
    this.registryQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private registryPath(): string {
    return join(this.baseDir, REGISTRY_FILE);
  }

  /** Returns the opaque on-disk directory path for `profileId`. */
  profileDir(profileId: string): string {
    if (!/^prof_[0-9a-f]{24}$/u.test(profileId)) {
      throw new Error("Invalid browser profile id.");
    }
    return join(this.baseDir, profileId);
  }

  private async ensurePrivateDirectory(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory())
      throw new Error("Invalid browser profile directory.");
    await lockProfileDir(dir);
  }

  private async readRegistry(): Promise<BrowserProfileRecord[]> {
    const path = this.registryPath();
    if (!existsSync(path)) {
      return [];
    }
    if (
      !(await lstat(this.baseDir)).isDirectory() ||
      !(await lstat(path)).isFile()
    )
      throw new Error("Invalid browser profile registry.");
    const raw = await readFile(path, "utf8");
    const parsed = RegistrySchema.parse(JSON.parse(raw));
    return parsed.profiles;
  }

  private async writeRegistry(profiles: BrowserProfileRecord[]): Promise<void> {
    await this.ensurePrivateDirectory(this.baseDir);
    const tmp = `${this.registryPath()}.${randomBytes(6).toString("hex")}.tmp`;
    const payload = `${JSON.stringify({ profiles, version: 1 }, null, 2)}\n`;
    await writeFile(tmp, payload, { encoding: "utf8", mode: 0o600 });
    if (!WINDOWS) {
      await chmod(tmp, 0o600);
    }
    const target = this.registryPath();
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tmp, target);
        return;
      } catch (error) {
        if (attempt >= 5 || !isWindowsRenameBusy(error)) {
          try {
            await rm(tmp, { force: true });
          } catch (cleanupError) {
            log("run.error", {
              ...errorOf(cleanupError),
              step: "browser-profiles.cleanup",
            });
          }
          throw error;
        }
        await Bun.sleep(20 * (attempt + 1));
      }
    }
  }

  /** Lists all active or revoking retained profiles (never incomplete `"pending"` sign-ins). */
  list(): Promise<BrowserProfileRecord[]> {
    return this.withRegistryLock(async () => {
      const all = await this.readRegistry();
      return all.filter((p) => p.state !== "pending");
    });
  }

  /**
   * Creates a profile for one sign-in to an exact HTTPS origin, `"pending"` until `activate(id)`: an abandoned sign-in is
   * never listed or read. A sign-in kept before stays in use until then. Refused where backups can't be kept from it.
   */
  async enroll(
    urlOrOrigin: string,
    account: string,
    createdByRef?: string
  ): Promise<BrowserProfileRecord> {
    const origin = canonicalOriginOf(urlOrOrigin);
    const trimmed = account.trim();
    if (trimmed.length === 0) {
      throw new Error("Account name is required to retain a browser session.");
    }
    return await this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      const now = clock().toISOString();
      const record: BrowserProfileRecord = {
        account: trimmed,
        createdAt: now,
        ...(createdByRef !== undefined && createdByRef !== ""
          ? { createdByRef }
          : {}),
        id: `prof_${randomBytes(12).toString("hex")}`,
        lastUsedAt: now,
        origin,
        state: "pending",
      };
      const dir = this.profileDir(record.id);
      await this.ensurePrivateDirectory(this.baseDir);
      await keepOutOfBackups(this.baseDir);
      await this.ensurePrivateDirectory(dir);
      await this.writeRegistry([...profiles, record]);
      return record;
    });
  }

  /**
   * Keeps a `"pending"` profile once its sign-in succeeded, in the place of any kept before for the same site and account,
   * which are wiped. False when it was signed out meanwhile.
   */
  async activate(profileId: string): Promise<boolean> {
    const replaced = await this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      const record = profiles.find((p) => p.id === profileId);
      if (record === undefined || record.state === "revoking") {
        return undefined;
      }
      const older = profiles.filter(
        (p) =>
          p.id !== profileId && p.state === "active" && isSameSignIn(p, record)
      );
      await this.writeRegistry(
        profiles.map((p) => {
          if (p.id === profileId) {
            return { ...p, state: "active" as const };
          }
          return older.includes(p) ? { ...p, state: "revoking" as const } : p;
        })
      );
      return older;
    });
    for (const { id } of replaced ?? []) {
      await this.revoke(id);
    }
    return replaced !== undefined;
  }

  /** The profile sign-in card `ref` created, kept or still being kept. */
  async readByCreatedRef(
    ref: string
  ): Promise<BrowserProfileRecord | undefined> {
    const profiles = await this.readRegistry();
    return profiles.findLast(
      (p) => p.createdByRef === ref && p.state !== "revoking"
    );
  }

  /**
   * Acquires an exclusive single-writer lease on an active or pending retained profile.
   * Refuses concurrent leases or profiles marked `"revoking"`.
   */
  acquireLease(
    profileId: string,
    onRevoke?: () => Promise<void> | void
  ): Promise<ProfileLease> {
    return this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      const record = profiles.find((p) => p.id === profileId);
      if (record === undefined || record.state === "revoking") {
        throw new Error("Retained browser session is no longer active.");
      }
      if (this.activeLeases.has(profileId)) {
        throw new ProfileInUse(
          "Another task is already using this retained browser session."
        );
      }
      const leaseId = `lease_${randomBytes(8).toString("hex")}`;
      const state: {
        leaseId: string;
        onRevoke?: () => Promise<void> | void;
        revoked: boolean;
      } = {
        leaseId,
        revoked: false,
        ...(onRevoke ? { onRevoke } : {}),
      };

      const now = clock().toISOString();
      const updated: BrowserProfileRecord = { ...record, lastUsedAt: now };
      await this.writeRegistry(
        profiles.map((p) => (p.id === profileId ? updated : p))
      );

      const dir = this.profileDir(profileId);
      await this.ensurePrivateDirectory(dir);
      this.activeLeases.set(profileId, state);

      return {
        dir,
        isRevoked: () => state.revoked,
        leaseId,
        profile: updated,
        release: async (): Promise<void> => {
          const current = this.activeLeases.get(profileId);
          if (current?.leaseId === leaseId) {
            this.activeLeases.delete(profileId);
          }
          if (state.revoked) {
            await this.revoke(profileId);
          }
        },
        setRevoker: (revoker: () => Promise<void> | void) => {
          state.onRevoke = revoker;
          if (state.revoked) {
            Promise.resolve(revoker()).catch((error: unknown) => {
              log("run.error", {
                ...errorOf(error),
                step: "browser-profiles.revoke",
              });
            });
          }
        },
      };
    });
  }

  /**
   * Revokes a retained profile:
   * 1. Marks `state: "revoking"` under the registry lock so no new lease can be acquired.
   * 2. If a lease is launching without an `onRevoke` handle yet, keeps `state: "revoking"` and returns
   *    `pending: true` so the folder is never deleted under a spawning browser (cleaned up on `release()` or sweep).
   * 3. Otherwise stops any in-flight leased session via `onRevoke()`, deletes the entire opaque profile directory,
   *    and removes the registry record only once deletion succeeds.
   */
  async revoke(
    profileId: string
  ): Promise<{ deleted: boolean; pending: boolean }> {
    const decision = await this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      const record = profiles.find((p) => p.id === profileId);
      if (record === undefined) {
        return { kind: "missing" as const };
      }
      if (record.state !== "revoking") {
        await this.writeRegistry(
          profiles.map((p) =>
            p.id === profileId ? { ...p, state: "revoking" as const } : p
          )
        );
      }
      const lease = this.activeLeases.get(profileId);
      if (lease !== undefined) {
        lease.revoked = true;
        if (lease.onRevoke === undefined) {
          // Still launching (e.g., publisher verification in flight): keep record as `revoking` until release().
          return { kind: "launching" as const };
        }
        this.activeLeases.delete(profileId);
        return { kind: "active" as const, onRevoke: lease.onRevoke };
      }
      return { kind: "idle" as const };
    });

    if (decision.kind === "missing") {
      return { deleted: true, pending: false };
    }
    if (decision.kind === "launching") {
      return { deleted: false, pending: true };
    }
    if (decision.kind === "active") {
      await decision.onRevoke();
    }

    const dir = this.profileDir(profileId);
    try {
      await this.removeDir(dir);
    } catch {
      return { deleted: false, pending: true };
    }

    if (existsSync(dir)) {
      return { deleted: false, pending: true };
    }

    await this.withRegistryLock(async () => {
      const latest = await this.readRegistry();
      await this.writeRegistry(latest.filter((p) => p.id !== profileId));
    });
    return { deleted: true, pending: false };
  }

  /** Revokes any retained profile originally created by sign-in card `ref` (survives restarts and browser exits), and names them. */
  async revokeByCreatedRef(ref: string): Promise<string[]> {
    const profiles = await this.readRegistry();
    const ids = profiles.filter((p) => p.createdByRef === ref).map((p) => p.id);
    for (const id of ids) {
      await this.revoke(id);
    }
    return ids;
  }

  /** Retries deletion of any profiles left in `"revoking"` or abandoned `"pending"` state (e.g. after a lock or restart). */
  async sweepPendingRevocations(): Promise<number> {
    const profiles = await this.readRegistry();
    let cleaned = 0;
    for (const p of profiles) {
      if (
        (p.state === "revoking" || p.state === "pending") &&
        !this.activeLeases.has(p.id)
      ) {
        const result = await this.revoke(p.id);
        if (result.deleted) {
          cleaned += 1;
        }
      }
    }
    return cleaned;
  }
}
