import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import { lockProfileDir } from "./browser-platform";

// Persistent opt-in browser profiles for Life's isolated Stagehand browser (D05).
// Owner rulings of 30 Dec 2026:
// - Persist explicitly opted-in account sessions as long as needed (no Life-imposed idle timeout).
// - Accept Life's existing same-user threat boundary for retained profiles (mode 0o700 / 0o600 under
//   `LIFE_STATE_DIR/browser-profiles/`, excluded from backups, exports, sync and git, single-writer lease,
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
    this.baseDir = options.baseDir ?? join(LIFE_STATE_DIR, "browser-profiles");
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

  private async ensureBaseDir(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    await lockProfileDir(this.baseDir);
  }

  private async readRegistry(): Promise<BrowserProfileRecord[]> {
    const path = this.registryPath();
    if (!existsSync(path)) {
      return [];
    }
    const raw = await readFile(path, "utf8");
    const parsed = RegistrySchema.parse(JSON.parse(raw));
    return parsed.profiles;
  }

  private async writeRegistry(profiles: BrowserProfileRecord[]): Promise<void> {
    await this.ensureBaseDir();
    const tmp = `${this.registryPath()}.${randomBytes(6).toString("hex")}.tmp`;
    const payload = `${JSON.stringify({ profiles, version: 1 }, null, 2)}\n`;
    await writeFile(tmp, payload, { encoding: "utf8", mode: 0o600 });
    if (!WINDOWS) {
      await chmod(tmp, 0o600);
    }
    await rename(tmp, this.registryPath());
  }

  /** Lists all active or revoking retained profiles (never incomplete `"pending"` sign-ins). */
  list(): Promise<BrowserProfileRecord[]> {
    return this.withRegistryLock(async () => {
      const all = await this.readRegistry();
      return all.filter((p) => p.state !== "pending");
    });
  }

  /** Finds an active retained profile for the exact HTTPS `(origin, account)` pair. */
  async findActive(
    urlOrOrigin: string,
    account: string
  ): Promise<BrowserProfileRecord | undefined> {
    const origin = canonicalOriginOf(urlOrOrigin);
    const trimmed = account.trim();
    const profiles = await this.readRegistry();
    return profiles.find(
      (p) =>
        p.state === "active" && p.origin === origin && p.account === trimmed
    );
  }

  /**
   * Creates (or returns existing active) opted-in retained profile for an exact HTTPS `(origin, account)`.
   * Pass `initialState: "pending"` during a sign-in flow so incomplete/abandoned sign-ins never appear as `"active"`
   * until `activate(id)` is called after sign-in succeeds.
   */
  async enroll(
    urlOrOrigin: string,
    account: string,
    createdByRef?: string,
    initialState: "active" | "pending" = "active"
  ): Promise<BrowserProfileRecord> {
    const origin = canonicalOriginOf(urlOrOrigin);
    const trimmed = account.trim();
    if (trimmed.length === 0) {
      throw new Error("Account name is required to retain a browser session.");
    }
    return await this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      const existing = profiles.find(
        (p) =>
          p.state === "active" && p.origin === origin && p.account === trimmed
      );
      if (existing !== undefined) {
        return existing;
      }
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
        state: initialState,
      };
      const dir = this.profileDir(record.id);
      await this.ensureBaseDir();
      await mkdir(dir, { recursive: true });
      await lockProfileDir(dir);
      await this.writeRegistry([...profiles, record]);
      return record;
    });
  }

  /** Promotes a `"pending"` profile to `"active"` once sign-in succeeds (no-op if already active or revoking). */
  activate(profileId: string): Promise<boolean> {
    return this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      const record = profiles.find((p) => p.id === profileId);
      if (record === undefined || record.state === "revoking") {
        return false;
      }
      if (record.state === "active") {
        return true;
      }
      await this.writeRegistry(
        profiles.map((p) =>
          p.id === profileId ? { ...p, state: "active" as const } : p
        )
      );
      return true;
    });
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
        throw new Error(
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
      this.activeLeases.set(profileId, state);

      const now = clock().toISOString();
      const updated: BrowserProfileRecord = { ...record, lastUsedAt: now };
      await this.writeRegistry(
        profiles.map((p) => (p.id === profileId ? updated : p))
      );

      const dir = this.profileDir(profileId);
      await mkdir(dir, { recursive: true });
      await lockProfileDir(dir);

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

  /** Promotes any `"pending"` profile created by `ref` to `"active"` once sign-in succeeds. */
  activateByCreatedRef(ref: string): Promise<number> {
    return this.withRegistryLock(async () => {
      const profiles = await this.readRegistry();
      let activated = 0;
      const next = profiles.map((p) => {
        if (p.createdByRef === ref && p.state === "pending") {
          activated += 1;
          return { ...p, state: "active" as const };
        }
        return p;
      });
      if (activated > 0) {
        await this.writeRegistry(next);
      }
      return activated;
    });
  }

  /** Revokes any retained profile originally created by sign-in card `ref` (survives restarts and Chrome exits). */
  async revokeByCreatedRef(ref: string): Promise<number> {
    const profiles = await this.readRegistry();
    const matches = profiles.filter((p) => p.createdByRef === ref);
    let revoked = 0;
    for (const p of matches) {
      const result = await this.revoke(p.id);
      if (result.deleted) {
        revoked += 1;
      }
    }
    return revoked;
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
