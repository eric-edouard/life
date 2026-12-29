import CaptureTypes
@testable import AudioPipeline
import Capture
import Foundation
import Library
import PendantProtocol
@testable import ServerAPI
import SourceStore
import Synchronization
import Testing
import Timeline
@testable import Upload

// MARK: Cache and outbox

@Test func theCacheKeepsEachFeedRowUnderItsKeyAndAReEmittedRowReplacesIt() async throws {
    let library = try LibraryStore(
        directory: FileManager.default.temporaryDirectory.appending(path: "cache-\(UUID().uuidString)"), flushes: false)
    let conversation = "00000000-0000-8000-8000-01a139765b01"
    func page(_ cursor: Int, text: String, more: Bool = false) -> Data {
        Data(
            """
            {"cursor":"\(cursor)","more":\(more),
             "conversations":[{"id":"\(conversation)","startAt":"2026-10-14T10:00:00.000Z",
                               "endAt":"2026-10-14T10:05:00.000Z","kind":"conversation","state":"open"}],
             "turns":[{"jobId":"00000000-0000-4000-8000-000000000001","turnIndex":4,"conversationId":"\(conversation)",
                       "startAt":"2026-10-14T10:01:00.000Z","endAt":"2026-10-14T10:01:02.000Z","text":"\(text)",
                       "speaker":{"label":"speaker_0","displayName":"Speaker 1"}}],
             "quietRanges":[{"id":"q1","startedAt":"2026-10-14T10:02:00.000Z","endedAt":"2026-10-14T10:03:00.000Z"}],
             "mac":{"watch":null}}
            """.utf8)
    }
    let applied = try await library.apply(feed: page(10, text: "hello", more: true)) { _ in /* unused */ }
    #expect(applied.cursor == "10" && applied.more)
    #expect(try await library.feed().pulledAt == nil, "a pull counts once its last page is in")
    try await library.apply(feed: page(11, text: "hello there")) { _ in /* unused */ }
    try await library.apply(feed: page(11, text: "hello there")) { _ in /* unused */ }

    #expect(try await library.listedConversationCount() == 1, "a row sent again replaces itself")
    #expect(try await library.feedCursor() == "11")
    #expect(try await library.feed().pulledAt != nil)
    let quiet = CaptureInstant(try Date.ISO8601FormatStyle().parse("2026-10-14T10:02:30Z"))
    #expect(try await library.quietRanges(in: quiet..<quiet.advanced(by: 1)).count == 1, "dictation stays out")
    await #expect(throws: LibraryCacheError.malformedFeed) { try await library.apply(feed: Data("{}".utf8)) { _ in } }
}

@Test func theOutboxReplaysInOrderKeepsARefusalAndSurvivesARestart() async throws {
    let host = "outbox-\(UUID().uuidString).test"
    let directory = FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID().uuidString)")
    var library = try LibraryStore(directory: directory, flushes: false)
    let ids = [UUID(), UUID(), UUID()]
    try await library.enqueue(.playbackQuiet(from: at(1).date, to: at(2).date), id: ids[0])
    try await library.enqueue(.dictationQuiet(from: at(3).date, to: at(4).date), id: ids[1])
    try await library.enqueue(.playbackQuiet(from: at(5).date, to: at(6).date), id: ids[2])
    try await library.enqueue(.playbackQuiet(from: at(7).date, to: at(8).date), id: ids[0])
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures = ["/quiet-ranges": [200, 422, 503]] }
    let client = RebuildServer.client(host)
    await #expect(throws: ServerClient.ClientError.self) { try await Outbox.replay(library, client: client) }

    library = try LibraryStore(directory: directory, flushes: false)
    let left = try await library.outbox()
    #expect(left.map(\.id) == [ids[1], ids[2]])
    #expect(left[0].refused == "no such conversation")
    #expect(left[1].refused == nil)

    try await Outbox.replay(library, client: client)
    #expect(try await library.outbox().map(\.id) == [ids[1]], "the refusal waits for the owner")
    let sent = RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }.map { "\($0.method) \($0.path)" }
    #expect(sent == Array(repeating: "POST /quiet-ranges", count: 4))
}

// MARK: Driver

