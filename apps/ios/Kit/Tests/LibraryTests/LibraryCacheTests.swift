import Foundation
@testable import Library
import SourceStore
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
    _ = try LibraryStore(directory: directory)
    let moved = try db.query("SELECT id, json FROM imported_audio") {
        ($0.int(0), try JSONDecoder().decode(ImportedAudio.self, from: $0.blob(1)))
    }
    #expect(moved.count == 1 && moved[0].0 == id.anchor.millis && moved[0].1 == audio)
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
        INSERT INTO feed_rows (kind, key, json) VALUES ('bookmarks', 'app:1', '{}'), ('conversations', 'c', '{}');
        INSERT INTO outbox (id, intent, created_ms) VALUES
            ('a', '{"bookmark":{"id":"app:1"}}', 0), ('b', '{"deleteBookmark":{"id":"app:1"}}', 0),
            ('c', '{"title":{"title":"Kept"}}', 0);
        """#)
    _ = try LibraryStore(directory: directory)
    #expect(try db.query("SELECT kind FROM feed_rows") { $0.text(0) } == ["conversations"])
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

@Test func theCountListsLiveConversationsOnly() async throws {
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
    #expect(try await library.listedConversationCount() == 2, "retired, silent and dictation aren't listed")
}

@Test func theFeedsWordsAreNotKeptAndOldOnesGoOnce() async throws {
    let directory = temporaryDirectory()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let db = try SQLite(path: directory.appending(path: "library.sqlite").path)
    let before = try #require(
        LibraryStore.migrations.firstIndex { $0.contains("NOT IN ('conversations', 'quietRanges')") })
    for sql in LibraryStore.migrations.prefix(before) { try db.execute(sql) }
    try db.execute("PRAGMA user_version = \(before)")
    try db.execute(
        """
        INSERT INTO feed_rows (kind, key, json) VALUES ('turns', 'j|0', '{}'), ('chapters', 'c', '{}'),
            ('people', 'p', '{}'), ('edits', 'e', '{}'), ('conversations', 'k', '{}'), ('quietRanges', 'q', '{}');
        """)
    let library = try LibraryStore(directory: directory)
    let kinds = "SELECT kind FROM feed_rows ORDER BY kind"
    #expect(try db.query(kinds) { $0.text(0) } == ["conversations", "quietRanges"])

    let turn = #"{"jobId":"j","turnIndex":1,"conversationId":"k","text":"hello"}"#
    let chapter = #"{"id":"c2","conversationId":"k","title":"Lunch"}"#
    let words = page(2, ["turns": [turn], "chapters": [chapter], "people": [#"{"id":"p2"}"#]])
    try await library.apply(feed: words) { _ in }
    #expect(try db.query(kinds) { $0.text(0) } == ["conversations", "quietRanges"], "a new page's words aren't kept")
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

@Test func migrationDropsLegacyDictationQuietRangesAndOutboxWhileKeepingPlayback() async throws {
    let dir = temporaryDirectory()
    let dbPath = dir.appending(path: "library.sqlite").path
    let playbackSpan = at(10)..<at(20)
    let keepOutboxID = UUID().uuidString
    do {
        let store = try LibraryStore(directory: dir, flushes: false)
        try await store.setQuiet(.playback, playbackSpan)
        let feedPlayback = #"{"id":"p1","startedAt":"\#(iso(40))","endedAt":"\#(iso(45))","isPhoneDictation":false}"#
        let feedDictation = #"{"id":"d1","startedAt":"\#(iso(50))","endedAt":"\#(iso(55))","isPhoneDictation":true}"#
        try await store.apply(feed: page(1, ["quietRanges": [feedPlayback, feedDictation]])) { _ in }
    }
    do {
        let raw = try SQLite(path: dbPath)
        try raw.run(
            "INSERT INTO quiet_ranges (source, start_ms, end_ms, open) VALUES ('dictation', ?1, ?2, 1)",
            [.int(at(30).millis), .int(at(630).millis)])
        try raw.run(
            "INSERT INTO outbox (id, intent, created_ms) VALUES (?1, ?2, ?3)",
            [
                .text(UUID().uuidString),
                .blob(Data(#"{"dictationQuiet":{"from":0,"to":1}}"#.utf8)),
                .int(at(0).millis),
            ])
        try raw.run(
            "INSERT INTO outbox (id, intent, created_ms) VALUES (?1, ?2, ?3)",
            [
                .text(keepOutboxID),
                .blob(Data(#"{"playbackQuiet":{"from":0,"to":1}}"#.utf8)),
                .int(at(1).millis),
            ])
        let version = try raw.userVersion()
        try raw.execute("PRAGMA user_version = \(version - 1)")
    }

    let migrated = try LibraryStore(directory: dir, flushes: false)
    #expect(try await migrated.quietRanges(in: at(0)..<at(1000)) == [playbackSpan, at(40)..<at(45)])
    let checkDB = try SQLite(path: dbPath)
    let remainingOutbox = try checkDB.query("SELECT id FROM outbox") { $0.text(0) }
    #expect(remainingOutbox == [keepOutboxID])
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
