@testable import AudioPipeline
import Foundation
import Library
import PendantProtocol
import SourceStore
import Synchronization
import Testing
import Timeline
@testable import Upload

// Synthetic tests for active in-memory dictation & playback/feed quiet-range suppression of "Hey Life" wakes and
// live preview/verified fast path.

private func makeLibrary() throws -> LibraryStore {
    let dir = URL.temporaryDirectory.appending(path: "dictation-wake-\(UUID())", directoryHint: .isDirectory)
    return try LibraryStore(directory: dir, flushes: false)
}

private func packets(_ count: Int, marker: UInt8 = 0xFE) -> [Data] {
    Array(repeating: Data([0xF8, 0xFF, marker]), count: count)
}

private final class DictationFlag: Sendable {
    private let state: Mutex<Bool>
    init(_ initial: Bool = false) { state = Mutex(initial) }
    var isOn: Bool {
        get { state.withLock { $0 } }
        set { state.withLock { $0 = newValue } }
    }
}

private func wakeQuietCheck(
    for library: LibraryStore, isDictating: DictationFlag
) -> @Sendable (Range<CaptureInstant>, Date) async -> Bool {
    { range, _ in
        if isDictating.isOn || library.isQuietNow(overlapping: range) { return true }
        do {
            return try await library.isQuiet(overlapping: range)
        } catch {
            return true
        }
    }
}

private func liveWordsGuard(for library: LibraryStore, isDictating: DictationFlag) -> HeyLifeLiveWords.QuietGuard {
    HeyLifeLiveWords.QuietGuard(
        isActiveDictation: { _ in isDictating.isOn },
        quietRanges: { library.recentQuietRanges(overlapping: $0) })
}

private enum WakeOutcome: Equatable {
    case rejected
    case suppressed(start: Date, end: Date)
    case fire(start: Date, end: Date)
}

/// Runs the exact production wake-gating path used by `HeyLifeDetector`: `candidate` -> `isQuiet` -> `accept`.
private func evaluateWake(
    _ gate: inout HeyLifeWakeGate,
    score: Float,
    threshold: Float,
    deviceTimeMillis: Int64,
    packetCount: Int,
    receivedAt: Date,
    now: Date,
    isQuiet: @Sendable (Range<CaptureInstant>, Date) async -> Bool
) async -> WakeOutcome {
    guard
        let candidate = gate.candidate(
            score: score, threshold: threshold, deviceTimeMillis: deviceTimeMillis, packetCount: packetCount,
            receivedAt: receivedAt)
    else { return .rejected }
    if await isQuiet(candidate.range, now) {
        return .suppressed(start: candidate.start, end: candidate.end)
    }
    gate.accept(candidate)
    return .fire(start: candidate.start, end: candidate.end)
}

private final class InFlightVerifyGate: Sendable {
    private struct State {
        var started = false
        var startWaiter: CheckedContinuation<Void, Never>?
        var releaseValue: String??
        var releaseWaiter: CheckedContinuation<String?, Never>?
    }

    private let state = Mutex<State>(State())

    func waitUntilStarted() async {
        await withCheckedContinuation { continuation in
            let alreadyStarted: Bool = state.withLock { state in
                if state.started { return true }
                state.startWaiter = continuation
                return false
            }
            if alreadyStarted { continuation.resume() }
        }
    }

    func finish(with value: String?) {
        let waiter: CheckedContinuation<String?, Never>? = state.withLock { state in
            state.releaseValue = value
            let w = state.releaseWaiter
            state.releaseWaiter = nil
            return w
        }
        waiter?.resume(returning: value)
    }

    var verify: HeyLifeLiveWords.Verify {
        { _, _, _ in
            let startWaiter: CheckedContinuation<Void, Never>? = self.state.withLock { state in
                state.started = true
                let w = state.startWaiter
                state.startWaiter = nil
                return w
            }
            startWaiter?.resume()
            return await withCheckedContinuation { continuation in
                let ready: String?? = self.state.withLock { state in
                    if let value = state.releaseValue { return value }
                    state.releaseWaiter = continuation
                    return nil
                }
                if let ready { continuation.resume(returning: ready) }
            }
        }
    }
}

