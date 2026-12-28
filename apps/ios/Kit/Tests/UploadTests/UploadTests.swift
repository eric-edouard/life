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

// MARK: Where a fragment ends

/// One page per second from `seconds`, each a run of 50 packets: page `n` plays at `at(n)`.
private func runs(_ seconds: Range<Int>, page: (Int) -> UInt64 = { UInt64($0) }) -> [PlacedRun] {
    seconds.map { PlacedRun(page: page($0), packets: 0..<50, start: at(Double($0))) }
}

private func instants(_ seconds: [Range<Double>]) -> [Range<CaptureInstant>] {
    seconds.map { at($0.lowerBound)..<at($0.upperBound) }
}

/// The next fragment of the one-second pages `0..<pages`; `speech` is `kept` unless given.
private func next(_ kept: [Range<Double>], speech: [Range<Double>]? = nil, pages: Int, heard: Double?)
    -> SpeechFragment?
{
    SpeechFragment.next(
        kept: instants(kept), runs: runs(0..<pages), speech: instants(speech ?? kept), heardThrough: heard.map(at))
}

@Test func aFragmentEndsAtTheLastPauseAndSpeechStillGoingOnWaits() throws {
    // Talk, a 5 s pause, talk still going on: the first stretch goes, through the pages of the pause.
    let first = try #require(next([0..<10, 15..<30], pages: 30, heard: 28))
    #expect(first.segments == instants([0..<10]))
    #expect(first.pages == [0...9])
    #expect(first.last == 14, "the pause's pages go with it: nothing on them to send")
    #expect(next([0..<30], pages: 30, heard: 28) == nil, "speech still going on")
    #expect(next([0..<30], pages: 30, heard: nil) == nil, "nothing heard yet")
    // The Pendant vouches for the quiet after the last page it pushed: everything goes, the last page too.
    let all = try #require(next([0..<10, 15..<30], pages: 30, heard: 30))
    #expect(all.pages == [0...9, 15...29] && all.last == 29)
}

@Test func aLongStretchIsCutInsideItsLatestQuietSecondOnceAMinuteWaits() throws {
    // A stretch with no pause; the analyzers hear no speech from 20 to 22 s and from 70 to 72 s.
    let speech: [Range<Double>] = [0..<20, 22..<70, 72..<100]
    #expect(next([0..<100], speech: speech, pages: 50, heard: 40) == nil, "under a minute waits")
    #expect(next([0..<100], speech: speech, pages: 65, heard: 55)?.last == 20, "a minute: the latest quiet second")
    let cut = try #require(next([0..<100], speech: speech, pages: 100, heard: 95))
    #expect(cut.last == 70 && cut.segments == instants([0..<71]), "inside the second, never at speech's edge")
    // Speech in every second: cut at 90 s anyway.
    #expect(next([0..<100], pages: 100, heard: 95)?.segments == instants([0..<90]))
}

@Test func theSilenceBetweenTwoHeldPagesIsNotKeptAudio() {
    // Oct 15, the old flash session: an old job holds pages 0 to 9, with 0.76 s of silence inside their span between
    // pages 1 and 2 (683970 and 683971 on the phone); free pages 10 to 14 after them hold no speech.
    let shifted = (2..<15).map { PlacedRun(page: UInt64($0), packets: 0..<50, start: at(Double($0) + 0.76)) }
    let free = SpeechFragment.unheld(kept: [at(0)..<at(10.76)], runs: runs(0..<2) + shifted) { $0 < 10 }
    #expect(free.kept.isEmpty, "no free page plays in it")
    #expect(free.runs.map(\.page) == Array(10..<15))
    #expect(SpeechFragment.next(kept: free.kept, runs: free.runs, speech: [], heardThrough: at(100)) == nil)
}

@Test func heldPagesAreTakenOutWithTheirAudio() throws {
    // Pages 5 to 9 are held (an old part, or behind the cursor): a fragment never holds them, nor their seconds.
    let free = SpeechFragment.unheld(kept: [at(0)..<at(20)], runs: runs(0..<20)) { (5...9).contains($0) }
    #expect(free.kept == [at(0)..<at(5), at(10)..<at(20)])
    #expect(free.runs.map(\.page) == Array(0..<5) + Array(10..<20))
    let fragment = try #require(
        SpeechFragment.next(kept: free.kept, runs: free.runs, speech: free.kept, heardThrough: at(100)))
    #expect(fragment.pages == [0...4, 10...19])
}

@Test func aPendingShortPressCutsRightAtItsCoveringPageWithoutWaitingForAPauseOrSplittingPages() throws {
    // Ongoing speech across 12 one-second pages; no pause yet, heardThrough still behind.
    // A press arrives at 6.4 s (inside page 6, which covers 6.0..<7.0 s).
    let fragment: SpeechFragment = try #require(
        SpeechFragment.next(
            kept: instants([0..<12]), runs: runs(0..<12), speech: instants([0..<12]),
            heardThrough: at(4), cutInstants: [at(6.4)]))
    #expect(fragment.pages == [0...6], "whole page 6 stays intact in one fragment")
    #expect(fragment.last == 6, "pages 7...11 stay untouched for normal memory upload")
    #expect(fragment.segments == instants([0..<7]))
    // Without the press, continuous speech under 60 s still waits.
    #expect(
        SpeechFragment.next(
            kept: instants([0..<12]), runs: runs(0..<12), speech: instants([0..<12]),
            heardThrough: at(4), cutInstants: []) == nil)
}

// MARK: Server

