import { Database } from "bun:sqlite";

// The relay's one store: which Mac each name and own domain belongs to. Routes only, never a key, never an IP address
// (the weekly new-name cap reads `created_at` here; per-Mac ask limits live in memory). A name belongs to its Mac id for good: it is never given out again, even retired.

export interface NameRow {
  account_uri: string;
  created_at: string;
  last_seen: string;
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
    last_seen TEXT NOT NULL,
    own_domain TEXT UNIQUE,
    retired_at TEXT
  )`);
  const now = () => new Date().toISOString();
  return {
    add(name: string, macId: string, accountUri: string, at = now()) {
      db.query(
        "INSERT INTO names (name, mac_id, account_uri, created_at, last_seen) VALUES (?, ?, ?, ?, ?)"
      ).run(name, macId, accountUri, at, at);
    },
    byMac: (macId: string) =>
      db
        .query<NameRow, [string]>("SELECT * FROM names WHERE mac_id = ?")
        .get(macId),
    byName: (name: string) =>
      db
        .query<NameRow, [string]>("SELECT * FROM names WHERE name = ?")
        .get(name),
    countCreatedSince: (since: string) =>
      db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM names WHERE created_at >= ?"
        )
        .get(since)?.n ?? 0,
    /** The Mac a visitor's host reaches: a live name, or a live name's own domain. */
    macOfHost(name: string | null, host: string): string | null {
      const row = name
        ? db
            .query<NameRow, [string]>(
              "SELECT * FROM names WHERE name = ? AND retired_at IS NULL"
            )
            .get(name)
        : db
            .query<NameRow, [string]>(
              "SELECT * FROM names WHERE own_domain = ? AND retired_at IS NULL"
            )
            .get(host);
      return row?.mac_id ?? null;
    },
    retire(name: string) {
      db.query(
        "UPDATE names SET retired_at = ?, own_domain = NULL WHERE name = ?"
      ).run(now(), name);
    },
    seen(macId: string) {
      db.query("UPDATE names SET last_seen = ? WHERE mac_id = ?").run(
        now(),
        macId
      );
    },
    setAccount(macId: string, accountUri: string) {
      db.query("UPDATE names SET account_uri = ? WHERE mac_id = ?").run(
        accountUri,
        macId
      );
    },
    setOwnDomain(macId: string, domain: string | null) {
      db.query("UPDATE names SET own_domain = ? WHERE mac_id = ?").run(
        domain,
        macId
      );
    },
  };
}