@Test func activeDictationSuppressesWakesWithoutConsumingRefractoryAndReleasesImmediately() async throws {
    let library = try makeLibrary()
    let isDictating = DictationFlag(false)
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: library, isDictating: isDictating)

    isDictating.isOn = true

    // 1. Overlapping candidate during active dictation is suppressed and leaves refractory untouched.
    let activeDecision = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(101).millis, packetCount: 50,
        receivedAt: at(102).date, now: at(102).date, isQuiet: isQuiet)
    guard case .suppressed = activeDecision else {
        Issue.record("Expected active dictation wake to be suppressed, got \(activeDecision)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)

    // 2. Unclocked page during active dictation is suppressed too.
    let unclockedDecision = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: 0, packetCount: 50,
        receivedAt: at(103).date, now: at(103).date, isQuiet: isQuiet)
    guard case .suppressed = unclockedDecision else {
        Issue.record("Expected unclocked active-dictation wake to be suppressed, got \(unclockedDecision)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)

    // 3. Once active dictation ends, a prompt wake fires without writing any quiet range.
    isDictating.isOn = false
    let genuine = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(104).millis, packetCount: 50,
        receivedAt: at(105).date, now: at(105).date, isQuiet: isQuiet)
    guard case .fire = genuine else {
        Issue.record("Expected wake after dictation ends to fire, got \(genuine)")
        return
    }
}

@Test func feedQuietRangesAndPlaybackSuppressWakesBeyondMirrorWindow() async throws {
    let fixture = try ScannerFixture()
    try await fixture.source.recordClockSync(
        ClockSync(firstPageIndex: 30, phoneMillis: base + 30_000, deviceMillisBeforeSet: base + 30_000),
        deviceID: "limitless-pendant")
    try await fixture.store(0..<30)
    let isDictating = DictationFlag(false)
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: fixture.library, isDictating: isDictating)

    // 1. Playback quiet range [8 s, 14 s) suppresses both live wake and archive scanner kept audio.
    try await fixture.library.setQuiet(.playback, at(8)..<at(14))
    let kept = try await fixture.scanner().scan().kept(in: at(0)..<at(30))
    #expect(kept == [at(0)..<at(8), at(14)..<at(30)])
    let delayedPlayback = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(10).millis, packetCount: 50,
        receivedAt: at(25).date, now: at(25).date, isQuiet: isQuiet)
    guard case .suppressed = delayedPlayback else {
        Issue.record("Expected playback quiet range to suppress wake, got \(delayedPlayback)")
        return
    }

    // 2. Feed quiet range suppresses live wake and updates feed mirror.
    let feedJSON = """
        {"cursor":"1","more":false,"quietRanges":[{"id":"q-play","startedAt":"\(at(40).date.formatted(.iso8601))","endedAt":"\(at(46).date.formatted(.iso8601))"}]}
        """
    try await fixture.library.apply(feed: Data(feedJSON.utf8)) { _ in _ = () }
    #expect(fixture.library.hasRecentQuietRange(overlapping: at(41)..<at(42)))
    #expect(fixture.library.recentQuietRanges(overlapping: at(41)..<at(42)) == [at(40)..<at(46)])
    let feedOverlap = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(42).millis, packetCount: 50,
        receivedAt: at(48).date, now: at(48).date, isQuiet: isQuiet)
    guard case .suppressed = feedOverlap else {
        Issue.record("Expected feed quiet range to suppress wake, got \(feedOverlap)")
        return
    }

    // 3. Late candidate overlapping an older playback quiet range pushed past the 64-entry RAM mirror is caught via SQLite.
    for i in 0..<70 {
        let offset = 200.0 + Double(i) * 10.0
        try await fixture.library.setQuiet(.playback, at(offset)..<at(offset + 2))
    }
    #expect(!fixture.library.hasRecentQuietRange(overlapping: at(10)..<at(11)))
    let veryLate = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(10).millis, packetCount: 50,
        receivedAt: at(1_000).date, now: at(1_000).date, isQuiet: isQuiet)
    guard case .suppressed = veryLate else {
        Issue.record("Expected late candidate past RAM mirror window to be suppressed via SQLite, got \(veryLate)")
        return
    }
}