/// The Pendant's status as a run reads it, received at `seconds`: only the page being written is still on it.
func status(at seconds: Double) -> CaptureStatus {
    var status = CaptureStatus()
    let reading = at(seconds).date
    status.storage = Observed(
        StorageState(oldestPage: 0, newestPage: 0, session: 0, freePages: 0, totalPages: 0), at: reading)
    status.backlog = Observed(Backlog(pages: 0, estimatedDuration: nil), at: reading)
    return status
}

@Test internal func theDriverSendsEditsThenPullsThenUploadsAndOfflineLosesNothing() async throws {
    let host = "driver-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try await fixture.store(5..<20, shift: 100)
    let events = Mutex<[(String, [String: String])]>([])
    let log: AppEvent = { name, fields in events.withLock { $0.append((name, fields)) } }
    let uploader = try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true }, event: log)
    try await fixture.library.enqueue(.playbackQuiet(from: at(1).date, to: at(2).date))
    try await fixture.library.record(PlaceObservation(at: at(100), latitude: 21.0, longitude: 105.8, accuracyMeters: 9))
    // The day's eviction is due only from the second run on, so it shows where it runs.
    let suite = "driver-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defaults.set(Date.now, forKey: "playbackEvictedAt")
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader), event: log, tokenSuite: suite)
    let run = status(at: 400)

    // The edit goes first, never behind uploads. The feed first, so fragments leave out the newest dictation; offline
    // there (a GET tries twice) before any whole pull, no speech goes (#802: a restored phone may lack the server's
    // ranges of its own dictation), and the run stops.
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/changes"] = [0, 0]
        $0[host]?.held = #"{"handedOver":false,"blocks":[],"sentThrough":null}"#
    }
    await #expect(throws: URLError.self) { try await driver.run(run) }
    let first = RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }.map(\.path)
    #expect(first.firstIndex(of: "/quiet-ranges") ?? .max < first.firstIndex(of: "/changes") ?? .min, "\(first)")
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    #expect(try await fixture.library.outbox().isEmpty)
    #expect(try await fixture.library.feedCursor() == nil)
    #expect(try await fixture.library.unsentLocations(limit: 10).fixes.count == 1)

    let before = RebuildServer.hosts.withLock { $0[host]?.requests.count ?? 0 }
    defaults.removeObject(forKey: "playbackEvictedAt")
    try await driver.run(run)
    let order = Array(RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }.map(\.path).dropFirst(before))
    #expect(order.firstIndex(of: "/changes") ?? .max < order.firstIndex(of: "/location-history") ?? .min, "\(order)")
    try await driver.run(run)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
    #expect(try await fixture.library.outbox().isEmpty)
    #expect(try await fixture.library.feedCursor() == "1")
    #expect(try await fixture.library.unsentLocations(limit: 10).fixes.isEmpty)

    // Each run says how long it took and where (the offline one had no feed); each fragment, its lag.
    let logged = events.withLock { $0 }
    let runs = logged.filter { $0.0 == "run.done" }.map {
        $0.1["steps"]?.split(separator: ", ").map { $0.split(separator: " ")[0] }
    }
    #expect(runs.count == 3)
    #expect(runs.first == ["outbox", "audio"])
    // The day's eviction goes after the speech, never ahead of a "Hey Life" ask's upload (21 Dec 2026), once a day.
    #expect(runs.dropFirst().first == ["outbox", "audio", "feed", "upload", "evict", "locations"])
    #expect(runs.last == ["outbox", "audio", "feed", "upload", "locations"])
    let sent = logged.filter { $0.0 == "upload.sent" }.map(\.1)
    #expect(sent.map { $0["firstPage"] } == ["0"])
    #expect(sent.allSatisfy { Int($0["sinceLastKeptMs"] ?? "") ?? 0 > 0 && Int($0["pages"] ?? "") ?? 0 > 0 })
    #expect(logged.filter { $0.0 == "run.done" }.allSatisfy { Int($0.1["cpuMs"] ?? "") != nil })

    // Nothing new, or new audio alone: screens don't read again (the feed brings what they show).
    #expect(try await driver.run(run) == false)
    try await fixture.store(20..<22, shift: 100)
    #expect(try await driver.run(run) == false)

    // An eviction that fails says so once and waits for the next day: not again at every run (29 Dec 2026).
    defaults.removeObject(forKey: "playbackEvictedAt")
    try Data().write(to: fixture.derived.url.appending(path: "not-a-folder"))
    try await driver.run(run)
    try await driver.run(run)
    #expect(events.withLock { $0 }.count { $0.0 == "playback.evict_failed" } == 1)
}

