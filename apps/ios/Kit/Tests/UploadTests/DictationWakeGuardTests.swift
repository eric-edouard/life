@testable import AudioPipeline
import FieldDictation
import Foundation
import Glance
import Library
import LifeWire
import PendantProtocol
@testable import ServerAPI
import SourceStore
import Synchronization
import Testing
import Timeline
@testable import Upload

// Synthetic tests for phone dictation & quiet-range suppression of "Hey Life" wakes, live preview/verified fast path,
// open continuation/pre-roll, same-wake uncovered re-hear, gap safety, refractory preservation, cancel/failure paths,
// and all phone dictation providers.

private let wakePadMillis: Int64 = 2_000
private let dictationCapMillis: Int64 = DictationRecording.capMillis

private func makeLibrary() throws -> LibraryStore {
    let dir = URL.temporaryDirectory.appending(path: "dictation-wake-\(UUID())", directoryHint: .isDirectory)
    return try LibraryStore(directory: dir, flushes: false)
}

private func packets(_ count: Int, marker: UInt8 = 0xFE) -> [Data] {
    Array(repeating: Data([0xF8, 0xFF, marker]), count: count)
}

private func paddedRange(start: CaptureInstant, end: CaptureInstant) -> Range<CaptureInstant> {
    start.advanced(by: -wakePadMillis)..<end.advanced(by: wakePadMillis)
}

private func wakeQuietCheck(for library: LibraryStore) -> @Sendable (Range<CaptureInstant>, Date) async -> Bool {
    { range, now in
        if library.isQuietOrDictatingNow(overlapping: range, at: now) { return true }
        do {
            return try await library.isQuietOrDictating(overlapping: range, at: now)
        } catch {
            return true
        }
    }
}

