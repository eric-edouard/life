import Foundation
@testable import Library
import SourceStore
import Synchronization
import Testing
import Timeline

private let base: Int64 = 1_790_000_000_000

private func at(_ seconds: Int64) -> CaptureInstant { CaptureInstant(millis: base + seconds * 1000) }

private func iso(_ seconds: Int64) -> String { at(seconds).date.formatted(.iso8601) }

private func id(_ n: Int) -> String { String(format: "00000000-0000-4000-8000-%012d", n) }

private func temporaryDirectory() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "library-\(UUID().uuidString)")
}

private func conversation(
    _ n: Int, _ start: Int64, _ end: Int64, kind: String = "conversation", title: String? = nil,
    retiredInto: Int? = nil
) -> String {
    let retired = retiredInto.map { #"{"successorId":"\#(id($0))"}"# } ?? "null"
    let title = title.map { "\"\($0)\"" } ?? "null"
    return #"""
        {"id":"\#(id(n))","startAt":"\#(iso(start))","endAt":"\#(iso(end))","kind":"\#(kind)","title":\#(title),
         "ownerTitle":null,"tldr":null,"place":null,"waiting":null,"retired":\#(retired),"state":"closed"}
        """#
}

private func page(_ cursor: Int, _ arrays: [String: [String]]) -> Data {
    let body = arrays.map { "\"\($0.key)\":[\($0.value.joined(separator: ","))]" }.joined(separator: ",")
    return Data(#"{"cursor":"\#(cursor)","more":false,\#(body)}"#.utf8)
}

@Test func futureSchemaFailsClosed() throws {
    let directory = temporaryDirectory()
    _ = try LibraryStore(directory: directory)
    try SQLite(path: directory.appending(path: "library.sqlite").path).execute("PRAGMA user_version = 99")
    #expect(throws: LibraryStoreError.unknownSchemaVersion(99)) { try LibraryStore(directory: directory) }
}

@Test func anImportedRecordingsAudioMovesToItsOwnTableOnce() async throws {
    let directory = temporaryDirectory()
    // A library as the old app left it: every migration before the rebuild's.
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let db = try SQLite(path: directory.appending(path: "library.sqlite").path)
    let before = try #require(LibraryStore.migrations.firstIndex { $0.contains("CREATE TABLE feed_rows") })
    for sql in LibraryStore.migrations.prefix(before) { try db.execute(sql) }
    try db.execute("PRAGMA user_version = \(before)")
    let audio = ImportedAudio(recordingID: "r1", file: "r1.m4a", runs: [], captureTimeVerified: true)
    let id = ConversationID(anchor: at(0))
    try db.run(
        "INSERT INTO conversations (id, start_ms, end_ms, json) VALUES (?1, ?2, ?3, ?4)",
        [
            .int(id.anchor.millis), .int(at(0).millis), .int(at(60).millis),
            .blob(try JSONEncoder().encode(["imported": audio])),
        ])
    let library = try LibraryStore(directory: directory)
    #expect(try await library.importedAudio(of: id.serverID) == audio)
    #expect(try await library.importedAudio(of: UUID()) == nil)
    // The old pipeline's tables went once the cutover was done.
    let old = "SELECT name FROM sqlite_master WHERE name IN ('conversations', 'retired', 'owner_edits', 'vocabulary')"
    #expect(try db.query(old) { $0.text(0) }.isEmpty)
}

@Test func bookmarksLeaveTheLibraryOnce() async throws {
    let directory = temporaryDirectory()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let db = try SQLite(path: directory.appending(path: "library.sqlite").path)
    let before = try #require(LibraryStore.migrations.firstIndex { $0.contains("DROP TABLE bookmarks") })
    for sql in LibraryStore.migrations.prefix(before) { try db.execute(sql) }
    try db.execute("PRAGMA user_version = \(before)")
    try db.execute(
        #"""
        INSERT INTO feed_rows (kind, key, json) VALUES ('bookmarks', 'app:1', '{}'), ('chapters', 'c', '{}');
        INSERT INTO outbox (id, intent, created_ms) VALUES
            ('a', '{"bookmark":{"id":"app:1"}}', 0), ('b', '{"deleteBookmark":{"id":"app:1"}}', 0),
            ('c', '{"title":{"title":"Kept"}}', 0);
        """#)
    _ = try LibraryStore(directory: directory)
    #expect(try db.query("SELECT kind FROM feed_rows") { $0.text(0) } == ["chapters"])
    #expect(try db.query("SELECT id FROM outbox") { $0.text(0) } == ["c"])
    #expect(try db.query("SELECT name FROM sqlite_master WHERE name = 'bookmarks'") { $0.text(0) }.isEmpty)
}

@Test func theFeedsSearchIndexLeavesTheLibrary() throws {
    let directory = temporaryDirectory()
    _ = try LibraryStore(directory: directory)
    let db = try SQLite(path: directory.appending(path: "library.sqlite").path)
    let gone = "SELECT name FROM sqlite_master WHERE name IN ('feed_text', 'feed_rows_conversation')"
    #expect(try db.query(gone) { $0.text(0) }.isEmpty)
}

@Test func aWaitingReleaseLeavesTheOutbox() async throws {
    let directory = temporaryDirectory()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let db = try SQLite(path: directory.appending(path: "library.sqlite").path)
    let before = try #require(LibraryStore.migrations.firstIndex { $0.contains("releaseHeld") })
    for sql in LibraryStore.migrations.prefix(before) { try db.execute(sql) }
    try db.execute("PRAGMA user_version = \(before)")
    try db.execute(
        #"""
        INSERT INTO outbox (id, intent, created_ms) VALUES
            ('a', '{"releaseHeld":{"through":0}}', 0), ('c', '{"title":{"title":"Kept"}}', 0);
        """#)
    _ = try LibraryStore(directory: directory)
    #expect(try db.query("SELECT id FROM outbox") { $0.text(0) } == ["c"])
}

@Test func aRowThatDoesntDecodeIsLeftOutAndReported() async throws {
    let reported = Mutex<[String]>([])
    let library = try LibraryStore(directory: temporaryDirectory()) { error in
        reported.withLock { $0.append("\(error)") }
    }
    let broken = #"{"id":"\#(id(2))","startAt":"\#(iso(100))","endAt":"\#(iso(160))","kind":7}"#
    try await library.apply(feed: page(1, ["conversations": [conversation(1, 0, 60), broken]])) { _ in }
    #expect(try await library.conversations(before: nil, limit: 10).map(\.id.uuidString) == [id(1).uppercased()])
    #expect(reported.withLock { $0.count } == 1)
    #expect(reported.withLock { $0.first?.hasPrefix("conversations \(id(2))") } == true)
}

@Test func theListShowsLiveConversationsNewestFirst() async throws {
    let library = try LibraryStore(directory: temporaryDirectory())
    try await library.apply(
        feed: page(
            1,
            [
                "conversations": [
                    conversation(1, 0, 60, title: "Plumber"), conversation(2, 100, 160, retiredInto: 1),
                    conversation(3, 200, 260, kind: "silent"), conversation(4, 300, 360),
                    conversation(5, 400, 460, kind: "dictation"),
                ]
            ]), withdrawn: { _ in })
    let listed = try await library.conversations(before: nil, limit: 10).map(\.id.uuidString)
    #expect(listed == [id(4), id(1)].map { $0.uppercased() }, "retired, silent and dictation aren't listed")
    #expect(try await library.conversations(before: at(300), limit: 10).map(\.title) == ["Plumber"])
}

@Test func uploadsLeaveOutTheFeedsQuietRangesAndThisPhonesPlaybackWhichGrowsInPlace() async throws {
    let store = try LibraryStore(directory: temporaryDirectory())
    let dictation = #"{"id":"\#(id(7))","startedAt":"\#(iso(0))","endedAt":"\#(iso(5))"}"#
    try await store.apply(feed: page(1, ["quietRanges": [dictation]])) { _ in }
    // Stored as it plays, then closed a little shorter than the last guess: one range, the latest end.
    try await store.setQuiet(.playback, at(10)..<at(40))
    try await store.setQuiet(.playback, at(10)..<at(70))
    try await store.setQuiet(.playback, at(10)..<at(55))
    #expect(try await store.quietRanges(in: at(0)..<at(100)) == [at(0)..<at(5), at(10)..<at(55)])
}

@Test func aDictationOnThisPhoneIsLeftOutBesideAPlaybackOfTheSameBoundsAndShrinksAtItsEnd() async throws {
    let store = try LibraryStore(directory: temporaryDirectory())
    // Stored with its cap before the mic opens, then its real end at Stop.
    try await store.setQuiet(.dictation, at(20)..<at(620))
    try await store.setQuiet(.playback, at(20)..<at(620))
    try await store.setQuiet(.dictation, at(20)..<at(32))
    #expect(try await store.quietRanges(in: at(0)..<at(1000)) == [at(20)..<at(32), at(20)..<at(620)])
}

@Test func locationHistoryIsSentOnceAndADepartureAgain() async throws {
    let store = try LibraryStore(directory: temporaryDirectory())
    let fix = PlaceObservation(at: at(0), latitude: 21.0, longitude: 105.8, accuracyMeters: 10)
    let arrived = LocationVisit(arrival: at(60), departure: nil, latitude: 21.0, longitude: 105.8, accuracyMeters: 30)
    try await store.record(fix)
    try await store.record(arrived)
    try await store.record(arrived)  // reported twice: still one row

    let first = try await store.unsentLocations(limit: 10)
    #expect(first.fixes == [fix] && first.visits == [arrived])
    var departed = arrived
    departed.departure = at(600)
    try await store.record(departed)  // while the first batch was on its way
    try await store.markSent(fixes: first.fixes, visits: first.visits)

    let second = try await store.unsentLocations(limit: 10)
    #expect(second.fixes.isEmpty && second.visits == [departed])
}
