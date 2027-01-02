import Wire
import CaptureTypes
import CryptoKit
import Foundation
import Timeline

extension SourceStore {
    // MARK: Internals

    func readPages(_ clause: String, _ values: [SQLValue]) throws -> [StoredPage] {
        let receipts = try db.query(
            "SELECT device_id, page_index, session, device_time_ms, received_at, pack_id, pack_offset, length, sha256, seq "
                + "FROM receipts WHERE released = 0 AND " + clause,
            values
        ) { row in
            (
                page: StoredPage(
                    key: PageKey(deviceID: row.text(0), index: UInt64(row.int(1))), seq: row.int(9),
                    session: row.int(2),
                    deviceTimeMillis: row.int(3), receivedAt: Date(timeIntervalSince1970: row.real(4)),
                    payload: Data()),
                pack: row.int(5), offset: UInt64(row.int(6)), length: Int(row.int(7)), sha256: row.blob(8)
            )
        }
        // One open per pack in the batch, not one per page.
        var handles: [Int64: FileHandle] = [:]
        defer {
            for handle in handles.values {
                do {
                    try handle.close()
                } catch {
                    // Read-only pack handle: a close error leaves nothing dirty.
                }
            }
        }
        return try receipts.map { receipt in
            var page = receipt.page
            let handle = try handles[receipt.pack] ?? FileHandle(forReadingFrom: packURL(receipt.pack))
            handles[receipt.pack] = handle
            page.payload = try read(handle, offset: receipt.offset, length: receipt.length)
            guard Data(SHA256.hash(data: page.payload)) == receipt.sha256 else {
                try recordIncident(.checksumMismatch, try Self.values(page.key), detail: "pack \(receipt.pack)")
                throw SourceStoreError.checksumMismatch(page.key)
            }
            return page
        }
    }

    func latestLife(_ deviceID: String) throws -> (number: Int64, evidence: String?)? {
        try db.query(
            "SELECT life, evidence FROM flash_lives WHERE device_id = ?1 ORDER BY life DESC LIMIT 1", [.text(deviceID)]
        ) { ($0.int(0), $0.isNull(1) ? nil : $0.text(1)) }.first
    }

    func latestLife(_ deviceID: String, evidence: String) throws -> (number: Int64, evidence: String?)? {
        try db.query(
            "SELECT life, evidence FROM flash_lives WHERE device_id = ?1 AND evidence = ?2 ORDER BY life DESC LIMIT 1",
            [.text(deviceID), .text(evidence)]
        ) { ($0.int(0), $0.isNull(1) ? nil : $0.text(1)) }.first
    }