private func liveWordsGuard(for library: LibraryStore) -> HeyLifeLiveWords.QuietGuard {
    HeyLifeLiveWords.QuietGuard(
        isActiveDictation: { library.hasActiveDictation(at: $0) },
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

    func finish(with text: String?) {
        let waiter: CheckedContinuation<String?, Never>? = state.withLock { state in
            state.releaseValue = .some(text)
            let current = state.releaseWaiter
            state.releaseWaiter = nil
            return current
        }
        waiter?.resume(returning: text)
    }

    var verify: HeyLifeLiveWords.Verify {
        { [self] _, _, _ in
            let startWaiter: CheckedContinuation<Void, Never>? = state.withLock { state in
                state.started = true
                let waiter = state.startWaiter
                state.startWaiter = nil
                return waiter
            }
            startWaiter?.resume()
            return await withCheckedContinuation { continuation in
                let immediate: String?? = state.withLock { state in
                    if let ready = state.releaseValue { return ready }
                    state.releaseWaiter = continuation
                    return nil
                }
                if let immediate { continuation.resume(returning: immediate) }
            }
        }
    }
}

@Test func activeDictationSuppressesOverlappingAndPreDictationWakesWithoutConsumingRefractory() async throws {
    let library = try makeLibrary()
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: library)

    // Dictation starts at t = 100 s: padded open interval [98 s, 702 s).
    try await library.setQuiet(
        .dictation, paddedRange(start: at(100), end: at(100).advanced(by: dictationCapMillis)), open: true)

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

    // 2. Even a delayed pre-dictation page arriving while the mic is actively open is suppressed.
    let preDictationWhileOpen = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(94).millis, packetCount: 50,
        receivedAt: at(102.5).date, now: at(102.5).date, isQuiet: isQuiet)
    guard case .suppressed = preDictationWhileOpen else {
        Issue.record("Expected active mic to suppress late pre-dictation wake, got \(preDictationWhileOpen)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)

    // 3. Unclocked page during active dictation falls back to receivedAt and is suppressed.
    let unclockedDecision = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: 0, packetCount: 50,
        receivedAt: at(103).date, now: at(103).date, isQuiet: isQuiet)
    guard case .suppressed = unclockedDecision else {
        Issue.record("Expected unclocked active-dictation wake to be suppressed, got \(unclockedDecision)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)
}

@Test func delayedWakeAfterCloseAndBeyondMirrorWindowIsSuppressedWhilePromptNextWakeFires() async throws {
    let library = try makeLibrary()
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: library)

    // Dictation ran [100 s, 104 s): closed padded interval [98 s, 106 s).
    try await library.setQuiet(
        .dictation, paddedRange(start: at(100), end: at(100).advanced(by: dictationCapMillis)), open: true)
    try await library.closeDictation(paddedRange(start: at(100), end: at(104)), at: at(104).date)
    #expect(!library.hasActiveDictation(at: at(104.5).date))

    // 1. Delayed BLE page from during dictation arrives 10 s later: still overlaps [98 s, 106 s) -> suppressed.
    let delayed = await evaluateWake(
        &gate, score: 0.98, threshold: 0.94,
        deviceTimeMillis: at(102).millis, packetCount: 50,
        receivedAt: at(114).date, now: at(114).date, isQuiet: isQuiet)
    guard case .suppressed = delayed else {
        Issue.record("Expected delayed overlap after closeDictation to be suppressed, got \(delayed)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)

    // 2. Candidate right inside the 2 s post-pad (page [104.5 s, 105.5 s), wake [104.0 s, 105.5 s)): suppressed
    //    without consuming the 2 s detector refractory window.
    let edgeSuppressed = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(104.5).millis, packetCount: 50,
        receivedAt: at(105.5).date, now: at(105.5).date, isQuiet: isQuiet)
    guard case .suppressed = edgeSuppressed else {
        Issue.record("Expected edge-overlapping candidate to be suppressed, got \(edgeSuppressed)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)

    // 3. Genuine wake immediately after the quiet interval ends (page [106.5 s, 107.5 s), wake [106.0 s, 107.5 s))
    //    arrives only 1.5 s after a suppressed page at 105.0 s: fires promptly because suppressed did not consume refractory.
    let edgeSuppressedLate = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(105.0).millis, packetCount: 50,
        receivedAt: at(106.0).date, now: at(106.0).date, isQuiet: isQuiet)
    guard case .suppressed = edgeSuppressedLate else {
        Issue.record("Expected 105.0..106.0 candidate to be suppressed, got \(edgeSuppressedLate)")
        return
    }
    let genuine = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(106.5).millis, packetCount: 50,
        receivedAt: at(107.5).date, now: at(107.5).date, isQuiet: isQuiet)
    guard case .fire(let start, let end) = genuine else {
        Issue.record("Expected prompt genuine wake right after quiet interval, got \(genuine)")
        return
    }
    #expect(start == at(106.0).date && end == at(107.5).date)
    #expect(gate.lastCandidateMillis == at(106.5).millis)

    // 4. Genuine refractory still throttles a second genuine candidate within 2 s.
    let throttled = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(107.5).millis, packetCount: 50,
        receivedAt: at(108.5).date, now: at(108.5).date, isQuiet: isQuiet)
    #expect(throttled == .rejected)

    // 5. Late candidate overlapping an older quiet range pushed out of the 64-entry RAM mirror is still caught by SQLite.
    gate.reset()
    for i in 0..<70 {
        let offset = 200.0 + Double(i) * 10.0
        try await library.setQuiet(.playback, at(offset)..<at(offset + 2))
    }
    #expect(!library.hasRecentQuietRange(overlapping: at(101.5)..<at(103.0)))
    let veryLate = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(102).millis, packetCount: 50,
        receivedAt: at(1_000).date, now: at(1_000).date, isQuiet: isQuiet)
    guard case .suppressed = veryLate else {
        Issue.record("Expected late candidate past RAM mirror window to be suppressed via SQLite, got \(veryLate)")
        return
    }
    #expect(gate.lastCandidateMillis == nil)
}