@Test func strippingQuietAudioNeverJoinsSeparatePiecesOrTruncatesAutomaticInstruction() async throws {
    let library = try makeLibrary()
    let isDictating = DictationFlag(false)
    let live = HeyLifeLiveWords(every: .seconds(60))
    live.setQuietGuard(liveWordsGuard(for: library, isDictating: isDictating))

    let verifyCalls = Mutex<Int>(0)
    let verify: HeyLifeLiveWords.Verify = { _, _, _ in
        verifyCalls.withLock { $0 += 1 }
        return "Hey Life, send it"
    }
    let hear: HeyLifeLiveWords.Hear = { _, _, _, _ in .held }

    // 1. Wide interior quiet range [82 s, 85 s) stripped between [80 s, 82 s) and [85 s, 87 s) -> never joined.
    let wideAsk = UUID()
    live.follow(listening: wideAsk, since: at(80).date, hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(100), deviceTimeMillis: at(80).millis, receivedAt: at(82).date, pageIndex: 1)
    live.observe(packets: packets(150), deviceTimeMillis: at(82).millis, receivedAt: at(85).date, pageIndex: 2)
    live.observe(packets: packets(100), deviceTimeMillis: at(85).millis, receivedAt: at(87).date, pageIndex: 3)
    try await library.setQuiet(.playback, at(82)..<at(85))
    #expect(await live.verifiedWords(ask: wideAsk, within: .seconds(5), verify: verify) == nil)
    #expect(verifyCalls.withLock { $0 } == 0)

    // 2. Single-packet (20 ms) interior quiet range [91.00 s, 91.02 s) stripped inside a single page [90 s, 92 s):
    //    even though left..right gap is only 20 ms (<= packetMillis), stripping quiet audio MUST NEVER join pieces!
    try await library.setQuiet(.playback, at(91.00)..<at(91.02))
    let tinyGapAsk = UUID()
    live.observe(packets: packets(100), deviceTimeMillis: at(90).millis, receivedAt: at(92).date, pageIndex: 4)
    live.follow(listening: tinyGapAsk, since: at(90).date, hear: hear, words: { _ in _ = () })
    #expect(await live.verifiedWords(ask: tinyGapAsk, within: .seconds(5), verify: verify) == nil)
    #expect(verifyCalls.withLock { $0 } == 0)

    // 3. Retroactive playback quiet range stripping the suffix of an utterance -> never auto-sends a truncated instruction.
    let truncatedAsk = UUID()
    live.follow(listening: truncatedAsk, since: at(100).date, hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(150), deviceTimeMillis: at(100).millis, receivedAt: at(103).date, pageIndex: 5)
    try await library.setQuiet(.playback, at(102)..<at(108))
    #expect(await live.verifiedWords(ask: truncatedAsk, within: .seconds(5), verify: verify) == nil)
    #expect(verifyCalls.withLock { $0 } == 0)

    // 4. Late in-flight verification verdict is dropped if phone dictation opens while /verified is in flight.
    let inFlightAsk = UUID()
    live.follow(listening: inFlightAsk, since: at(120).date, hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(100), deviceTimeMillis: at(120).millis, receivedAt: at(122).date, pageIndex: 6)
    let gate = InFlightVerifyGate()
    let verifyTask = Task { await live.verifiedWords(ask: inFlightAsk, within: .seconds(5), verify: gate.verify) }
    await gate.waitUntilStarted()
    isDictating.isOn = true
    gate.finish(with: "Hey Life, late verdict during dictation")
    #expect(await verifyTask.value == nil)
    live.reset()
}
