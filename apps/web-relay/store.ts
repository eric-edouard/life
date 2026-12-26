import { Database } from "bun:sqlite";

// The relay's one store: which Mac each name and own domain belongs to. Routes only, never a key, never an IP address
// (the weekly new-name cap reads `created_at` here; per-Mac ask limits live in memory). A name belongs to its Mac id for good: it is never given out again, even retired.

export interface NameRow {
  account_uri: string;
  created_at: string;
  mac_id: string;
  name: string;
  own_domain: string | null;
  retired_at: string | null;
  transfer_epoch: number;
}

export type TransferOutcome =
  | "epoch_mismatch"
  | "not_found"
  | "ok"
  | "replayed"
  | "retired";

export type Store = ReturnType<typeof openStore>;

/** The store at `path` (`:memory:` in tests), made if new. */
export function openStore(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run(`CREATE TABLE IF NOT EXISTS names (
    name TEXT PRIMARY KEY,
    mac_id TEXT NOT NULL UNIQUE,
    account_uri TEXT NOT NULL,
    created_at TEXT NOT NULL,
    own_domain TEXT UNIQUE,
    retired_at TEXT,
    transfer_epoch INTEGER NOT NULL DEFAULT 0
  )`);
  const columns = db
    .query<{ name: string }, []>("PRAGMA table_info(names)")
    .all();
  if (columns.some((c) => c.name === "last_seen")) {
    db.run("ALTER TABLE names DROP COLUMN last_seen");
  }
  if (!columns.some((c) => c.name === "transfer_epoch")) {
    db.run(
      "ALTER TABLE names ADD COLUMN transfer_epoch INTEGER NOT NULL DEFAULT 0"
    );
  }
  // A row here pauses every new sign-up (the kill switch, admin.ts); the previous image ignores the table.
  db.run("CREATE TABLE IF NOT EXISTS signups_paused (since TEXT NOT NULL)");
  db.run(`CREATE TABLE IF NOT EXISTS aliases (
    name TEXT PRIMARY KEY, mac_id TEXT NOT NULL UNIQUE REFERENCES names(mac_id), created_at TEXT NOT NULL
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS transfer_nonces (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  )`);
  const byName = (name: string): NameRow | undefined => {
    const row = db
      .query<NameRow, [string, string]>(
        "SELECT * FROM names WHERE name = ? OR mac_id = (SELECT mac_id FROM aliases WHERE name = ?)"
      )
      .get(name, name);
    return row ?? undefined;
  };
  const aliasOf = (macId: string) =>
    db
      .query<{ name: string }, [string]>(
        "SELECT name FROM aliases WHERE mac_id = ?"
      )
      .get(macId)?.name;
  const now = (): string => new Date().toISOString();
  return {
    add(name: string, macId: string, accountUri: string, at = now()): void {
      db.query(
        "INSERT INTO names (name, mac_id, account_uri, created_at) VALUES (?, ?, ?, ?)"
      ).run(name, macId, accountUri, at);
    },
    byMac: (macId: string): NameRow | null =>
      db
        .query<NameRow, [string]>("SELECT * FROM names WHERE mac_id = ?")
        .get(macId),
    byName,
    aliasOf,
    addAlias(name: string, macId: string, at: string) {
      db.query("INSERT INTO aliases VALUES (?, ?, ?)").run(name, macId, at);
    },
    countCreatedSince: (since: string): number =>
      db
        .query<{ n: number }, [string, string]>(
          "SELECT (SELECT COUNT(*) FROM names WHERE created_at >= ?) + (SELECT COUNT(*) FROM aliases WHERE created_at >= ?) AS n"
        )
        .get(since, since)?.n ?? 0,
    isSignupsPaused: (): boolean =>
      db.query("SELECT 1 FROM signups_paused").all().length > 0,
    /** The Mac a visitor's host reaches: a live name, or a live name's own domain. */
    macOfHost(name: string | null, host: string): string | null {
      if (name !== null && name !== "") {
        const row: NameRow | undefined = byName(name);
        if (row === undefined) {
          return null;
        }
        return row.retired_at !== null && row.retired_at !== ""
          ? null
          : row.mac_id;
      }
      const row: NameRow | undefined =
        db
          .query<NameRow, [string]>(
            "SELECT * FROM names WHERE own_domain = ? AND retired_at IS NULL"
          )
          .get(host) ?? undefined;
      if (row === undefined) {
        return null;
      }
      return row.retired_at !== null && row.retired_at !== ""
        ? null
        : row.mac_id;
    },
    retire(name: string): string[] {
      const row = byName(name);
      if (!row) {
        return [];
      }
      db.query(
        "UPDATE names SET retired_at = COALESCE(retired_at, ?), own_domain = NULL WHERE name = ?"
      ).run(now(), row.name);
      const alias = aliasOf(row.mac_id);
      return alias !== undefined && alias !== ""
        ? [row.name, alias]
        : [row.name];
    },
    setAccount(macId: string, accountUri: string): void {
      db.query("UPDATE names SET account_uri = ? WHERE mac_id = ?").run(
        accountUri,
        macId
      );
    },
    setSignupsPaused(isPaused: boolean): void {
      db.transaction(() => {
        db.run("DELETE FROM signups_paused");
        if (isPaused) {
          db.query("INSERT INTO signups_paused (since) VALUES (?)").run(now());
        }
      })();
    },
    bumpTransferEpoch(macId: string): number | null {
      const row = db
        .query<NameRow, [string]>(
          "SELECT * FROM names WHERE mac_id = ? AND retired_at IS NULL"
        )
        .get(macId);
      if (!row) {
        return null;
      }
      const next = row.transfer_epoch + 1;
      db.query("UPDATE names SET transfer_epoch = ? WHERE name = ?").run(
        next,
        row.name
      );
      return next;
    },
    hasTransferNonce(nonce: string, nowMs: number): boolean {
      db.query("DELETE FROM transfer_nonces WHERE expires_at <= ?").run(nowMs);
      return (
        db
          .query<{ nonce: string }, [string]>(
            "SELECT nonce FROM transfer_nonces WHERE nonce = ?"
          )
          .get(nonce) !== null
      );
    },
    transferName(args: {
      accountUri: string;
      expectedEpoch: number;
      name: string;
      newMacId: string;
      nonce: string;
      nonceExpiresAt: number;
      nowMs: number;
      fromMacId: string;
    }): TransferOutcome {
      return db.transaction((): TransferOutcome => {
        db.query("DELETE FROM transfer_nonces WHERE expires_at <= ?").run(
          args.nowMs
        );
        const used = db
          .query<{ nonce: string }, [string]>(
            "SELECT nonce FROM transfer_nonces WHERE nonce = ?"
          )
          .get(args.nonce);
        if (used !== null) {
          return "replayed";
        }
        const row = byName(args.name);
        if (!row || row.mac_id !== args.fromMacId) {
          return "not_found";
        }
        if (row.retired_at !== null && row.retired_at !== "") {
          return "retired";
        }
        if (row.transfer_epoch !== args.expectedEpoch) {
          return "epoch_mismatch";
        }
        if (args.newMacId !== args.fromMacId) {
          const displaced = db
            .query<NameRow, [string]>("SELECT * FROM names WHERE mac_id = ?")
            .get(args.newMacId);
          if (displaced && displaced.name !== row.name) {
            const tombstone = `transferred:${displaced.name}:${args.nowMs}`;
            const displacedAlias = db
              .query<{ created_at: string; name: string }, [string]>(
                "SELECT name, created_at FROM aliases WHERE mac_id = ?"
              )
              .get(args.newMacId);
            if (displacedAlias) {
              db.query("DELETE FROM aliases WHERE mac_id = ?").run(
                args.newMacId
              );
            }
            db.query(
              "UPDATE names SET mac_id = ?, retired_at = COALESCE(retired_at, ?), own_domain = NULL WHERE name = ?"
            ).run(tombstone, now(), displaced.name);
            if (displacedAlias) {
              db.query(
                "INSERT INTO aliases (name, mac_id, created_at) VALUES (?, ?, ?)"
              ).run(displacedAlias.name, tombstone, displacedAlias.created_at);
            }
          }
        }
        const sourceAlias = db
          .query<{ created_at: string; name: string }, [string]>(
            "SELECT name, created_at FROM aliases WHERE mac_id = ?"
          )
          .get(args.fromMacId);
        if (sourceAlias) {
          db.query("DELETE FROM aliases WHERE mac_id = ?").run(args.fromMacId);
        }
        db.query(
          "UPDATE names SET mac_id = ?, account_uri = ?, transfer_epoch = transfer_epoch + 1 WHERE name = ?"
        ).run(args.newMacId, args.accountUri, row.name);
        if (sourceAlias) {
          db.query(
            "INSERT INTO aliases (name, mac_id, created_at) VALUES (?, ?, ?)"
          ).run(sourceAlias.name, args.newMacId, sourceAlias.created_at);
        }
        db.query(
          "INSERT INTO transfer_nonces (nonce, expires_at) VALUES (?, ?)"
        ).run(args.nonce, args.nonceExpiresAt);
        return "ok";
      })();
    },
    setOwnDomain(macId: string, domain: string | null): void {
      db.query("UPDATE names SET own_domain = ? WHERE mac_id = ?").run(
        domain,
        macId
      );
    },
  };
}