@Test func cancelFailureAndCrashRecoveryShrinkOrClearDictationAndPreserveNextWake() async throws {
    let library = try makeLibrary()
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: library)

    // 1. Pre-setQuiet failure (e.g. mic permission denied / preflight failure): no quiet row written -> wake fires.
    let beforeAnyDictation = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(50).millis, packetCount: 50,
        receivedAt: at(51).date, now: at(51).date, isQuiet: isQuiet)
    guard case .fire = beforeAnyDictation else {
        Issue.record("Expected wake to fire when start failed before setQuiet, got \(beforeAnyDictation)")
        return
    }
    gate.reset()

    // 2. Post-setQuiet failure or immediate cancel at t = 100 s: closeDictation shrinks 10-min cap to [98 s, 102 s).
    try await library.setQuiet(
        .dictation, paddedRange(start: at(100), end: at(100).advanced(by: dictationCapMillis)), open: true)
    try await library.closeDictation(paddedRange(start: at(100), end: at(100)), at: at(100.1).date)
    let duringFailedWindow = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(100.5).millis, packetCount: 50,
        receivedAt: at(101.5).date, now: at(101.5).date, isQuiet: isQuiet)
    guard case .suppressed = duringFailedWindow else {
        Issue.record("Expected wake inside shrunk failed-start pad to be suppressed, got \(duringFailedWindow)")
        return
    }
    let afterFailedWindow = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(102.5).millis, packetCount: 50,
        receivedAt: at(103.5).date, now: at(103.5).date, isQuiet: isQuiet)
    guard case .fire = afterFailedWindow else {
        Issue.record("Expected wake after shrunk failed-start pad to fire, got \(afterFailedWindow)")
        return
    }
    gate.reset()

    // 3. Stale crash-left open dictation from 1 hour ago does not block a current wake even before recovery runs;
    //    after closeInterruptedDictations(), its capped range stays closed and queued for sync.
    let staleStart = at(-3600)
    try await library.setQuiet(
        .dictation, paddedRange(start: staleStart, end: staleStart.advanced(by: dictationCapMillis)), open: true)
    #expect(!library.hasActiveDictation(at: at(200).date))
    let currentWhileStaleOpen = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(200).millis, packetCount: 50,
        receivedAt: at(201).date, now: at(201).date, isQuiet: isQuiet)
    guard case .fire = currentWhileStaleOpen else {
        Issue.record("Expected stale crash row past cap not to block current wake, got \(currentWhileStaleOpen)")
        return
    }
    try await library.closeInterruptedDictations()
    #expect(try await library.openDictations().isEmpty)
    gate.reset()
    let delayedStaleOverlap = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: staleStart.advanced(by: 5_000).millis, packetCount: 50,
        receivedAt: at(205).date, now: at(205).date, isQuiet: isQuiet)
    guard case .suppressed = delayedStaleOverlap else {
        Issue.record("Expected delayed page inside recovered crash dictation to stay suppressed")
        return
    }

    // 4. An interrupted dictation with a future 10-minute cap is clamped to launch time `now` instead of muting
    //    subsequent wakes for 10 minutes into the future.
    let interruptedStart = at(250)
    let relaunchAt = at(262)
    try await library.setQuiet(
        .dictation,
        paddedRange(start: interruptedStart, end: interruptedStart.advanced(by: dictationCapMillis)),
        open: true)
    try await library.closeInterruptedDictations(at: relaunchAt.date)
    #expect(try await library.openDictations().isEmpty)
    #expect(try await library.quietRanges(in: relaunchAt..<relaunchAt.advanced(by: 60_000)).isEmpty)
    gate.reset()
    let wakeAfterRelaunch = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: relaunchAt.advanced(by: 2_000).millis, packetCount: 50,
        receivedAt: relaunchAt.advanced(by: 3_000).date,
        now: relaunchAt.advanced(by: 3_000).date,
        isQuiet: isQuiet)
    guard case .fire = wakeAfterRelaunch else {
        Issue.record("Expected wake 2s after interrupted dictation recovery to fire, got \(wakeAfterRelaunch)")
        return
    }

    // 5. A future-dated open dictation row (clock jump backward before relaunch) is deleted without enqueuing a quiet range.
    let futureStart = at(500)
    try await library.setQuiet(.dictation, futureStart..<futureStart.advanced(by: dictationCapMillis), open: true)
    try await library.closeInterruptedDictations(at: relaunchAt.date)
    #expect(try await library.openDictations().isEmpty)
    #expect(try await library.quietRanges(in: futureStart..<futureStart.advanced(by: 60_000)).isEmpty)
}

