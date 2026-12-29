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

    /// Every pendant with pages here, one replaced since included.
    public func devices() throws -> [String] {
        try db.query(Self.eachDevice) { $0.text(0) }
    }

    /// Jumps from one pendant to the next in the primary key. Every upload pass asks, and `DISTINCT` reads every receipt.
    static let eachDevice = """
        WITH RECURSIVE each(id) AS (
            SELECT MIN(device_id) FROM receipts
            UNION ALL
            SELECT (SELECT MIN(device_id) FROM receipts WHERE device_id > each.id) FROM each WHERE each.id IS NOT NULL
        )
        SELECT id FROM each WHERE id IS NOT NULL
        """

    /// The pages still here that may have been captured in `range`: nothing arrives before it is captured, and a page that
    /// arrived long after the range counts only when the pendant's clock says so to the hour, or says nothing.
    // ponytail: walks the receipts, only while a stricter choice was ever made; an index on the time if it shows.
    public func pagesHeld(deviceID: String, maybeCapturedIn range: ClosedRange<CaptureInstant>) throws -> [HeldPage] {
        let hour: Int64 = 3_600_000
        let (latest, isPast) = range.upperBound.millis.addingReportingOverflow(hour)
        return try db.query(
            """
            SELECT page_index, pack_id, device_time_ms, received_at FROM receipts
            WHERE device_id = ?1 AND released = 0 AND received_at >= ?2 AND (received_at <= ?3
                OR device_time_ms BETWEEN ?4 AND ?5 OR device_time_ms <= \(ClockModel.earliestPlausibleMillis))
            ORDER BY page_index
            """,
            [
                .text(deviceID), .real(range.lowerBound.date.timeIntervalSince1970),
                .real(range.upperBound.date.timeIntervalSince1970 + 2 * 86_400), .int(range.lowerBound.millis - hour),
                .int(isPast ? .max : latest),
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

    /// Lets go of `pages`: their bytes are overwritten in their packs, and a sealed pack with none left is deleted. One of
    /// `anchors` (the pages that time those after them, `ClockModel.load`, in order) stays until the next anchor, with no
    /// page left between. The mark comes before the erasing, so a crash between the two leaves bytes the next call erases.
    public func release(deviceID: String, pages: [UInt64], anchors: [UInt64] = []) throws {
        let next = Dictionary(uniqueKeysWithValues: zip(anchors, anchors.dropFirst()))
        let isAnchor = Set(anchors)
        try db.transaction {
            for page in pages {
                let key = try Self.values(PageKey(deviceID: deviceID, index: page))
                if isAnchor.contains(page) {
                    guard let end = next[page] else { continue }
                    let between = try db.query(
                        """
                        SELECT 1 FROM receipts WHERE device_id = ?1 AND page_index > ?2 AND page_index < ?3
                        AND released = 0 LIMIT 1
                        """, key + [.int(Int64(end))]
                    ) { _ in true }
                    guard between.isEmpty else { continue }
                }
                try db.run(
                    "UPDATE receipts SET released = 1 WHERE device_id = ?1 AND page_index = ?2 AND released = 0", key)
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
