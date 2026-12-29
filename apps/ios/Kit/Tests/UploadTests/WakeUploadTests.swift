import AudioPipeline
import CaptureTypes
import Foundation
import Glance
@testable import ServerAPI
import Synchronization
import Testing
import Timeline
@testable import Upload
import Wire

/// In the background a fragment is followed by a rest as long as it took; while a "Hey Life" wake is open the next one
/// goes at once, so the wake's words are not held behind the rest (21 Dec 2026: a 4 s rest after a 4 s send).
@Test(arguments: [false, true]) func aWakeSendsFragmentsWithoutTheBackgroundRest(isHurried: Bool) async throws {
    let host = "hurry-\(isHurried)-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let rests = Mutex(0)
    let uploader = try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        inBackground: { true }, canRunHeavyWork: { true }, canSendSpeech: { true },
        rest: { _ in rests.withLock { $0 += 1 } })
    if isHurried { await uploader.hurry(until: .now + .seconds(60)) }
    try await uploader.run(savedThrough: at(400).date)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
    #expect(rests.withLock { $0 } == (isHurried ? 0 : 1))
}

/// A "Hey Life" wake inside continuous speech: the speech before its greeting goes on its own, and his ask goes at his
/// end of speech, neither waiting for heard-through (entry 326, 21 Dec 2026: one 54 s fragment, held for a pause).
@Test func aWakesCutsSendItsAskWithoutWaitingForHeardThrough() async throws {
    let host = "wake-cuts-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let uploader = try makeUploader(fixture, host: host)
    // Nothing heard yet from the Pendant's status: without a cut, speech still going on waits.
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").isEmpty)
    await uploader.noteCut(at: at(3))
    await uploader.noteCut(at: at(8.4))
    try await uploader.run(savedThrough: nil)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 2]], [[3, 8]]])
    #expect(await uploader.cutInstants.isEmpty, "both did their work")
    // The speech after his ask waits for the normal rules.
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 2)
}

/// "Hey" on a page the analyzers call quiet, sent past before the next page's speech was known (29 Dec 2026).
@Test func theQuietPageBeforeNewSpeechStillGoesWithIt() async throws {
    let host = "lead-in-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<3)
    try await fixture.label(speech: [])
    let uploader = try makeUploader(fixture, host: host)
    try await uploader.run(savedThrough: at(3).date)
    try await fixture.store(3..<6)
    try await fixture.label(speech: [3..<6])
    try await uploader.run(savedThrough: at(400).date)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[2, 5]]])
}

/// A lead cut landing on an exact page boundary retires once the page before it went and never slices the next page.
@Test func aBoundaryLeadCutRetiresWithoutSplittingTheNextPage() async throws {
    let host = "wake-boundary-cut-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    let uploader = try makeUploader(fixture, host: host)
    await uploader.noteCut(at: at(3))
    try await uploader.run(savedThrough: nil)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 2]]])
    #expect(await uploader.cutInstants.isEmpty)
    try await uploader.run(savedThrough: nil)
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/").count == 1)
}

/// A computer on Life 0.15 or 0.17 answers a "Hey Life" ask's live words as text alone: they still show.
@Test func liveWordsFromAnOlderComputerHaveNoTimes() async throws {
    let host = "live-words-older-\(UUID().uuidString).test"
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].heyLifeWords = #"{"text":"Hey Life, check my flights"}"#
    }
    let from = Date(timeIntervalSince1970: 1_800_000_000)
    let heard = try await RebuildServer.client(host).heyLifeWords(Data([0]), from: from, to: from + 2)
    #expect(heard.text == "Hey Life, check my flights")
    #expect(heard.words == nil)
}