@Test func feedQuietRangesAndPlaybackAlsoSuppressWakesAndArchiveExcludesClosedDictation() async throws {
    let fixture = try ScannerFixture()
    try await fixture.source.recordClockSync(
        ClockSync(firstPageIndex: 30, phoneMillis: base + 30_000, deviceMillisBeforeSet: base + 30_000),
        deviceID: "limitless-pendant")
    try await fixture.store(0..<30)
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: fixture.library)

    // 1. Closed phone dictation [8 s, 14 s) suppresses both live wake and archive scanner kept audio.
    try await fixture.library.setQuiet(.dictation, at(8)..<at(612), open: true)
    try await fixture.library.closeDictation(at(8)..<at(14), at: at(12).date)
    let kept = try await fixture.scanner().scan().kept(in: at(0)..<at(30))
    #expect(kept == [at(0)..<at(8), at(14)..<at(30)])
    let delayedPhoneDictation = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(10).millis, packetCount: 50,
        receivedAt: at(25).date, now: at(25).date, isQuiet: isQuiet)
    guard case .suppressed = delayedPhoneDictation else {
        Issue.record("Expected closed phone dictation to suppress wake, got \(delayedPhoneDictation)")
        return
    }

    // 2. Mac/restored quiet range delivered through feed suppresses live wake and updates feed mirror.
    let feedJSON = """
        {"cursor":"1","more":false,"quietRanges":[{"id":"q-mac","startedAt":"\(at(40).date.formatted(.iso8601))","endedAt":"\(at(46).date.formatted(.iso8601))"}]}
        """
    try await fixture.library.apply(feed: Data(feedJSON.utf8)) { _ in _ = () }
    #expect(fixture.library.hasRecentQuietRange(overlapping: at(41)..<at(42)))
    #expect(fixture.library.recentQuietRanges(overlapping: at(41)..<at(42)) == [at(40)..<at(46)])
    let macOverlap = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(42).millis, packetCount: 50,
        receivedAt: at(48).date, now: at(48).date, isQuiet: isQuiet)
    guard case .suppressed = macOverlap else {
        Issue.record("Expected feed quiet range to suppress wake, got \(macOverlap)")
        return
    }

    // 3. Phone out-loud playback quiet range suppresses wake too without losing feed ranges in mirror.
    try await fixture.library.setQuiet(.playback, at(60)..<at(65))
    #expect(fixture.library.hasRecentQuietRange(overlapping: at(41)..<at(42)))
    let playbackOverlap = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(62).millis, packetCount: 50,
        receivedAt: at(63).date, now: at(63).date, isQuiet: isQuiet)
    guard case .suppressed = playbackOverlap else {
        Issue.record("Expected playback quiet range to suppress wake, got \(playbackOverlap)")
        return
    }
}