    func startLife(_ deviceID: String, number: Int64, evidence: String?, reason: String) throws -> FlashLife {
        try db.run(
            "INSERT INTO flash_lives (device_id, life, evidence, reason, started_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            [
                .text(deviceID), .int(number), evidence.map(SQLValue.text) ?? .null, .text(reason),
                .real(Date.now.timeIntervalSince1970),
            ])
        return FlashLife(number: number)
    }

    struct Receipt {
        var session: Int64
        var time: Int64
        var sha256: Data
        var pack: Int64
        var offset: UInt64
        var length: Int
        var isReleased: Bool
    }

    func receipt(_ key: [SQLValue]) throws -> Receipt? {
        try db.query(
            """
            SELECT session, device_time_ms, sha256, pack_id, pack_offset, length, released FROM receipts
            WHERE device_id = ?1 AND page_index = ?2
            """, key
        ) {
            Receipt(
                session: $0.int(0), time: $0.int(1), sha256: $0.blob(2), pack: $0.int(3), offset: UInt64($0.int(4)),
                length: Int($0.int(5)), isReleased: $0.int(6) != 0)
        }.first
    }

    /// Whether the stored bytes still match the receipt's hash.
    func verifies(_ receipt: Receipt) throws -> Bool {
        let bytes = try read(pack: receipt.pack, offset: receipt.offset, length: receipt.length)
        return Data(SHA256.hash(data: bytes)) == receipt.sha256
    }

    func insertGap(_ key: [SQLValue], reason: GapReason, evidence: Data) throws {
        let reasonJSON = String(decoding: try JSONEncoder().encode(reason), as: UTF8.self)
        // ponytail: first evidence wins; a later gap report for the same index is dropped.
        try db.run(
            """
            INSERT OR IGNORE INTO gaps (device_id, page_index, reason, evidence, recorded_at)
            VALUES (?1, ?2, ?3, ?4, ?5)
            """,
            key + [.text(reasonJSON), .blob(evidence), .real(Date.now.timeIntervalSince1970)]
        )
    }

    /// `copyOf` keeps the device time and session of the copy in `evidence`, so the owner can make it the stored page.
    func recordIncident(
        _ kind: IncidentKind, _ key: [SQLValue], detail: String, evidence: Data? = nil, copyOf page: RawPage? = nil,
        resolution: IncidentResolution? = nil
    ) throws {
        let now = Date.now.timeIntervalSince1970
        try db.run(
            """
            INSERT INTO incidents (kind, device_id, page_index, detail, evidence, recorded_at, resolution, resolved_at,
                session, device_time_ms)
            VALUES (?3, ?1, ?2, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            """,
            key + [
                .text(kind.rawValue), .text(detail), evidence.map(SQLValue.blob) ?? .null, .real(now),
                resolution.map { .text($0.rawValue) } ?? .null, resolution == nil ? .null : .real(now),
                page.map { .int($0.session) } ?? .null, page.map { .int($0.deviceTimeMillis) } ?? .null,
            ]
        )
    }

    func closeIncident(_ id: Int64, as resolution: IncidentResolution) throws {
        try db.run(
            "UPDATE incidents SET resolution = ?2, resolved_at = ?3 WHERE id = ?1",
            [.int(id), .text(resolution.rawValue), .real(Date.now.timeIntervalSince1970)])
    }

    /// Marks every open incident of `kind` at `key` resolved. Returns how many there were.
    func resolveIncidents(_ kind: IncidentKind, _ key: [SQLValue], as resolution: IncidentResolution) throws
        -> Int
    {
        try db.run(
            """
            UPDATE incidents SET resolution = ?4, resolved_at = ?5
            WHERE device_id = ?1 AND page_index = ?2 AND kind = ?3 AND resolved_at IS NULL
            """,
            key + [.text(kind.rawValue), .text(resolution.rawValue), .real(Date.now.timeIntervalSince1970)])
    }

    /// Appends `payload` to a pack, fsyncs it, then runs `commit` with its pack id and offset in one transaction.
    func append(_ payload: Data, commit: (_ pack: Int64, _ offset: UInt64) throws -> Void) throws {
        let pack = try writablePack(for: payload.count)
        try pack.handle.seek(toOffset: pack.size)
        try pack.handle.write(contentsOf: payload)
        if flushes { try Self.fullSync(pack.handle.fileDescriptor) }
        // From here the bytes are never overwritten or cut: a COMMIT can report an error after its WAL frame is
        // durable, so a committed receipt may point at them. If none does, reopening trims them when they are the
        // pack's tail; otherwise they stay as a few dead bytes.
        checkpoint?(.packSynced)
        current?.size += UInt64(payload.count)
        try db.transaction { try commit(pack.id, pack.size) }
        checkpoint?(.receiptCommitted)
        try afterReceiptCommit()
    }

    func read(pack: Int64, offset: UInt64, length: Int) throws -> Data {
        let handle = try FileHandle(forReadingFrom: packURL(pack))
        defer {
            do {
                try handle.close()
            } catch {
                // Read-only pack handle: a close error leaves nothing dirty.
            }
        }
        return try read(handle, offset: offset, length: length)
    }

    func read(_ handle: FileHandle, offset: UInt64, length: Int) throws -> Data {
        try handle.seek(toOffset: offset)
        return try handle.read(upToCount: length) ?? Data()
    }

    private func writablePack(for count: Int) throws -> Pack {
        if let current, current.size == 0 || current.size + UInt64(count) <= Self.packLimit { return current }
        let id = (current?.id ?? 0) + 1
        let fd = open(packURL(id).path, O_RDWR | O_CREAT | O_EXCL, 0o644)
        guard fd >= 0 else { throw SourceStoreError.io(errno: errno) }
        let pack = Pack(id: id, handle: FileHandle(fileDescriptor: fd, closeOnDealloc: true), size: 0)
        if flushes {
            try Self.fullSync(fd)
            try Self.syncDirectory(packsURL)
        }
        current = pack
        return pack
    }

    func packURL(_ id: Int64) -> URL { packsURL.appending(path: "\(id).pack") }

    /// The device's next store order (`StoredPage.seq`), for a receipt write whose `?1` is the device id.
    static let nextSeq = "(SELECT COALESCE(MAX(seq), 0) + 1 FROM receipts WHERE device_id = ?1)"

    static func values(_ key: PageKey) throws -> [SQLValue] {
        guard let index = Int64(exactly: key.index) else { throw SourceStoreError.indexOutOfRange(key.index) }
        return [.text(key.deviceID), .int(index)]
    }

    static func fullSync(_ fd: Int32) throws {
        guard fcntl(fd, F_FULLFSYNC) == 0 else { throw SourceStoreError.io(errno: errno) }
    }

    static func syncDirectory(_ url: URL) throws {
        let fd = open(url.path, O_RDONLY)
        guard fd >= 0 else { throw SourceStoreError.io(errno: errno) }
        defer { close(fd) }
        try fullSync(fd)
    }

    /// Truncates every pack to its last receipted byte and returns the newest one for appending.
    static func recoverPacks(_ ids: [Int64], in packsURL: URL, db: SQLite, flushes: Bool) throws -> Pack? {
        var newest: Pack?
        for id in ids {
            let end =
                try db.query(
                    "SELECT COALESCE(MAX(pack_offset + length), 0) FROM receipts WHERE pack_id = ?1", [.int(id)]
                ) { UInt64($0.int(0)) }.first ?? 0
            let handle = try FileHandle(forUpdating: packsURL.appending(path: "\(id).pack"))
            if try handle.seekToEnd() > end {
                try handle.truncate(atOffset: end)
                if flushes { try fullSync(handle.fileDescriptor) }
            }
            newest = Pack(id: id, handle: handle, size: end)
        }
        return newest
    }

    static func migrate(_ db: SQLite, hasPacks: Bool, flushes: Bool) throws {
        guard try db.userVersion() > 0 || !hasPacks else { throw SourceStoreError.missingDatabase }
        try db.migrate(migrations, tooNew: SourceStoreError.unknownSchemaVersion, flushes: flushes)
    }

    /// Moves a fixed pendant slot (`omi-pendant` / `limitless-pendant`) to its per-device slot once on
    /// upgrade, only when the destination slot is empty so existing per-device data is never clobbered (#4913).
    static func migrateSingleDeviceID(_ db: SQLite, from prior: String, to current: String) throws {
        let tables = [
            "receipts", "gaps", "incidents", "jobs", "clock_syncs", "recording_changes", "flash_lives",
            "battery_readings",
        ]
        try db.transaction {
            for table in tables {
                let hasTarget =
                    try db.query("SELECT 1 FROM \(table) WHERE device_id = ?1 LIMIT 1", [.text(current)]) { _ in 1 }
                    .first != nil
                if hasTarget { return }
            }
            for table in tables {
                try db.run(
                    "UPDATE \(table) SET device_id = ?2 WHERE device_id = ?1", [.text(prior), .text(current)])
            }
        }
    }

    /// Forward-only. Append a new entry for every schema change; never edit a shipped one.
    static let migrations = [
        """
        CREATE TABLE receipts (
            device_id TEXT NOT NULL,
            page_index INTEGER NOT NULL,
            session INTEGER NOT NULL,
            device_time_ms INTEGER NOT NULL,
            pack_id INTEGER NOT NULL,
            pack_offset INTEGER NOT NULL,
            length INTEGER NOT NULL,
            sha256 BLOB NOT NULL,
            received_at REAL NOT NULL,
            PRIMARY KEY (device_id, page_index)
        ) WITHOUT ROWID;
        CREATE INDEX receipts_by_pack ON receipts (pack_id);
        CREATE TABLE gaps (
            device_id TEXT NOT NULL,
            page_index INTEGER NOT NULL,
            reason TEXT NOT NULL,
            evidence BLOB NOT NULL,
            recorded_at REAL NOT NULL,
            PRIMARY KEY (device_id, page_index)
        ) WITHOUT ROWID;
        CREATE TABLE incidents (
            id INTEGER PRIMARY KEY,
            kind TEXT NOT NULL,
            device_id TEXT NOT NULL,
            page_index INTEGER NOT NULL,
            detail TEXT NOT NULL,
            evidence BLOB,
            recorded_at REAL NOT NULL
        );
        CREATE INDEX incidents_by_page ON incidents (device_id, page_index);
        CREATE TABLE jobs (
            id INTEGER PRIMARY KEY,
            device_id TEXT NOT NULL,
            first_index INTEGER NOT NULL,
            last_index INTEGER NOT NULL,
            state TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            not_before REAL NOT NULL,
            last_error TEXT
        );
        CREATE INDEX jobs_by_state ON jobs (state, not_before);
        """,
        """
        CREATE TABLE clock_syncs (
            device_id TEXT NOT NULL,
            first_page_index INTEGER NOT NULL,
            phone_ms INTEGER NOT NULL,
            device_ms_before_set INTEGER,
            PRIMARY KEY (device_id, first_page_index)
        ) WITHOUT ROWID;
        """,
        """
        CREATE TABLE recording_changes (
            device_id TEXT NOT NULL,
            at_ms INTEGER NOT NULL,
            kind TEXT NOT NULL,
            PRIMARY KEY (device_id, at_ms, kind)
        ) WITHOUT ROWID;
        """,
        """
        ALTER TABLE incidents ADD COLUMN resolution TEXT;
        ALTER TABLE incidents ADD COLUMN resolved_at REAL;
        ALTER TABLE incidents ADD COLUMN session INTEGER;
        ALTER TABLE incidents ADD COLUMN device_time_ms INTEGER;
        """,
        """
        CREATE TABLE flash_lives (
            device_id TEXT NOT NULL,
            life INTEGER NOT NULL,
            evidence TEXT,
            reason TEXT NOT NULL,
            started_at REAL NOT NULL,
            PRIMARY KEY (device_id, life)
        ) WITHOUT ROWID;
        """,
        """
        CREATE TABLE battery_readings (
            device_id TEXT NOT NULL,
            at_ms INTEGER NOT NULL,
            percent INTEGER NOT NULL,
            state TEXT NOT NULL,
            PRIMARY KEY (device_id, at_ms)
        ) WITHOUT ROWID;
        """,
        // Store order, so processing reads a page stored below a higher index. Existing receipts in index order.
        """
        ALTER TABLE receipts ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
        UPDATE receipts SET seq = ordered.n
        FROM (
            SELECT device_id, page_index, ROW_NUMBER() OVER (PARTITION BY device_id ORDER BY page_index) AS n
            FROM receipts
        ) AS ordered
        WHERE receipts.device_id = ordered.device_id AND receipts.page_index = ordered.page_index;
        CREATE UNIQUE INDEX receipts_by_seq ON receipts (device_id, seq);
        """,
        // 0: its bytes are in its pack; 1: let go, its bytes still to erase; 2: erased (`SourceStore+Release.swift`).
        "ALTER TABLE receipts ADD COLUMN released INTEGER NOT NULL DEFAULT 0;",
    ]
}
