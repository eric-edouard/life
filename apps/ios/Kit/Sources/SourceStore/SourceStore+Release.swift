import Foundation
import Timeline

/// Letting go of raw audio the owner chose not to keep whole (docs/voice/formats.md, "Raw audio he doesn't keep"). Only pages the
/// caller names go, and only their bytes: the receipt stays with its hash, so the ACK run reads as before and a page the
/// Pendant sends again is a known one.
extension SourceStore {
    /// A stored page as `release` chooses among them.
    public struct HeldPage: Sendable, Equatable {
        public var index: UInt64
        public var pack: Int64
        public var deviceTimeMillis: Int64
        public var receivedAt: Date
    }

    /// The pages still here that say they were captured in `range`, or give no plausible time and arrived since it began.
    // ponytail: walks the receipts, only while a stricter choice was ever made; an index on the time if it shows.
    public func pagesHeld(deviceID: String, capturedIn range: ClosedRange<CaptureInstant>) throws -> [HeldPage] {
        try db.query(
            """
            SELECT page_index, pack_id, device_time_ms, received_at FROM receipts
            WHERE device_id = ?1 AND released = 0 AND (device_time_ms BETWEEN ?2 AND ?3
                OR (device_time_ms <= \(ClockModel.earliestPlausibleMillis) AND received_at >= ?4))
            ORDER BY page_index
            """,
            [
                .text(deviceID), .int(range.lowerBound.millis), .int(range.upperBound.millis),
                .real(range.lowerBound.date.timeIntervalSince1970),
            ]
        ) {
            HeldPage(
                index: UInt64($0.int(0)), pack: $0.int(1), deviceTimeMillis: $0.int(2),
                receivedAt: Date(timeIntervalSince1970: $0.real(3)))
        }
    }

    /// The pages the phone let go of, by index.
    public func releasedPages(deviceID: String) throws -> IndexSet {
        var pages = IndexSet()
        for index in try db.query(
            "SELECT page_index FROM receipts WHERE device_id = ?1 AND released > 0", [.text(deviceID)],
            row: { $0.int(0) })
        {
            pages.insert(Int(index))
        }
        return pages
    }

    private func isReleased(pack: Int64) throws -> Bool {
        try db.query(
            """
            SELECT EXISTS (SELECT 1 FROM receipts WHERE pack_id = ?1)
                AND NOT EXISTS (SELECT 1 FROM receipts WHERE pack_id = ?1 AND released = 0)
            """, [.int(pack)]
        ) { $0.int(0) != 0 }.first ?? false
    }

    /// Lets go of `pages`: their bytes are overwritten in their packs, and a sealed pack with none left is deleted. A page a
    /// clock sync starts on times the pages after it (`ClockModel.load`), so it stays until the next sync's, with none
    /// between. The mark comes before the erasing, so a crash between the two leaves bytes the next call erases.
    public func release(deviceID: String, pages: [UInt64]) throws {
        try db.transaction {
            for page in pages {
                try db.run(
                    """
                    UPDATE receipts SET released = 1 WHERE device_id = ?1 AND page_index = ?2 AND released = 0
                    AND NOT EXISTS (
                        SELECT 1 FROM clock_syncs s WHERE s.device_id = ?1 AND s.first_page_index = ?2 AND (
                            NOT EXISTS (SELECT 1 FROM clock_syncs n WHERE n.device_id = ?1 AND n.first_page_index > ?2)
                            OR EXISTS (
                                SELECT 1 FROM receipts r WHERE r.device_id = ?1 AND r.released = 0
                                AND r.page_index > ?2 AND r.page_index < (
                                    SELECT MIN(first_page_index) FROM clock_syncs n
                                    WHERE n.device_id = ?1 AND n.first_page_index > ?2))))
                    """, try Self.values(PageKey(deviceID: deviceID, index: page)))
            }
        }
        try eraseReleased()
    }

    /// Clears the raw bytes kept as evidence of damage recorded in `range`: the record stays.
    public func clearEvidence(recordedIn range: ClosedRange<CaptureInstant>) throws {
        try Self.clearEvidence(in: db, recordedIn: range)
    }

    /// The same in a copy of the database, before it leaves the phone.
    public static func clearEvidence(in db: SQLite, recordedIn range: ClosedRange<CaptureInstant>) throws {
        // Overwritten, not only unlinked.
        try db.execute("PRAGMA secure_delete = ON")
        for table in ["incidents", "gaps"] {
            try db.run(
                "UPDATE \(table) SET evidence = x'' WHERE recorded_at BETWEEN ?1 AND ?2 AND LENGTH(evidence) > 0",
                [
                    .real(range.lowerBound.date.timeIntervalSince1970),
                    .real(range.upperBound.date.timeIntervalSince1970),
                ])
        }
    }

    private func eraseReleased() throws {
        let due = try db.query(
            "SELECT pack_id, pack_offset, length FROM receipts WHERE released = 1 ORDER BY pack_id, pack_offset"
        ) { (pack: $0.int(0), offset: UInt64($0.int(1)), length: Int($0.int(2))) }
        for (pack, pages) in Dictionary(grouping: due, by: \.pack).sorted(by: { $0.key < $1.key }) {
            let url = packURL(pack)
            if FileManager.default.fileExists(atPath: url.path) {
                if pack != current?.id, try isReleased(pack: pack) {
                    try FileManager.default.removeItem(at: url)
                } else {
                    let handle = try FileHandle(forUpdating: url)
                    for page in pages {
                        try handle.seek(toOffset: page.offset)
                        try handle.write(contentsOf: Data(count: page.length))
                    }
                    if flushes { try Self.fullSync(handle.fileDescriptor) }
                    try handle.close()
                }
            }
            try db.run("UPDATE receipts SET released = 2 WHERE pack_id = ?1 AND released = 1", [.int(pack)])
        }
    }
}