@Test func fastPathPreRollAndOpenContinuationNeverAbsorbDictationAndAllowCleanNextWake() async throws {
    let library = try makeLibrary()
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    live.setQuietGuard(liveWordsGuard(for: library))

    let previewCalls = Mutex<Int>(0)
    let verifyCalls = Mutex<[(from: Date, to: Date)]>([])
    let hear: HeyLifeLiveWords.Hear = { _, _, _, _ in
        previewCalls.withLock { $0 += 1 }
        return .words("Hey Life, check calendar")
    }
    let verify: HeyLifeLiveWords.Verify = { _, from, to in
        verifyCalls.withLock { $0.append((from, to)) }
        return "Hey Life, turn off lights"
    }

    // 1. An open ask starts at t = 80 s and hears [80 s, 82 s) before dictation begins.
    let firstAsk = UUID()
    live.follow(listening: firstAsk, since: at(80).date, hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(50), deviceTimeMillis: at(80).millis, receivedAt: at(81).date, pageIndex: 1)
    live.observe(packets: packets(50), deviceTimeMillis: at(81).millis, receivedAt: at(82).date, pageIndex: 2)
    // A packet at [82.5 s, 83.5 s) enters right before dictation starts at t = 84 s (retroactive -2 s pre-pad!).
    live.observe(packets: packets(50), deviceTimeMillis: at(82.5).millis, receivedAt: at(83.5).date, pageIndex: 3)

    // 2. Phone dictation begins at t = 84 s -> padded quiet range [82 s, 686 s), open = true.
    try await library.setQuiet(
        .dictation, paddedRange(start: at(84), end: at(84).advanced(by: dictationCapMillis)), open: true)

    // Live pages arriving during dictation are rejected from both pre-roll and the open ask,
    // and the quiet guard blocks onLevel/continuation re-arming for those pages too.
    live.observe(packets: packets(50), deviceTimeMillis: at(84).millis, receivedAt: at(85).date, pageIndex: 4)
    live.observe(packets: packets(50), deviceTimeMillis: at(85).millis, receivedAt: at(86).date, pageIndex: 5)
    #expect(try await library.isQuietOrDictating(overlapping: at(84)..<at(85), at: at(85).date))
    #expect(library.isQuietOrDictatingNow(overlapping: at(84)..<at(85), at: at(85).date))

    // Even the retroactive pre-pad packet [82.5 s, 83.5 s) is stripped from retainedAudio & retainedChunks!
    let retainedDuring = try #require(live.retainedAudio(for: firstAsk))
    #expect(retainedDuring.audioStart == at(80).date)
    #expect(retainedDuring.audioEnd == at(82).date)
    #expect(retainedDuring.packets.count == 100)
    #expect(live.retainedChunks(since: at(82).date).isEmpty)

    // Re-arming the open continuation (e.g. transcribing -> listening) pulls zero dictated packets from pre-roll.
    live.follow(listening: nil, since: nil, hear: hear, words: { _ in _ = () })
    live.follow(listening: firstAsk, since: at(80).date, hear: hear, words: { _ in _ = () })
    let retainedAfterRearm = try #require(live.retainedAudio(for: firstAsk))
    #expect(retainedAfterRearm.audioEnd == at(82).date)

    // 3. Dictation closes at t = 88 s -> closed quiet range [82 s, 90 s).
    try await library.closeDictation(paddedRange(start: at(84), end: at(88)), at: at(88).date)
    // Delayed page from dictation arrives late -> still dropped.
    live.observe(packets: packets(50), deviceTimeMillis: at(86).millis, receivedAt: at(90.5).date, pageIndex: 6)
    #expect(live.retainedChunks(since: at(82).date).isEmpty)

    // 4. Page straddling the end of [82 s, 90 s): [89.5 s, 91.1 s) (80 packets = 1.6 s) drops the quiet prefix
    //    [89.5 s, 90.0 s) (25 packets) and keeps clean post-quiet audio [90.0 s, 91.1 s) (55 packets).
    live.observe(packets: packets(80), deviceTimeMillis: at(89.5).millis, receivedAt: at(91.1).date, pageIndex: 7)
    let secondAsk = UUID()
    live.follow(listening: secondAsk, since: at(90.1).date, hear: hear, words: { _ in _ = () })
    let retainedNext = try #require(live.retainedAudio(for: secondAsk))
    #expect(retainedNext.packets.count == 55)
    #expect(retainedNext.audioStart == at(90.0).date)
    #expect(abs(retainedNext.from.timeIntervalSince(at(90.0).date)) < 0.0001)
    #expect(retainedNext.to == at(91.1).date)

    // Verified fast path succeeds cleanly with exact post-quiet bounds and zero dictated packets!
    let verified = await live.verifiedWords(ask: secondAsk, within: .seconds(5), verify: verify)
    #expect(verified?.text == "Hey Life, turn off lights")
    #expect(verified?.audioStart == at(90.0).date)
    #expect(verified?.audioEnd == at(91.1).date)
    let request = try #require(verifyCalls.withLock { $0.first })
    #expect(abs(request.from.timeIntervalSince(at(90.0).date)) < 0.0001 && request.to == at(91.1).date)
    live.reset()
}