/// While ordinary archive speech uploads are outstanding, a seeded live preview still starts and returns over its
/// independent `/dictation/hey-life` endpoint without reordering or losing ordinary archive uploads.
@Test(.timeLimit(.minutes(1))) func livePreviewStartsWhileOrdinaryArchiveUploadsAreOutstanding() async throws {
    let host = "live-preview-backlog-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let client = RebuildServer.client(host)
    let uploader = try makeUploader(fixture, host: host)

    // Hold the ordinary archive fragment upload so archive backlog stays in flight.
    let archivePrefix = "/sources/limitless-pendant/speech/"
    RebuildServer.hold(host, archivePrefix)
    let archiveTask = Task { try await uploader.run(savedThrough: at(400).date) }
    await RebuildServer.waitForRequest(host, "PUT", archivePrefix)

    // While archive upload is blocked, a live triggering page arrives and seeds HeyLifeLiveWords.
    let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
    let live = HeyLifeLiveWords(every: .seconds(5))
    let packets = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 50)
    live.observe(
        packets: packets,
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(-0.5).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(0.5),
        pageIndex: 100)
    let ask = UUID()
    let previewWords = Mutex<[String]>([])
    live.follow(
        listening: ask,
        since: wakeAt,
        hear: { ogg, from, endDate, isContinuation in
            do {
                return .words(
                    try await client.heyLifeWords(ogg, from: from, to: endDate, isContinuation: isContinuation).text)
            } catch {
                return .held
            }
        },
        words: { preview in previewWords.withLock { $0.append(preview.words) } })

    await RebuildServer.waitForRequest(host, "POST", "/dictation/hey-life")
    for _ in 0..<400 where previewWords.withLock({ $0.isEmpty }) {
        try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(previewWords.withLock { $0 } == ["Hey Life, check my flights"])
    // Ordinary archive upload is still outstanding; timeline sentThrough has not advanced yet.
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").isEmpty)

    live.follow(listening: nil, since: nil, hear: { _, _, _, _ in .stop }, words: { _ in _ = () })
    // Release the archive upload and verify ordinary pages finish cleanly and contiguously.
    RebuildServer.release(host, archivePrefix)
    try await archiveTask.value
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 14]]])
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").count == 1)
}

/// While ordinary archive speech uploads are held, an initial short question fully inside the triggering page still
/// reaches `/dictation/hey-life/verified` with its exact trimmed snapshot and conservative Mac bounds, even with no
/// preview hearing, and releases archive uploads cleanly and contiguously afterward.
@Test(.timeLimit(.minutes(1))) func initialShortQuestionReachesVerifierWhileArchiveUploadIsHeld() async throws {
    let host = "live-verified-backlog-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<15)
    let client = RebuildServer.client(host)
    let uploader = try makeUploader(fixture, host: host)

    // Hold the ordinary archive speech upload so archive backlog stays in flight.
    let archivePrefix = "/sources/limitless-pendant/speech/"
    RebuildServer.hold(host, archivePrefix)
    let archiveTask = Task { try await uploader.run(savedThrough: at(400).date) }
    await RebuildServer.waitForRequest(host, "PUT", archivePrefix)

    // Single triggering page containing pre-wake preamble + short question [wakeAt - 2.20 s, wakeAt + 0.44 s],
    // received at wakeAt + 0.64 s; preview cadence is slow so no preview ever arrives.
    let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
    let triggerStart = wakeAt.addingTimeInterval(-2.20)
    let triggerReceived = wakeAt.addingTimeInterval(0.64)
    let live = HeyLifeLiveWords(every: .seconds(60))
    let packets = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 132)
    live.observe(
        packets: packets,
        deviceTimeMillis: Int64((triggerStart.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: triggerReceived,
        pageIndex: 200)
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: { _, _, _, _ in .held }, words: { _ in _ = () })
    live.follow(listening: nil, since: nil, hear: { _, _, _, _ in .held }, words: { _ in _ = () })

    let retained = try #require(live.retainedAudio(for: ask))
    let expectedOgg = try #require(try DictationRecording.oggOpus(pendantPackets: retained.packets))
    let verified = await live.verifiedWords(ask: ask, within: .seconds(5)) { ogg, from, endDate in
        do {
            return try await client.heyLifeVerifiedWords(ogg, from: from, to: endDate).text
        } catch {
            return nil
        }
    }
    #expect(verified?.text == "Hey Life, check my flights")
    let verifiedRequests = RebuildServer.recordedRequests(host, "POST", "/dictation/hey-life/verified")
    #expect(verifiedRequests.count == 1)
    let request = try #require(verifiedRequests.first)
    #expect(request.body == expectedOgg)
    let queryItems = URLComponents(string: "https://\(host)\(request.path)?\(request.query ?? "")")?.queryItems ?? []
    let fromParam = queryItems.first { $0.name == "from" }?.value
    let toParam = queryItems.first { $0.name == "to" }?.value
    #expect(fromParam == wakeAt.addingTimeInterval(-1.50).formatted(.wire))
    #expect(toParam == triggerReceived.formatted(.wire))
    // Archive upload is still held; timeline sentThrough has not advanced yet.
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").isEmpty)

    // Release archive upload and verify ordinary pages finish contiguously with no page loss.
    RebuildServer.release(host, archivePrefix)
    try await archiveTask.value
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 14]]])
    #expect(RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/timeline").count == 1)
}