@Test func thePushTokenGoesEvenWhenThePullFails() async throws {
    let host = "token-\(UUID().uuidString).test"
    let defaults = try #require(UserDefaults(suiteName: host))
    PushToken.keep(Data([0xAB, 0xCD, 0xEF, 0x01]), in: defaults)
    let fixture = try ScannerFixture()
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: try makeUploader(fixture, host: host)), tokenSuite: host)
    // The feed answers 500 every time, as a whole-feed pull did past SQLite's expression depth.
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures["/changes"] = [500, 500] }
    await #expect(throws: (any Error).self) { try await driver.run(status(at: 400)) }
    #expect(RebuildServer.requests(host, "PUT", "/notifications/push-token").count == 1)
}

@Test internal func aDroppedServerPushTokenTriggersReregistrationOnNextBackgroundRun() async throws {
    let host: String = "token-dropped-\(UUID().uuidString).test"
    let defaults: UserDefaults = try #require(UserDefaults(suiteName: host))
    PushToken.keep(Data([0xAB, 0xCD, 0xEF, 0x01]), in: defaults)
    let fixture: ScannerFixture = try ScannerFixture()
    let needed: Mutex<Int> = Mutex(0)
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host), capture: nil, tokenSuite: host
    ) { needed.withLock { $0 += 1 } }

    // First run uploads token; server reports it registered -> no re-registration triggered.
    RebuildServer.hosts.withLock { hosts in
        hosts[host, default: .init()].feed = #"{"cursor":"1","more":false,"pushTokenRegistered":true}"#
    }
    try await driver.run(status(at: 400))
    #expect(RebuildServer.requests(host, "PUT", "/notifications/push-token").count == 1)
    #expect(needed.withLock { $0 } == 0)

    // Server later drops the dead token and reports `pushTokenRegistered: false` on the next background pull.
    RebuildServer.hosts.withLock { hosts in
        hosts[host]?.feed = #"{"cursor":"2","more":false,"pushTokenRegistered":false}"#
    }
    try await driver.run(status(at: 500))
    #expect(needed.withLock { $0 } == 1)

    // Even before APNs rotates, the cleared sent mark makes the next run re-upload the token.
    RebuildServer.hosts.withLock { hosts in
        hosts[host]?.feed = #"{"cursor":"3","more":false,"pushTokenRegistered":true}"#
    }
    try await driver.run(status(at: 600))
    #expect(RebuildServer.requests(host, "PUT", "/notifications/push-token").count == 2)
}

@Test func aRestoredPhoneSendsNoSpeechUntilOnePullReachesTheFeedsEnd() async throws {
    let host = "restored-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: try makeUploader(fixture, host: host)))
    // The first page comes; the one after it, which would hold the range of a dictation on the old phone, doesn't.
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].feed = #"{"cursor":"1","more":true}"#
        $0[host]?.failures["/changes"] = [200, 0, 0]
    }
    await #expect(throws: URLError.self) { try await driver.run(status(at: 400)) }
    #expect(try await fixture.library.feedCursor() == "1")
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    // Once the feed's end is reached, speech goes.
    RebuildServer.hosts.withLock { $0[host]?.feed = #"{"cursor":"2","more":false}"# }
    try await driver.run(status(at: 400))
    #expect(!RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
}

@Test(.timeLimit(.minutes(1)))
func aBackupItemInFlightNeverHoldsARunAndADroppedOneGoesNextRound() async throws {
    let host = "lane-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try await fixture.store(5..<20, shift: 100)
    // The store rolled to a second pack: the first is sealed, for the backup.
    try Data("open".utf8).write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    let uploader = try makeUploader(fixture, host: host)
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    // The pack's upload takes as long as a 64 MB one on a slow link. A run meanwhile sends its speech and pulls.
    let pack = "/backup/packs/limitless-pendant/1"
    RebuildServer.hold(host, pack)
    let round = Task { try await uploader.backUp() }
    await RebuildServer.waitForRequest(host, "PUT", pack)
    try await driver.run(status(at: 400))
    #expect(!RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    #expect(try await fixture.library.feedCursor() == "1")

    // The connection drops under it: the round stops, the pack still owed, and the next round sends it.
    RebuildServer.release(host, pack, failure: 0)
    await #expect(throws: URLError.self) { try await round.value }
    #expect(try await uploader.backupStatus().packs == 1)
    try await uploader.backUp()
    #expect(RebuildServer.requests(host, "PUT", pack).count == 2)
    #expect(try await uploader.backupStatus().packs == 0)
}