@Test func liveFollowUpStartingDuringDictationAndSameWakeUncoveredRehearWhenMicOpens() async throws {
    let library = try makeLibrary()
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    live.setQuietGuard(liveWordsGuard(for: library))

    let hearCalls = Mutex<Int>(0)
    let emptyRehears = Mutex<[(UUID, Date)]>([])
    let hear: HeyLifeLiveWords.Hear = { _, _, _, _ in
        hearCalls.withLock { $0 += 1 }
        return .words("should not hear during dictation")
    }

    // 1. Ask starts at t = 80 s with covered [80 s, 82 s) and uncovered [82 s, 83 s).
    let ask = UUID()
    live.observe(packets: packets(50), deviceTimeMillis: at(80).millis, receivedAt: at(81).date, pageIndex: 1)
    live.observe(packets: packets(50), deviceTimeMillis: at(81).millis, receivedAt: at(82).date, pageIndex: 2)
    live.observe(packets: packets(50), deviceTimeMillis: at(82).millis, receivedAt: at(83).date, pageIndex: 3)
    live.follow(listening: ask, since: at(80).date, hear: hear, words: { _ in _ = () })
    live.follow(listening: nil, since: nil, hear: hear, words: { _ in _ = () })
    await live.settled()
    let callsBeforeDictation = hearCalls.withLock { $0 }

    // 2. Mic opens at t = 86 s -> open dictation [84 s, 688 s).
    //    Uncovered [82 s, 83 s) is before the -2 s pre-pad, yet mic IS actively open.
    try await library.setQuiet(
        .dictation, paddedRange(start: at(86), end: at(86).advanced(by: dictationCapMillis)), open: true)

    // 2a. Live follow-up starting during dictation (cutoff advances to 82 s, isContinuation: true) must NOT call hear,
    //     drops new pages during dictation, and settles cleanly when listening stops.
    live.follow(
        listening: ask, since: at(82).date, isContinuation: true, rehearOnce: false,
        hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(50), deviceTimeMillis: at(86).millis, receivedAt: at(87).date, pageIndex: 4)
    try await Task.sleep(for: .milliseconds(35))
    #expect(hearCalls.withLock { $0 } == callsBeforeDictation)
    live.follow(listening: nil, since: nil, hear: hear, words: { _ in _ = () })
    await live.settled()
    #expect(hearCalls.withLock { $0 } == callsBeforeDictation)

    // 2b. Same-wake uncovered re-hear (same cutoff 82 s, rehearOnce: true) while mic is open with clean pre-pad audio
    //     must NOT call hear, must NOT falsely report empty, and must settle without spinning.
    live.follow(
        listening: ask, since: at(82).date, isContinuation: true, rehearOnce: true,
        hear: hear, words: { _ in _ = () },
        onEmptyRehear: { id, since in emptyRehears.withLock { $0.append((id, since)) } })
    await live.settled()
    #expect(hearCalls.withLock { $0 } == callsBeforeDictation)
    #expect(emptyRehears.withLock { $0.isEmpty })

    // 3. Now mic opens at t = 84 s -> open dictation [82 s, 686 s) covering ALL uncovered audio [82 s, 83 s).
    //    Same-wake uncovered re-hear strips the quiet audio and notifies empty once so transcribing clears cleanly.
    try await library.closeDictation(paddedRange(start: at(86), end: at(86.5)), at: at(86.5).date)
    try await library.setQuiet(
        .dictation, paddedRange(start: at(84), end: at(84).advanced(by: dictationCapMillis)), open: true)
    live.follow(
        listening: ask, since: at(82).date, isContinuation: true, rehearOnce: true,
        hear: hear, words: { _ in _ = () },
        onEmptyRehear: { id, since in emptyRehears.withLock { $0.append((id, since)) } })
    await live.settled()
    #expect(hearCalls.withLock { $0 } == callsBeforeDictation)
    #expect(emptyRehears.withLock { $0.count } == 1)
    #expect(emptyRehears.withLock { $0.first?.0 } == ask)
    #expect(emptyRehears.withLock { $0.first?.1 } == at(82).date)

    // 4. First-time cutoff-advancing re-hear (cutoff moves from initial wake to 82 s) when mic is already open
    //    covering [82 s, 83 s) also strips quiet audio and reports empty once with zero preview calls.
    let ask2 = UUID()
    live.reset()
    try await library.closeDictation(paddedRange(start: at(84), end: at(84.5)), at: at(84.5).date)
    live.observe(packets: packets(50), deviceTimeMillis: at(140).millis, receivedAt: at(141).date, pageIndex: 10)
    live.observe(packets: packets(50), deviceTimeMillis: at(141).millis, receivedAt: at(142).date, pageIndex: 11)
    live.observe(packets: packets(50), deviceTimeMillis: at(142).millis, receivedAt: at(143).date, pageIndex: 12)
    live.follow(listening: ask2, since: at(140).date, hear: hear, words: { _ in _ = () })
    live.follow(listening: nil, since: nil, hear: hear, words: { _ in _ = () })
    await live.settled()
    let callsBeforeAdvancingRehear = hearCalls.withLock { $0 }
    try await library.setQuiet(
        .dictation, paddedRange(start: at(144), end: at(144).advanced(by: dictationCapMillis)), open: true)
    live.follow(
        listening: ask2, since: at(142).date, isContinuation: true, rehearOnce: true,
        hear: hear, words: { _ in _ = () },
        onEmptyRehear: { id, since in emptyRehears.withLock { $0.append((id, since)) } })
    await live.settled()
    #expect(hearCalls.withLock { $0 } == callsBeforeAdvancingRehear)
    #expect(emptyRehears.withLock { $0.count } == 2)
    #expect(emptyRehears.withLock { $0.last?.0 } == ask2)
    #expect(emptyRehears.withLock { $0.last?.1 } == at(142).date)
    live.reset()
}