/// Greeting + 1.1 s pause + question produces one cut and uploads as a single speech fragment (one job).
@Test(.timeLimit(.minutes(1))) func greetingAPauseThenAQuestionUploadsAsOneJob() async throws {
    let host = "greeting-pause-one-job-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    let uploader = try makeUploader(fixture, host: host)

    // Wake spans 0..1.5 s; greeting 0..1.2 s, 1.1 s pause (1.2..2.3 s), question 2.3..4.3 s, then quiet.
    let wakeStart = at(0).date
    var speechEnd = HeyLifeSpeechEnd(after: wakeStart)
    let loud = 0.8
    let quiet = 0.05
    #expect(speechEnd.heard(start: at(0).date, levels: (0..<15).map { $0 < 12 ? loud : quiet }) == nil)
    #expect(speechEnd.heard(start: at(1.5).date, levels: (0..<15).map { $0 >= 8 ? loud : quiet }) == nil)
    #expect(speechEnd.heard(start: at(3.0).date, levels: (0..<15).map { $0 < 13 ? loud : quiet }) == nil)
    let ended = speechEnd.heard(start: at(4.5).date, levels: Array(repeating: quiet, count: 15))
    let cut = try #require(ended)

    await uploader.noteCut(at: CaptureInstant(cut).advanced(by: SpeechPolicy().paddingMillis))
    try await uploader.run(savedThrough: nil)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.count == 1)
    #expect(try sent.map { try metadata($0.body)["pages"] as? [[Int]] } == [[[0, 5]]])
}

/// A whole short question ending 340 ms after wake.end (sub-1.5 s sample) ends at the quiet, receives `no_clean_sample`
/// from `/dictation/hey-life/verified` (no auto-send), and falls back cleanly to the normal spoken upload cut.
@Test(.timeLimit(.minutes(1))) func shortTail340msEndsWithNoCleanSampleSpokenFallback() async throws {
    let host = "short-tail-fallback-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<10)
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].heyLifeVerified = #"{"text":null,"why":"no_clean_sample"}"#
    }
    let client = RebuildServer.client(host)
    let uploader = try makeUploader(fixture, host: host)

    // Wake spans 0..1.5 s; short question 0.5..1.84 s (340 ms tail past wake.end), then quiet.
    let wakeStart = at(0).date
    var speechEnd = HeyLifeSpeechEnd(after: wakeStart)
    let loud = 0.8
    let quiet = 0.05
    #expect(speechEnd.heard(start: at(0).date, levels: (0..<15).map { $0 >= 5 ? loud : quiet }) == nil)
    #expect(speechEnd.heard(start: at(1.5).date, levels: Array(repeating: loud, count: 4), duration: 0.34) == nil)
    #expect(speechEnd.heard(start: at(1.84).date, levels: Array(repeating: quiet, count: 12), duration: 1.16) == nil)
    let ended = speechEnd.heard(start: at(3.0).date, levels: Array(repeating: quiet, count: 15))
    let cut = try #require(ended)

    // Seed HeyLifeLiveWords with the retained audio and verify: server returns no_clean_sample -> nil (no auto-send).
    let live = HeyLifeLiveWords(every: .seconds(60))
    let packets = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 92)
    live.observe(
        packets: packets,
        deviceTimeMillis: Int64((wakeStart.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: at(1.84).date,
        pageIndex: 300)
    let askId = UUID()
    live.follow(listening: askId, since: wakeStart, hear: { _, _, _, _ in .held }, words: { _ in _ = () })
    let verdictWhy = Mutex<String?>(nil)
    let verified = await live.verifiedWords(ask: askId, within: .seconds(5)) { ogg, from, to in
        do {
            let verdict = try await client.heyLifeVerifiedWords(ogg, from: from, to: to)
            verdictWhy.withLock { $0 = verdict.why }
            return verdict.text
        } catch {
            return nil
        }
    }
    #expect(verified == nil)
    #expect(verdictWhy.withLock { $0 } == "no_clean_sample")

    // Normal spoken fallback: the cut still sends the fragment without waiting for heard-through.
    await uploader.noteCut(at: CaptureInstant(cut).advanced(by: SpeechPolicy().paddingMillis))
    try await uploader.run(savedThrough: nil)
    let sent = RebuildServer.requests(host, "PUT", "/sources/limitless-pendant/speech/")
    #expect(sent.count == 1)
}