// MARK: Fragments in time and heard-through

@Test internal func speechGoesUpInTheWakeTheDetectorsStopBringsAndNotWhileItGoesOn() async throws {
    let host = "quiet-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // 50 s of speech, then the 4.5 s the Pendant's detector waits before it stops recording.
    try await persistPages(0..<55, in: fixture.source)
    await fixture.worker.run { _ in }
    try await fixture.label(speech: [0..<50])
    let uploader = try makeUploader(fixture, host: host)
    // Speech still going on as far as the Pendant vouches: nothing goes.
    try await uploader.run(savedThrough: FactsBuilder.savedThrough(status(at: 50)))
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    // The status the Pendant pushes as its detector stops: the page being written is all it holds.
    try await uploader.run(savedThrough: FactsBuilder.savedThrough(status(at: 54.5)))
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.count == 1, "not at the next sound")
    #expect(try segments(try #require(sent.first).body) == [[base, base + 51_000]])
}

@Test internal func aLongStretchGoesUpAtAMinuteCutInsideAQuietSecond() async throws {
    let host = "long-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // 100 s of talk with no pause; the analyzers hear no speech from 70 to 72 s.
    try await persistPages(0..<100, in: fixture.source)
    await fixture.worker.run { _ in }
    try await fixture.label(speech: [0..<70, 72..<100])
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(53).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.map(\.path) == ["/sources/limitless-pendant/speech/0"])
    #expect(try metadata(sent[0].body)["pages"] as? [[Int]] == [[0, 70]])
    #expect(try segments(sent[0].body) == [[base, base + 71_000]])
    // The rest waits for a pause; the timeline tells the server where it starts.
    #expect(try await uploader.status()?.unsent == .seconds(29))
    let timeline = try json(
        try #require(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").last).body)
    #expect(try seconds(timeline["sentThrough"]) == 71)
}

@Test internal func aPageStoredLateBelowTheCursorStillGoesUp() async throws {
    let host = "late-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    try await fixture.store(40..<60)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    let first = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(try first.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 19], [40, 59]]])
    // Pages 20 to 39 come in a later drain (or a held page is repaired), below the cursor.
    let fragment = RebuildServer.fragment(0)
    RebuildServer.hosts.withLock {
        $0[host]?.held = #"{"handedOver":true,"blocks":[{"jobId":"\#(fragment)","pages":[[0,19],[40,59]]}]}"#
    }
    try await fixture.store(20..<40)
    try await uploader.run(savedThrough: at(400).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.count == 2, "\(sent.map(\.path))")
    #expect(try metadata(try #require(sent.last).body)["pages"] as? [[Int]] == [[20, 39]], "the sent pages stay")
}

@Test func heardThroughFollowsTheStatusButNoFurtherThanTheQuietAllowanceAfterTheNewestAudio() {
    let newest = at(100)
    func heard(_ saved: Double, sent: CaptureInstant? = nil) -> CaptureInstant? {
        FactsBuilder.heardThrough(savedThrough: at(saved), newestStored: newest, unanalyzedFrom: nil, sent: sent)
    }
    #expect(heard(400) == at(400), "a quiet stretch after the last audio still counts as heard")
    #expect(heard(86_400) == newest.advanced(by: FactsBuilder.quietAllowanceMillis), "a clock jump can't carry it")
    #expect(heard(50, sent: at(300)) == at(300), "it never moves back")
    #expect(
        FactsBuilder.heardThrough(savedThrough: at(400), newestStored: newest, unanalyzedFrom: at(80), sent: nil)
            == at(80), "nor past audio the analyzers haven't reached")
    #expect(FactsBuilder.savedThrough(status(at: 403)) == at(400).date, "3 s for the page being written")
    var behind = status(at: 403)
    behind.backlog?.value.pages = 12
    #expect(FactsBuilder.savedThrough(behind) == nil, "pages still on the Pendant")
}