@Test func strippingQuietAudioNeverJoinsSeparatePiecesOrTruncatesAutomaticInstruction() async throws {
    let library = try makeLibrary()
    let live = HeyLifeLiveWords(every: .seconds(60))
    live.setQuietGuard(liveWordsGuard(for: library))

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

    // 3. Retroactive quiet range stripping the suffix of an utterance -> never auto-sends a truncated instruction.
    let truncatedAsk = UUID()
    live.follow(listening: truncatedAsk, since: at(100).date, hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(150), deviceTimeMillis: at(100).millis, receivedAt: at(103).date, pageIndex: 5)
    try await library.setQuiet(.dictation, at(102)..<at(108))
    #expect(await live.verifiedWords(ask: truncatedAsk, within: .seconds(5), verify: verify) == nil)
    #expect(verifyCalls.withLock { $0 } == 0)

    // 4. Late in-flight verification verdict is dropped if phone dictation opens while /verified is in flight.
    let inFlightAsk = UUID()
    live.follow(listening: inFlightAsk, since: at(120).date, hear: hear, words: { _ in _ = () })
    live.observe(packets: packets(100), deviceTimeMillis: at(120).millis, receivedAt: at(122).date, pageIndex: 6)
    let gate = InFlightVerifyGate()
    let verifyTask = Task { await live.verifiedWords(ask: inFlightAsk, within: .seconds(5), verify: gate.verify) }
    await gate.waitUntilStarted()
    try await library.setQuiet(
        .dictation, paddedRange(start: at(125), end: at(125).advanced(by: dictationCapMillis)), open: true)
    gate.finish(with: "Hey Life, late verdict during dictation")
    #expect(await verifyTask.value == nil)
    live.reset()
}