/// A server for the rebuild's routes, one state per host so tests run in parallel. Each request is recorded;
/// `failures` answers a path with these statuses in turn (0: the connection drops).
final class RebuildServer: URLProtocol {
    struct Host {
        var requests: [(method: String, path: String, body: Data, sha: String?, query: String?)] = []
        var held = #"{"handedOver":true,"blocks":[]}"#
        var backup = #"{"packs":[]}"#
        var feed = #"{"cursor":"1","more":false}"#
        var heyLifeWords = #"""
            {"text":"Hey Life, check my flights",
             "words":[{"start":0.5,"end":0.8,"text":"Hey"},{"start":0.8,"end":1.1,"text":"Life, check my flights"}]}
            """#
        var heyLifeVerified = #"{"text":"Hey Life, check my flights"}"#
        var failures: [String: [Int]] = [:]
        /// The code a 409 answers with.
        var conflict = "held"
        /// Paths whose answer waits until `release(host, path)` is called, as a long upload does.
        var holds: Set<String> = []
        var holdWaiters: [String: [@Sendable () -> Void]] = [:]
        var arrivalWaiters: [String: [CheckedContinuation<Void, Never>]] = [:]
    }

    static let hosts = Mutex<[String: Host]>([:])

    static func hold(_ host: String, _ path: String) {
        hosts.withLock { _ = $0[host, default: .init()].holds.insert(path) }
    }
    static func release(_ host: String, _ path: String, failure: Int? = nil) {
        let waiters: [@Sendable () -> Void] = hosts.withLock { hosts in
            if let failure { hosts[host, default: .init()].failures[path] = [failure] }
            hosts[host]?.holds.remove(path)
            return hosts[host]?.holdWaiters.removeValue(forKey: path) ?? []
        }
        waiters.forEach { $0() }
    }
    static func waitForRequest(_ host: String, _ method: String, _ path: String) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let arrived: Bool = hosts.withLock { hosts in
                let seen = hosts[host]?.requests.contains { $0.method == method && $0.path.hasPrefix(path) } == true
                if !seen {
                    hosts[host, default: .init()].arrivalWaiters["\(method) \(path)", default: []].append(continuation)
                }
                return seen
            }
            if arrived { continuation.resume() }
        }
    }

    static func client(_ host: String) -> ServerClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RebuildServer.self]
        return ServerClient(
            server: { URL(string: "https://\(host)") }, session: URLSession(configuration: configuration)
        ) {
            "t"
        }
    }

    static func requests(_ host: String, _ method: String, _ prefix: String) -> [(path: String, body: Data)] {
        hosts.withLock { $0[host]?.requests ?? [] }.filter { $0.method == method && $0.path.hasPrefix(prefix) }
            .map { ($0.path, $0.body) }
    }

    static func recordedRequests(_ host: String, _ method: String, _ prefix: String)
        -> [(path: String, query: String?, body: Data)]
    {
        hosts.withLock { $0[host]?.requests ?? [] }.filter { $0.method == method && $0.path.hasPrefix(prefix) }
            .map { ($0.path, $0.query, $0.body) }
    }

    override static func canInit(with request: URLRequest) -> Bool { true }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {
        // Fake URLProtocol completes synchronously; nothing to cancel.
    }

    override func startLoading() {
        let host = request.url?.host() ?? ""
        let path = request.url?.path() ?? ""
        let method = request.httpMethod ?? "GET"
        let body = requestBody(request)
        let sha = request.value(forHTTPHeaderField: "X-Content-Sha256")
        let (holdKey, arrivals): (String?, [CheckedContinuation<Void, Never>]) = Self.hosts.withLock { hosts in
            hosts[host, default: Host()].requests.append((method, path, body, sha, request.url?.query))
            let matchedHold = hosts[host]?.holds.first { path.hasPrefix($0) }
            let keys =
                hosts[host]?.arrivalWaiters.keys.filter { key in
                    key.hasPrefix("\(method) ") && path.hasPrefix(String(key.dropFirst(method.count + 1)))
                } ?? []
            var waiting: [CheckedContinuation<Void, Never>] = []
            for key in keys {
                waiting.append(contentsOf: hosts[host]?.arrivalWaiters.removeValue(forKey: key) ?? [])
            }
            return (matchedHold, waiting)
        }
        arrivals.forEach { $0.resume() }
        guard let holdKey else { answer(host, path, method); return }
        // URLProtocol isn't Sendable; this one is touched again only once the hold releases.
        nonisolated(unsafe) let server = self
        let resume: @Sendable () -> Void = { DispatchQueue.global().async { server.answer(host, path, method) } }
        let stillHeld: Bool = Self.hosts.withLock { hosts in
            guard hosts[host]?.holds.contains(holdKey) == true else { return false }
            hosts[host]?.holdWaiters[holdKey, default: []].append(resume)
            return true
        }
        if !stillHeld { resume() }
    }

    private func answer(_ host: String, _ path: String, _ method: String) {
        let (failure, held, feed, backup, heyLifeWords, heyLifeVerified, conflict) = Self.hosts.withLock { hosts in
            let failure = hosts[host]?.failures[path]?.first
            if failure != nil { hosts[host]?.failures[path]?.removeFirst() }
            let host = hosts[host] ?? Host()
            return (failure, host.held, host.feed, host.backup, host.heyLifeWords, host.heyLifeVerified, host.conflict)
        }
        if failure == 0 { client!.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        let status = failure ?? 200
        let answer: String
        if status == 409 {
            answer = #"{"error":"\#(conflict)","message":"wait"}"#
        } else if status != 200 {
            answer = #"{"error":"refused","message":"no such conversation"}"#
        } else if method == "GET", path.hasSuffix("/blocks") {
            answer = held
        } else if method == "GET", path == "/changes" {
            answer = feed
        } else if method == "GET", path.hasPrefix("/backup/") {
            answer = backup
        } else if method == "POST", path == "/dictation/press" {
            answer = #"{"turns":[{"who":"other","text":"Lunch?"},{"who":"unsure","text":"Noon."}]}"#
        } else if method == "POST", path == "/dictation/hey-life" {
            answer = heyLifeWords
        } else if method == "POST", path == "/dictation/hey-life/verified" {
            answer = heyLifeVerified
        } else {
            answer = "{}"
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client!.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client!.urlProtocol(self, didLoad: Data(answer.utf8))
        client!.urlProtocolDidFinishLoading(self)
    }

    /// The id the server gives the fragment starting at `page`.
    static func fragment(_ page: Int) -> String { String(format: "00000000-0000-4000-8000-%012d", page) }
}

func json(_ data: Data) throws -> [String: Any] {
    try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
}

/// The JSON metadata part of a fragment upload.
func metadata(_ body: Data) throws -> [String: Any] {
    let text = String(decoding: body, as: UTF8.self)
    let start = try #require(text.firstRange(of: "application/json\r\n\r\n")).upperBound
    let end = try #require(text[start...].firstRange(of: "\r\n--")).lowerBound
    return try json(Data(text[start..<end].utf8))
}

/// A fragment upload's map segments.
func segments(_ body: Data) throws -> [[Int64]]? {
    (try metadata(body)["map"] as? [String: Any])?["segments"] as? [[Int64]]
}

func seconds(_ value: Any?) throws -> Double {
    let text = try #require(value as? String)
    return Double(
        CaptureInstant(try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text)).millis - base)
        / 1000
}

/// The feed's row saying the server withdrew the fragment starting at `page`.
private func withdrawal(_ page: Int) -> String {
    #"{"kind":"job","ref":"\#(RebuildServer.fragment(page))","firstPage":\#(page),"sourceId":"limitless-pendant"}"#
}

/// A feed page bringing the Mac's dictation over `range`, and the fragments the server withdrew.
private func dictationPage(_ range: Range<CaptureInstant>, withdrawn: [Int] = []) -> String {
    let id = UUID().uuidString.lowercased()
    let (start, end) = (range.lowerBound.date.formatted(.iso8601), range.upperBound.date.formatted(.iso8601))
    let removed = withdrawn.map(withdrawal).joined(separator: ",")
    return #"""
        {"cursor":"\#(id)","more":false,"quietRanges":[{"id":"\#(id)","startedAt":"\#(start)","endedAt":"\#(end)"}],
         "removed":[\#(removed)]}
        """#
}

/// The feed bringing the Mac's dictation over `range` into the library.
private func dictation(_ range: Range<CaptureInstant>, into library: LibraryStore) async throws {
    try await library.apply(feed: Data(dictationPage(range).utf8)) { _ in
        // Progress callbacks are unneeded in this test fixture.
    }
}

/// The uploader over a scanner fixture, against `RebuildServer` at `host`.
func makeUploader(
    _ fixture: ScannerFixture, host: String, rendersAudio: Bool = false,
    configuration: Uploader.Configuration = .init(),
    event: @escaping AppEvent = { _, _ in
        // Default fixture ignores analytics events.
    }
) throws -> Uploader {
    try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: rendersAudio,
        configuration: configuration, canRunHeavyWork: { true }, event: event)
}

@Test func speechResumesWhileBackupsStayPausedInLowPowerMode() async throws {
    let host = "power-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let cool = Mutex(false)
    let uploader = try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: true,
        canRunHeavyWork: { false }, canSendSpeech: { cool.withLock { $0 } })
    try await uploader.run(savedThrough: at(400).date)
    let waiting = try await uploader.status()
    #expect(waiting?.lastError == nil && (waiting?.unsent ?? .zero) > .zero)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    cool.withLock { $0 = true }
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
    #expect(try await uploader.status()?.unsent == .zero)
}

// MARK: Timeline facts

@Test func theTimelineSendsEachSpanWithItsFactsOnceAndAgainWhenTheClockMovesIt() async throws {
    let host = "facts-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try await fixture.store(5..<10, shift: 100)
    try await fixture.source.recordRecordingChange(RecordingChange(.paused, at: at(50)), deviceID: "limitless-pendant")
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(300).date)

    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline")
    #expect(sent.count == 1)
    let body = try json(try #require(sent.first).body)
    #expect(try seconds(body["heardThrough"]) == 300)
    #expect(try seconds(body["sentThrough"]) == 300, "every kept second is sent")
    let spans = try #require(body["spans"] as? [[String: Any]])
    #expect(spans.map { $0["firstPage"] as? Int } == [0, 5])
    #expect(try seconds(spans[1]["startAt"]) == 105)
    #expect((spans[1]["speech"] as? [[String]])?.count == 1)
    #expect((spans[1]["breaks"] as? [[String: String]])?.first?["kind"] == "timeGap")
    #expect((spans[1]["pauses"] as? [[String: String]])?.count == 1, "the pause in the quiet before it")
    #expect((spans[0]["pauses"] as? [[String: String]])?.isEmpty == true)

    // Nothing new: nothing sent.
    try await uploader.run(savedThrough: at(300).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").count == 1)

    // A clock sync shows the Pendant ran 2 s fast: both spans go again, 2 s earlier.
    try await fixture.source.recordClockSync(
        ClockSync(firstPageIndex: 10, phoneMillis: base + 400_000, deviceMillisBeforeSet: base + 402_000),
        deviceID: "limitless-pendant")
    try await uploader.run(savedThrough: at(300).date)
    let again = try json(
        try #require(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").last).body)
    let moved = try #require(again["spans"] as? [[String: Any]])
    #expect(moved.count == 2)
    #expect(try seconds(moved[1]["startAt"]) == 103)
}

// MARK: Uploader

@Test func freshSourceUploadsSpeechWithoutAHistoricalHandover() async throws {
    let host = "fresh-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<70)
    try await dictation(at(20)..<at(30), into: fixture.library)
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].held = #"{"blocks":[],"handedOver":false,"sentThrough":null}"#
    }
    let uploader = try makeUploader(fixture, host: host, rendersAudio: true)
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await uploader.status()?.sentThrough != nil)
    let speech = "/sources/limitless-pendant/speech/"
    let first = try #require(RebuildServer.requests(host, "PUT", speech).first)
    #expect(try metadata(first.body)["pages"] as? [[Int]] == [[0, 19], [30, 69]])
    let reopened = try makeUploader(fixture, host: host)
    try await reopened.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", speech).count == 1)
}

@Test func speechGoesUpOnceAsAFragmentAroundTheDictationAndNeverAgainAfterACrashARestartOrAReinstall()
    async throws
{
    let host = "fragments-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // Five seconds, then a minute two minutes later with a dictation in it, then five seconds more.
    try await fixture.store(0..<5)
    try await fixture.store(5..<65, shift: 100)
    try await fixture.store(65..<70, shift: 200)
    try await dictation(at(120)..<at(130), into: fixture.library)
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures["/sources/limitless-pendant/speech/0"] = [0] }

    var uploader = try makeUploader(fixture, host: host, rendersAudio: true)
    let upload = fixture.directory.appending(path: "upload")
    #expect(try upload.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    // The upload loses its connection (the server may have it or not); the next run sends the same again.
    await #expect(throws: URLError.self) { try await uploader.run(savedThrough: at(400).date) }
    try await uploader.run(savedThrough: at(400).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.map(\.path) == ["/sources/limitless-pendant/speech/0", "/sources/limitless-pendant/speech/0"])
    let first = try metadata(sent[1].body)
    #expect(first["pages"] as? [[Int]] == [[0, 19], [30, 69]], "the dictation's pages are in no fragment")
    #expect(try metadata(sent[0].body)["audioSha256"] as? String == first["audioSha256"] as? String, "the same one")
    #expect(
        try segments(sent[1].body) == [
            [base, base + 5_000], [base + 105_000, base + 120_000], [base + 130_000, base + 165_000],
            [base + 265_000, base + 270_000],
        ])
    #expect((first["map"] as? [String: Any])?["separatorMs"] as? Int == 400)
    let rest = try await uploader.status()
    #expect(rest?.unsent == .zero && rest?.lastError == nil)
    #expect(rest?.sentThrough != nil && rest?.sentThrough == rest?.heardThrough)

    // A relaunch sends nothing again.
    uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 2)

    // A reinstall: the cursor starts over around the server's pages, and nothing goes up twice.
    try FileManager.default.removeItem(at: upload)
    let fragment = RebuildServer.fragment(0)
    RebuildServer.hosts.withLock {
        $0[host]?.held = #"{"handedOver":false,"blocks":[{"jobId":"\#(fragment)","pages":[[0,19],[30,69]]}]}"#
    }
    let reinstalled = try makeUploader(fixture, host: host)
    try await reinstalled.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 2)
    // This install never sent it: the feed's row alone sends its pages again once it is withdrawn.
    RebuildServer.hosts.withLock { $0[host]?.held = #"{"handedOver":true,"blocks":[]}"# }
    try await reinstalled.withdrawn([("limitless-pendant", 0)])
    try await reinstalled.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 3)
}

/// A span begun before the server's `sentThrough` keeps the facts the last install sent: its lost files are never read.
@Test func aSpanBegunBeforeTheServersSentThroughIsNotReadAgain() async throws {
    let host = "straddle-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // One span, two jobs' sidecars: the first lost, sentThrough inside the second.
    try await fixture.store(0..<65)
    try await fixture.store(65..<130)
    let names = try fixture.derived.sidecarFiles(deviceID: "limitless-pendant").map(\.name)
        .sorted { Int($0.prefix { $0.isNumber }) ?? 0 < Int($1.prefix { $0.isNumber }) ?? 0 }
    #expect(names.count > 1)
    let last = try #require(names.last.flatMap { UInt64($0.prefix { $0.isNumber }) })
    for name in names.dropLast() {
        try FileManager.default.removeItem(at: fixture.derived.directory("limitless-pendant").appending(path: name))
    }
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].held =
            #"{"handedOver":true,"blocks":[],"sentThrough":"\#(at(Double(last) + 40).date.ISO8601Format())"}"#
    }
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await uploader.status()?.lastError == nil)
}

/// A new phone whose timeline doesn't reach the server's `sentThrough` yet waits, rather than start below it.
@Test func aNewPhoneWaitsUntilItsTimelineReachesTheServersSentThrough() async throws {
    let host = "waits-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].held =
            #"{"handedOver":true,"blocks":[],"sentThrough":"\#(at(105).date.ISO8601Format())"}"#
    }
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await uploader.status() == nil, "no cursor saved")
    try await fixture.store(5..<65, shift: 100)
    try await uploader.run(savedThrough: at(400).date)
    #expect(
        RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").first?.path
            == "/sources/limitless-pendant/speech/5")
}

/// Removes the device's sidecars whose first page `isLost` picks, as a lost `derived/` does.
private func lose(_ fixture: ScannerFixture, where isLost: (UInt64) -> Bool) throws {
    for name in try fixture.derived.sidecarFiles(deviceID: "limitless-pendant").map(\.name) {
        guard let pages = DerivedAudioDirectory.pages(ofSidecar: name), isLost(pages.lowerBound) else { continue }
        try FileManager.default.removeItem(at: fixture.derived.sidecarURL("limitless-pendant", pages: pages))
    }
}

/// A sidecar lost past the cursor is rebuilt from the packs; until then its audio is unanalyzed and the speech waits.
@Test func aSidecarLostPastTheCursorIsRebuiltAndTheSpeechWaitsForIt() async throws {
    let host = "lost-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    try lose(fixture) { _ in true }

    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    #expect(
        RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty, "nothing judged unlabelled")
    #expect(try await uploader.status()?.lastError == nil)
    #expect(try await fixture.source.queuedJobs(deviceID: "limitless-pendant").isEmpty == false, "its rebuild queued")

    let scanner = try fixture.scanner()
    await fixture.worker.run { try await scanner.index($0) }
    try await fixture.label(speech: [-1e9..<1e9])
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
}

/// A rebuild that fails for good lifts the wait: the audio goes as unanalyzed, never held forever.
@Test func aRebuildThatFailsForGoodNeverHoldsTheSpeech() async throws {
    let host = "failed-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<30)
    try await fixture.store(30..<60)
    try lose(fixture) { $0 < 30 }
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    while let job = try await fixture.source.claimJob(now: .distantFuture) {
        try await fixture.source.failJob(job.id, error: "unreadable", now: .now)
    }
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
}

/// A sidecar lost just below the cursor (read for the kept margin) never stops what comes after.
@Test func aSidecarLostBelowTheCursorNeverStopsTheSpeechAfterIt() async throws {
    let host = "below-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
    try lose(fixture) { $0 < 60 }
    try await fixture.store(60..<120)
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await uploader.status()?.lastError == nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 2)
}

/// Facts owed from far back (re-indexing moves them) never widen the rebuild below the cursor: a lost archive stays
/// unrebuilt, and new pages' jobs never wait behind it.
@Test func lostSidecarsBelowTheCursorAreNeverRebuiltWhateverTheFactsOwed() async throws {
    let host = "archive-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    try lose(fixture) { $0 < 60 }
    try await fixture.store(60..<120)
    try await fixture.scanner().startFacts(from: CaptureInstant(millis: .min))
    try await uploader.run(savedThrough: at(400).date)
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await fixture.source.queuedJobs(deviceID: "limitless-pendant").filter { $0.lowerBound < 60 }.isEmpty)
}

/// Rule 13 (#3004): rehomes the oversized appended-span test with six pages instead of 195.
/// A span begun before the server's `sentThrough` that this phone appends to never stops the run: its lost files read as
/// unanalyzed.
@Test func anAppendedSpanKeepsLostAudioBelowTheServerCursorUnanalyzed() async throws {
    let host = "appended-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<2)
    try await fixture.store(2..<4)
    try lose(fixture) { $0 < 2 }
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].held =
            #"{"handedOver":true,"blocks":[],"sentThrough":"\#(at(3).date.ISO8601Format())"}"#
    }
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    try await fixture.store(4..<6)
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await uploader.status()?.lastError == nil)
}

/// The same night: the run threw on every pass and the app said "Up to date, nothing waits".
@Test func aRunThatStopsSaysWhyUntilARunEnds() async throws {
    let host = "stopped-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let directory = fixture.derived.directory("limitless-pendant")
    let names = try fixture.derived.sidecarFiles(deviceID: "limitless-pendant").map(\.name)
    let kept = try names.map { try Data(contentsOf: directory.appending(path: $0)) }
    for name in names { try Data("not json".utf8).write(to: directory.appending(path: name)) }

    let uploader = try makeUploader(fixture, host: host)
    await #expect(throws: (any Error).self) { try await uploader.run(savedThrough: at(400).date) }
    #expect(try await uploader.status()?.lastError != nil)

    for (name, data) in zip(names, kept) { try data.write(to: directory.appending(path: name)) }
    try await uploader.run(savedThrough: at(400).date)
    #expect(try await uploader.status()?.lastError == nil)
}

@Test func afterTheHandoverSpeechNoOldPartHoldsGoesUpAroundTheirPages() async throws {
    let host = "backlog-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // A minute, five seconds two hours later, five more two hours after that.
    try await fixture.store(0..<60)
    try await fixture.store(60..<65, shift: 7_200)
    try await fixture.store(65..<70, shift: 14_400)
    // The old app transcribed pages 10 to 29 and the five seconds at two hours; the rest never went up.
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].held = """
            {"handedOver":true,"blocks":[{"jobId":"\(RebuildServer.fragment(10))","pages":[[10,29]]},{"jobId":"\(RebuildServer.fragment(60))","pages":[[60,64]]}]}
            """
    }
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(15_000).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.map(\.path) == ["/sources/limitless-pendant/speech/0", "/sources/limitless-pendant/speech/65"])
    let old = try metadata(try #require(sent.first).body)
    #expect(old["pages"] as? [[Int]] == [[0, 9], [30, 59]], "the old part's pages are in no fragment")
    #expect(try segments(sent[0].body) == [[base, base + 10_000], [base + 30_000, base + 60_000]], "nor their audio")
}

@Test func aFragmentTheServerRefusesAsHeldGoesAgainWithoutTheHeldPages() async throws {
    let host = "held-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    try await fixture.store(0..<60)
    // Another install already sent pages 0 to 29: the refusal reads the server's pages again.
    let other = RebuildServer.fragment(1)
    RebuildServer.hosts.withLock {
        $0[host]?.failures["/sources/limitless-pendant/speech/0"] = [409]
        $0[host]?.held = #"{"handedOver":true,"blocks":[{"jobId":"\#(other)","pages":[[0,29]]}]}"#
    }
    try await uploader.run(savedThrough: at(400).date)
    try await uploader.run(savedThrough: at(400).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.map(\.path) == ["/sources/limitless-pendant/speech/0", "/sources/limitless-pendant/speech/30"])
    #expect(try metadata(sent[1].body)["pages"] as? [[Int]] == [[30, 59]])
    #expect(try segments(sent[1].body) == [[base + 30_000, base + 60_000]])
    #expect(RebuildServer.requests(host, "GET", "/sources/limitless-pendant/blocks").count == 2, "read again once")
}

@Test(arguments: [408, 530, 503, 413]) func aFragmentTheServerCantTakeWaitsAndSaysWhy(status: Int) async throws {
    let host = "failing-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/sources/limitless-pendant/speech/0"] = [status]
    }
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    try await uploader.run(savedThrough: at(400).date)
    #expect(
        RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1, "it waits its backoff")
    let state = try #require(try await uploader.status())
    #expect(state.lastError == "no such conversation", "the server's message")
    #expect(state.unsent == .seconds(60))
    let timeline = try json(
        try #require(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").last).body)
    #expect(try seconds(timeline["sentThrough"]) == 0, "the server waits for it")
}

/// 502 is the gateway's own answer while the voice server is stopped (an import of voice recordings, for one).
@Test(arguments: [408, 502, 530, 503]) func repeatedOutagesNeverLengthenTheRetryWaitOrSkipSpeech(status: Int)
    async throws
{
    let host = "recovery-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let path = "/sources/limitless-pendant/speech/0"
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures[path] = Array(repeating: status, count: 4) }
    var configuration = Uploader.Configuration()
    configuration.retryMillis = 10
    let failedAt = Mutex(ContinuousClock.now)
    let uploader = try makeUploader(fixture, host: host, configuration: configuration) { name, _ in
        if name == "upload.failed" { failedAt.withLock { $0 = .now } }
    }
    for attempt in 1...4 {
        try await uploader.run(savedThrough: at(400).date)
        let failure = try #require(await uploader.failure)
        #expect(failure.retryAt <= failedAt.withLock { $0 } + .milliseconds(configuration.retryMillis))
        #expect(try await uploader.state()?.nextPage == 0, "an outage never skips the audio")
        #expect(RebuildServer.requests(host, "PUT", path).count == attempt)
        try await Task.sleep(until: failure.retryAt + .milliseconds(1), clock: .continuous)
    }
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", path).count == 5, "the same fragment recovers on the next eligible run")
    #expect(try await uploader.state()?.nextPage == 60)
    #expect(try await uploader.status()?.lastError == nil)
    #expect(try await uploader.status()?.unsent == .zero)
}

/// A refusal of the fragment itself is skipped after three tries, so the speech after it goes; an outage or a refused
/// token never is.
@Test(arguments: [(413, true), (502, false), (503, false), (401, false)])
func aFragmentRefusedForItselfIsSkippedAfterThreeTries(
    status: Int, skipped: Bool
) async throws {
    let host = "skip-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/sources/limitless-pendant/speech/0"] = [status, status, status, status]
    }
    let events = Mutex<[(String, [String: String])]>([])
    var configuration = Uploader.Configuration()
    configuration.retryMillis = 0
    let uploader = try makeUploader(fixture, host: host, configuration: configuration) { name, fields in
        events.withLock { $0.append((name, fields)) }
    }
    for _ in 0..<3 { try await uploader.run(savedThrough: at(400).date) }
    try await fixture.store(60..<65, shift: 100)
    try await uploader.run(savedThrough: at(400).date)
    let logged = events.withLock { $0 }
    let failed = logged.filter { $0.0 == "upload.failed" }.map(\.1)
    #expect(failed.count == (skipped ? 3 : 4))
    #expect(failed.first?["status"] == "\(status)" && failed.first?["last"] == "59")
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").map(\.path)
    if skipped {
        #expect(logged.filter { $0.0 == "upload.skipped" }.map { $0.1["firstPage"] } == ["0"])
        #expect(sent.last == "/sources/limitless-pendant/speech/60", "the speech after it goes")
        #expect(try await uploader.status()?.lastError == nil)
    } else {
        #expect(!logged.contains { $0.0 == "upload.skipped" })
        #expect(sent == Array(repeating: "/sources/limitless-pendant/speech/0", count: 4), "an outage holds the cursor")
    }
}

/// The phone's own failure (its disk full, its store busy) is never skipped: the speech waits until the phone heals.
@Test func aLocalRenderFailureNeverSkipsTheSpeech() async throws {
    let host = "local-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let events = Mutex<[String]>([])
    var configuration = Uploader.Configuration()
    configuration.retryMillis = 0
    let uploader = try makeUploader(fixture, host: host, configuration: configuration) { name, _ in
        events.withLock { $0.append(name) }
    }
    // Renders go in this folder: a file in its place makes every write fail, as a full disk does.
    let renders = fixture.directory.appending(path: "upload/fragments")
    try FileManager.default.removeItem(at: renders)
    try Data().write(to: renders)
    for _ in 0..<(Uploader.attemptsBeforeSkip + 2) { try await uploader.run(savedThrough: at(400).date) }
    #expect(!events.withLock { $0 }.contains("upload.skipped"))
    #expect(try await uploader.state()?.nextPage == 0, "the cursor waits")
    #expect(try await uploader.status()?.lastError != nil)
    #expect(try await uploader.status()?.lastErrorStatus == nil, "the phone failed, not the server")
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)

    try FileManager.default.removeItem(at: renders)
    try FileManager.default.createDirectory(at: renders, withIntermediateDirectories: true)
    try await uploader.run(savedThrough: at(400).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").map(\.path)
    #expect(sent == ["/sources/limitless-pendant/speech/0"])
    #expect(try await uploader.state()?.nextPage == 60)
}

@Test func aFragmentWithdrawnPastTheCursorIsReadAgainAndItsPagesGo() async throws {
    let host = "behind-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<20)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(400).date)
    try await fixture.store(40..<60)
    try await uploader.run(savedThrough: at(400).date)
    let (first, second) = (RebuildServer.fragment(0), RebuildServer.fragment(40))
    // Pages 20 to 39 come late; the run that rewinds to them reads the listing, then stops before page 40.
    RebuildServer.hosts.withLock {
        $0[host]?.held = #"""
            {"handedOver":true,"blocks":[{"jobId":"\#(first)","pages":[[0,19]]},
             {"jobId":"\#(second)","pages":[[40,59]]}]}
            """#
        $0[host]?.failures["/sources/limitless-pendant/speech/20"] = [0]
    }
    try await fixture.store(20..<40)
    await #expect(throws: URLError.self) { try await uploader.run(savedThrough: at(400).date) }
    // The fragment at 40, past the cursor, is withdrawn: its pages are free again.
    let held = #"{"handedOver":true,"blocks":[{"jobId":"\#(first)","pages":[[0,19]]}]}"#
    RebuildServer.hosts.withLock { $0[host]?.held = held }
    try await uploader.withdrawn([("limitless-pendant", 40)])
    try await uploader.run(savedThrough: at(400).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.map { $0.path.split(separator: "/").last } == ["0", "40", "20", "20"])
    #expect(try metadata(try #require(sent.last).body)["pages"] as? [[Int]] == [[20, 59]])
    let queries = RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }
        .filter { $0.path.hasSuffix("/blocks") }.compactMap(\.query)
    #expect(queries == ["from=0", "from=20", "from=20"], "a rewind reads held pages from its cursor")
}

@Test func aWithdrawnFragmentsPagesGoAgainWithoutTheDictationAndAckIsUntouched() async throws {
    let host = "withdrawn-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let ackable = try await fixture.source.ackableIndex(deviceID: "limitless-pendant", startingAt: 0)
    let uploader = try makeUploader(fixture, host: host)
    // The Mac hasn't reported the dictation at 20 s yet: the fragment holds it (the server's gate waits).
    try await uploader.run(savedThrough: at(400).date)
    #expect(
        try metadata(
            try #require(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").first).body)[
                "pages"] as? [[Int]] == [[0, 59]])
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))
    // A page the cache fails to apply, as a kill before its cursor is saved: the uploader's cursor moved back already.
    RebuildServer.hosts.withLock { $0[host]?.feed = #"{"removed":[\#(withdrawal(0))]}"# }
    await #expect(throws: LibraryCacheError.malformedFeed) { try await driver.pull() }
    #expect(try await uploader.state()?.nextPage == 0)
    // One feed page brings the range and says the server withdrew the fragment; the run pulls it first.
    RebuildServer.hosts.withLock { $0[host]?.feed = dictationPage(at(20)..<at(30), withdrawn: [0]) }
    try await driver.run(status(at: 400))
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.count == 2)
    #expect(try metadata(sent[1].body)["pages"] as? [[Int]] == [[0, 19], [30, 59]], "the dictation stays out")
    #expect(try segments(sent[1].body) == [[base, base + 20_000], [base + 30_000, base + 60_000]])
    // Another source's removal moves nothing.
    try await uploader.withdrawn([("pendant-2", 0)])
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 2)
    // Uploads and withdrawals never reach the Pendant's pages: ACK reads the store alone.
    #expect(try await fixture.source.ackableIndex(deviceID: "limitless-pendant", startingAt: 0) == ackable)
    #expect(try await fixture.source.pages(deviceID: "limitless-pendant", from: 0, limit: 100).count == 60)
}

@Test func theFirstRunAfterTheHandoverWithNothingHeardYetWaitsForThePendant() async throws {
    let host = "unheard-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<60)
    let uploader = try makeUploader(fixture, host: host)
    // No saved-through from the Pendant's status yet: the speech may go on.
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    #expect(try await uploader.status()?.unsent == .seconds(60))
}

@Test func aPendingPressIsNeverRetiredBeforeAnalysisReachesItsPage() async throws {
    let host: String = "press-before-analysis-\(UUID().uuidString).test"
    let fixture: ScannerFixture = try ScannerFixture()
    // Store 10 one-second pages BEFORE analysis has run on them.
    try await persistPages(0..<10, in: fixture.source)
    let uploader: Uploader = try makeUploader(fixture, host: host)
    try await uploader.notePress(id: "press-1", at: at(6.4))

    // First upload pass runs while pages 0..<10 are stored (`newestStored` = 10s) but unanalyzed.
    // The press posts to the server, no speech uploads yet, and the press MUST stay pending for fragment cutting.
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "POST", "/sources/limitless-pendant/presses").count == 1)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)

    // Analysis finishes over continuous speech; with `savedThrough: nil`, only a still-pending press cuts page 6.
    await fixture.worker.run { _ in /* finish unanalyzed analysis pass */ }
    try await fixture.label(speech: [0..<10])
    try await uploader.run(savedThrough: nil)
    let sent: [(path: String, body: Data)] = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.count == 1, "press survived unanalyzed pass and cut speech through page 6")
    #expect(try metadata(sent[0].body)["pages"] as? [[Int]] == [[0, 6]])
}

@Test func anOmiShortPressPostsToTheOmiSourceWithMatchingIdAndTimestamp() async throws {
    let host = "omi-press-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline-omi.sqlite"),
        deviceID: DeviceKind.omi.deviceID, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload-omi"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true })
    let pressedAt = at(12.5)
    try await uploader.notePress(id: "omi-press-1", at: pressedAt)
    try await uploader.run(savedThrough: nil)

    let posted = RebuildServer.requests(host, "POST", "/sources/omi-pendant/presses")
    #expect(posted.count == 1)
    let body = try #require(JSONSerialization.jsonObject(with: posted[0].body) as? [String: Any])
    #expect(body["id"] as? String == "omi-press-1")
    #expect(body["pressedAt"] is String)
}

@Test(arguments: ["omi-live-test", "omi-ring-legacy"], [nil, false, true] as [Bool?])
func legacyLivePackedOmiRecordsUploadThroughTimelineAndClearNotOnTheMac(evidence: String, restored: Bool?) async throws
{
    let host = "omi-legacy-live-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let life = try await fixture.source.flashLife(deviceID: DeviceKind.omi.deviceID, evidence: evidence)
    let startSec: UInt32 = 1_760_000_000
    let start = CaptureInstant(millis: Int64(startSec) * 1000)
    func dictate(_ interval: Range<CaptureInstant>) async throws {
        if restored == true {
            let from = interval.lowerBound.date.formatted(.iso8601)
            let to = interval.upperBound.date.formatted(.iso8601)
            let row = #"{"id":"q1","startedAt":"\#(from)","endedAt":"\#(to)","isPhoneDictation":true}"#
            try await fixture.library.apply(feed: Data(#"{"cursor":"1","more":false,"quietRanges":[\#(row)]}"#.utf8)) {
                _ in /* unused */
            }
        } else {
            try await fixture.library.setQuiet(.dictation, interval)
        }
    }
    for seq in UInt64(0)..<30 {
        let sec = startSec + UInt32(seq / 10)
        let frames = (0..<5).map { _ in Data([0xB8] + [UInt8](repeating: 0x2A, count: 39)) }
        let (records, rejected) = OmiRecord.pack(timestampSeconds: sec, frames: frames)
        #expect(rejected == 0 && records.count == 1)
        let raw = RawPage(
            key: PageKey(deviceID: DeviceKind.omi.deviceID, index: life.base + seq),
            session: 0, deviceTimeMillis: Int64(sec) * 1000, payload: records[0],
            receivedAt: Date(timeIntervalSince1970: Double(sec) + 0.1))
        _ = try await fixture.source.persist(raw)
    }
    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline-omi-live.sqlite"),
        deviceID: DeviceKind.omi.deviceID, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload-omi-live"), flushes: false, rendersAudio: false,
        canRunHeavyWork: { true })
    await fixture.worker.run { try await scanner.index($0) }
    for var segment in try fixture.derived.manifest(deviceID: DeviceKind.omi.deviceID).segments {
        segment.windows = [
            StoredWindow(
                ActivityWindow(
                    interval: segment.interval, activity: .speech, confidence: 0.9, analyzer: "test"))
        ]
        try fixture.derived.write(segment)
        try await scanner.index(segment)
    }

    let timeline = try await scanner.scan()
    let speech = start..<start.advanced(by: 3000)
    #expect(try await timeline.kept(in: speech) == [speech])
    if restored != nil { try await dictate(start.advanced(by: -60_000)..<start.advanced(by: -50_000)) }

    // Saved-through 10 s after the last record (matching published durable frontier) closes and uploads the fragment.
    let frontier = Date(timeIntervalSince1970: Double(startSec + 10))
    try await uploader.run(savedThrough: frontier, savedPage: life.base + 29)
    let sent = RebuildServer.requests(host, "PUT", "/sources/omi-pendant/speech/")
    #expect(sent.count == 1)
    let uploadStatus = try #require(try await uploader.status())
    let held = whatIsNotOnTheMac(
        backlog: Observed(Backlog(pages: 0, estimatedDuration: .zero, savedPage: life.base + 29), at: frontier),
        uploads: uploadStatus, now: frontier)
    #expect(held.isEmpty)

    // The same pages are still filtered when the quiet range actually overlaps their placement.
    try await dictate(start.advanced(by: 1000)..<start.advanced(by: 2000))
    let outside = [start..<start.advanced(by: 1000), start.advanced(by: 2000)..<speech.upperBound]
    #expect(try await timeline.kept(in: speech) == outside)
}

@Test func aFreshUploadDatabaseHasTheCurrentTablesAtTheShippedVersion() throws {
    let path = FileManager.default.temporaryDirectory.appending(path: "upload-\(UUID().uuidString).sqlite").path
    let db = try SQLite(path: path)
    try db.migrate(Uploader.migrations, tooNew: UploadError.unknownSchemaVersion, flushes: false)
    #expect(try db.userVersion() == 5, "a file already at 5 runs nothing")
    let tables = try db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name") { $0.text(0) }
    #expect(tables == ["backup", "pending_presses", "sources"])
}

@Test func pressResetFencesOldEnqueuesAndKeepsUploadCursor() async throws {
    let fixture = try ScannerFixture()
    let host = "press-reset-\(UUID().uuidString).test"
    let directory = fixture.directory.appending(path: "upload")
    let fence = PairingFence()
    let server = try #require(URL(string: "https://example.test"))
    let client = try #require(fence.client(.init(server: server)))
    let old = try Uploader(source: fixture.source, scanner: try fixture.scanner(), client: client, directory: directory)
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: nil)
    let before = try #require(try await uploader.status())
    try await old.notePress(id: "old", at: at(1))
    fence.advance()
    try await Uploader.resetServerState(in: directory, pressesOnly: true)
    await #expect(throws: CancellationError.self) { try await old.notePress(id: "late", at: at(2)) }
    #expect(try await uploader.status() == before)
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "POST", "/sources/limitless-pendant/presses").isEmpty)
}