@Test func whilePausedEverythingIsSavedThroughNowSoTheConversationBeforeThePauseCloses() {
    var paused = status(at: 403)
    paused.recording = .paused(confirmedAt: at(402).date)
    #expect(FactsBuilder.savedThrough(paused, now: at(1_000).date) == at(1_000).date, "it captures nothing")
    let heard = FactsBuilder.heardThrough(
        savedThrough: FactsBuilder.savedThrough(paused, now: at(1_000).date).map(CaptureInstant.init),
        newestStored: at(400), unanalyzedFrom: nil, sent: nil)
    #expect(heard == at(400).advanced(by: FactsBuilder.quietAllowanceMillis), "five quiet minutes past its end")
    paused.recording = .paused(confirmedAt: at(404).date)
    #expect(
        FactsBuilder.savedThrough(paused, now: at(1_000).date) == at(400).date,
        "a reply before the pause vouches for no more")
    paused.recording = .pauseRequested(pendingSince: at(402).date)
    #expect(
        FactsBuilder.savedThrough(paused, now: at(1_000).date) == at(400).date,
        "a pause asked, not confirmed, is no pause")
}

// MARK: Edits shown before the server has them

@Test func anEditAnOlderBuildQueuedThatThisOneCantReadIsReportedOnceAndGoes() async throws {
    let reports = Mutex(0)
    let directory = FileManager.default.temporaryDirectory.appending(path: "outbox-\(UUID().uuidString)")
    let library = try LibraryStore(
        directory: directory, flushes: false, report: { _ in reports.withLock { $0 += 1 } })
    // A kind of edit this build no longer makes, as an older build stored it.
    try SQLite(path: directory.appending(path: "library.sqlite").path).run(
        "INSERT INTO outbox (id, intent, created_ms) VALUES (?1, ?2, 0)",
        [.text(UUID().uuidString), .blob(Data(#"{"gone":{"at":0}}"#.utf8))])
    let kept = OwnerIntent.playbackQuiet(from: at(1).date, to: at(2).date)
    try await library.enqueue(kept)

    #expect(try await library.outbox().map(\.intent) == [kept])
    #expect(try await library.outbox().count == 1)
    #expect(reports.withLock { $0 } == 1)
}

@Test func everyIntentKeepsInTheOutboxAndBecomesItsRequestWhenSent() async throws {
    let library = try LibraryStore(
        directory: FileManager.default.temporaryDirectory.appending(path: "intents-\(UUID().uuidString)"),
        flushes: false)
    let intents: [OwnerIntent] = [
        .playbackQuiet(from: at(1).date, to: at(2).date),
        .dictationQuiet(from: at(3).date, to: at(4).date),
    ]
    for intent in intents { try await library.enqueue(intent) }
    let kept = try await library.outbox()
    #expect(kept.map(\.intent) == intents, "each keeps as the owner made it")

    func body(_ entry: OutboxEntry) throws -> [String: Any] {
        try json(try #require(try entry.intent.request(id: entry.id).body))
    }
    #expect(try body(kept[0])["id"] as? String == kept[0].id.uuidString.lowercased(), "the range's id is the edit's")
    #expect(try body(kept[0])["source"] as? String == "playback")
    // The phone's dictation, kept on the server for a reinstall.
    #expect(try body(kept[1])["source"] as? String == "dictation")
}

@Test func whileThePendantHoldsABacklogSpeechIsHeardUpToTheSavedRunsLastPage() async throws {
    // 27 Nov 2026: a 15-hour backlog held every word until the last page was off the Pendant.
    let host = "draining-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: nil)
    #expect(
        RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").isEmpty, "nothing vouched for yet")
    try await uploader.run(savedThrough: nil, savedPage: 6)
    let body = try json(
        try #require(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").last).body)
    #expect(try seconds(body["heardThrough"]) == 3, "page 6's start, less the 3 s margin")
}

@Test func aSavedPageAboveAHoleNeverCarriesHeardThroughPastTheHole() async throws {
    // Pages stored above the saved run (a live page during a drain) never pull heard-through up.
    let host = "hole-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try await fixture.store(20..<25)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: nil, savedPage: 8)
    let body = try json(
        try #require(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").last).body)
    #expect(try seconds(body["heardThrough"]) == 1, "page 4's start, less the 3 s margin; page 20 is never reached")
}