@MainActor
@Test(arguments: [PhoneDictationMode.appleOnDevice, .pairedHost, .remote])
func allDictationProvidersGuardHeyLifeDuringActiveRunCancelAndDelayedOverlap(mode: PhoneDictationMode) async throws {
    let library = try makeLibrary()
    var gate = HeyLifeWakeGate()
    let isQuiet = wakeQuietCheck(for: library)

    let target: ServerClient.DictationTarget =
        switch mode {
        case .appleOnDevice, .pairedHost: .composer
        case .remote: .composerRemote
        }

    let nowBox = Mutex<CaptureInstant>(at(100))
    let beginCount = Mutex<Int>(0)
    let wordsCount = Mutex<Int>(0)

    let makeDest: (PhoneDictationMode) -> DictationDestination = { destMode in
        DictationDestination(
            begin: { _ in
                beginCount.withLock { $0 += 1 }
                let start = nowBox.withLock { $0 }
                try await library.setQuiet(
                    .dictation, paddedRange(start: start, end: start.advanced(by: dictationCapMillis)), open: true)
                let previewAudio: (@MainActor @Sendable () throws -> Data?)? =
                    destMode == .pairedHost ? { @MainActor @Sendable in Data([1, 2, 3]) } : nil
                return DictationRun(
                    level: { 0.4 },
                    previewAudio: previewAudio,
                    finish: {
                        let end = nowBox.withLock { $0 }
                        try await library.closeDictation(paddedRange(start: start, end: end), at: end.date)
                        return Data("audio-\(destMode.rawValue)".utf8)
                    })
            },
            words: { _ in
                wordsCount.withLock { $0 += 1 }
                return "dictated via \(destMode.rawValue)"
            },
            previewWords: destMode == .pairedHost ? { @Sendable _ in "preview" } : nil)
    }

    let dictation = Dictation(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in "" },
        refused: { false })
    dictation.route(
        to: mode,
        apple: makeDest(.appleOnDevice),
        host: makeDest(.pairedHost),
        remote: makeDest(.remote),
        target: target)

    // Verify provider routing and preview switches stay preserved per mode.
    #expect(dictation.isLocal == (mode == .appleOnDevice))
    #expect(dictation.hasLivePreview == (mode == .pairedHost))

    // Start dictation at t = 100 s -> wait until listening (setQuiet open=true committed).
    dictation.start()
    for _ in 0..<200 where dictation.phase != .listening {
        try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(dictation.phase == .listening)
    #expect(beginCount.withLock { $0 } == 1)
    #expect(library.hasActiveDictation(at: at(101).date))

    // Wake overlapping active dictation is suppressed for this provider.
    let whileDictating = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(101).millis, packetCount: 50,
        receivedAt: at(102).date, now: at(102).date, isQuiet: isQuiet)
    guard case .suppressed = whileDictating else {
        Issue.record("Expected active \(mode.rawValue) dictation to suppress wake, got \(whileDictating)")
        return
    }

    // Stop dictation at t = 104 s -> closeDictation shrinks to [98 s, 106 s) and words land.
    nowBox.withLock { $0 = at(104) }
    dictation.pause()
    for _ in 0..<200 where dictation.phase != .rest {
        try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(dictation.landed?.words == "dictated via \(mode.rawValue)")
    #expect(wordsCount.withLock { $0 } == 1)
    #expect(!library.hasActiveDictation(at: at(104.5).date))

    // Delayed wake from during dictation is still suppressed.
    let delayed = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(102).millis, packetCount: 50,
        receivedAt: at(110).date, now: at(110).date, isQuiet: isQuiet)
    guard case .suppressed = delayed else {
        Issue.record("Expected delayed \(mode.rawValue) wake to stay suppressed, got \(delayed)")
        return
    }

    // Legitimate next wake after [98 s, 106 s) fires promptly.
    let nextWake = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(106.5).millis, packetCount: 50,
        receivedAt: at(107.5).date, now: at(107.5).date, isQuiet: isQuiet)
    guard case .fire = nextWake else {
        Issue.record("Expected genuine wake after \(mode.rawValue) dictation to fire, got \(nextWake)")
        return
    }

    // Cancel path closes open dictation too so a later wake is not stuck behind the 10-min cap.
    gate.reset()
    nowBox.withLock { $0 = at(200) }
    dictation.start()
    for _ in 0..<200 where dictation.phase != .listening {
        try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(library.hasActiveDictation(at: at(201).date))
    nowBox.withLock { $0 = at(202) }
    dictation.cancel()
    for _ in 0..<200 where library.hasActiveDictation(at: at(203).date) {
        try? await Task.sleep(for: .milliseconds(5))
    }
    #expect(!library.hasActiveDictation(at: at(203).date))
    let afterCancel = await evaluateWake(
        &gate, score: 0.99, threshold: 0.94,
        deviceTimeMillis: at(204.5).millis, packetCount: 50,
        receivedAt: at(205.5).date, now: at(205.5).date, isQuiet: isQuiet)
    guard case .fire = afterCancel else {
        Issue.record("Expected genuine wake after cancelled \(mode.rawValue) dictation to fire, got \(afterCancel)")
        return
    }
}
