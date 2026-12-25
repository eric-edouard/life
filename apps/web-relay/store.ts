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
}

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
    retired_at TEXT
  )`);
  const columns = db
    .query<{ name: string }, []>("PRAGMA table_info(names)")
    .all();
  if (columns.some((c) => c.name === "last_seen")) {
    db.run("ALTER TABLE names DROP COLUMN last_seen");
  }
  // A row here pauses every new sign-up (the kill switch, admin.ts); the previous image ignores the table.
  db.run("CREATE TABLE IF NOT EXISTS signups_paused (since TEXT NOT NULL)");
  db.run(`CREATE TABLE IF NOT EXISTS aliases (
    name TEXT PRIMARY KEY, mac_id TEXT NOT NULL UNIQUE REFERENCES names(mac_id), created_at TEXT NOT NULL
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
    setOwnDomain(macId: string, domain: string | null): void {
      db.query("UPDATE names SET own_domain = ? WHERE mac_id = ?").run(
        domain,
        macId
      );
    },
  };
}
