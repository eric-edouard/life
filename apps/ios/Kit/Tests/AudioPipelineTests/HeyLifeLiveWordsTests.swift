@testable import AudioPipeline
import Foundation
import Synchronization
import Timeline
import Testing

// A "Hey Life" ask's live words, with made-up pages: 20 ms packets each.

private let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
private let second = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 50)

private func packets(count: Int, marker: UInt8 = 0xFE) -> [Data] {
    Array(repeating: Data([0xF8, 0xFF, marker]), count: count)
}

/// What the paired computer was asked to verify: each stretch's bytes and bounds.
private final class Verdicts: Sendable {
    struct Request: Equatable { var bytes: Int, from: Date, to: Date }
    let asked = Mutex<[Request]>([])
    let text: String?
    init(_ text: String?) { self.text = text }
    var verify: HeyLifeLiveWords.Verify {
        { [self] ogg, from, to in
            asked.withLock { $0.append(.init(bytes: ogg.count, from: from, to: to)) }
            return text
        }
    }
}

/// A controllable gate so tests can hold an in-flight verification without relying on wall-clock sleeps.
private final class VerifyGate: Sendable {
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

private final class Hearings: Sendable {
    struct Hearing: Equatable { var bytes: Int, from: Date, to: Date, isContinuation: Bool = false }
    let heard = Mutex<[Hearing]>([])
    let words = Mutex<[(String, UUID)]>([])
    let previews = Mutex<[HeyLifeLiveWords.Preview]>([])
    let answer = Mutex<HeyLifeLiveWords.Heard>(.words("Hey Life, book a table"))

    var hear: HeyLifeLiveWords.Hear {
        { [self] ogg, from, to, isContinuation in
            heard.withLock { $0.append(.init(bytes: ogg.count, from: from, to: to, isContinuation: isContinuation)) }
            return answer.withLock { $0 }
        }
    }

    var said: @Sendable (HeyLifeLiveWords.Preview) async -> Void {
        { [self] preview in
            words.withLock { $0.append((preview.words, preview.ask)) }
            previews.withLock { $0.append(preview) }
        }
    }

    var count: Int { heard.withLock { $0.count } }

    /// Waits (briefly) until at least `n` hearings ran.
    func reach(_ n: Int) async {
        for _ in 0..<1000 where count < n { try? await Task.sleep(for: .milliseconds(5)) }
    }
}

/// A 1 s page received `at` seconds after the wake, its pendant stamp `lag` seconds before its receipt less its length.
private func page(
    _ words: HeyLifeLiveWords, at: TimeInterval, lag: TimeInterval = 0,
    packetCount: Int = 50, pageIndex: UInt64? = nil
) {
    let duration = Double(packetCount) * 0.02
    let received = wakeAt.addingTimeInterval(at)
    let stamped = received.addingTimeInterval(-duration - lag)
    words.observe(
        packets: packets(count: packetCount),
        deviceTimeMillis: Int64((stamped.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: received,
        pageIndex: pageIndex)
}

@Test func anAskIsHeardWhileItListensThenOnceMoreThenNever() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    // Page ending well before wake.start - 1.5 s: excluded from this ask.
    page(live, at: -2.0, pageIndex: 1)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 2)
    await hearings.reach(1)
    let first = try #require(hearings.heard.withLock { $0.first })
    #expect(first.from == wakeAt && first.to == wakeAt.addingTimeInterval(1))
    #expect(hearings.words.withLock { $0.map(\.0) } == ["Hey Life, book a table"])
    #expect(hearings.words.withLock { $0.map(\.1) } == [ask])
    // No new frames, no new hearing.
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 1)
    // Listening ends with frames not heard yet: one last hearing of all of them, then nothing.
    page(live, at: 2, pageIndex: 3)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
    #expect(hearings.count == 2)
    let last = try #require(hearings.heard.withLock { $0.last })
    #expect(last.bytes > first.bytes && last.to == wakeAt.addingTimeInterval(2))
    page(live, at: 3, pageIndex: 4)
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 2)
}

@Test func wholeShortQuestionInTriggeringPageIsSeededOnceTrimmedAndRetained() async throws {
    let live = HeyLifeLiveWords(every: .seconds(5))  // long cadence proves seeded page hears immediately
    let hearings = Hearings()
    let ask = UUID()
    // Triggering page spans [wakeAt - 2.20 s, wakeAt + 0.44 s] (132 packets = 2.64 s), received at wakeAt + 0.64 s.
    let triggerStart = wakeAt.addingTimeInterval(-2.20)
    let triggerReceived = wakeAt.addingTimeInterval(0.64)
    live.observe(
        packets: packets(count: 132),
        deviceTimeMillis: Int64((triggerStart.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: triggerReceived,
        pageIndex: 10)
    // Asynchronous detection arrives after the triggering page was already observed.
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    // Calling follow again for the same listening ask must not re-seed or duplicate.
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    await hearings.reach(1)
    let first = try #require(hearings.heard.withLock { $0.first })
    // Trimmed to wake.start - 1.5 s: drops first 35 packets (0.70 s), keeps 97 packets (1.94 s).
    #expect(first.from == wakeAt.addingTimeInterval(-1.50))
    #expect(first.to == triggerReceived)
    #expect(hearings.count == 1)

    // Listening stops; trigger audio remains retained for later verification and speech-end seeding.
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
    let retained = try #require(live.retainedAudio(for: ask))
    #expect(retained.packets.count == 97)
    #expect(retained.audioStart == wakeAt.addingTimeInterval(-1.50))
    #expect(retained.audioEnd == wakeAt.addingTimeInterval(0.44))
    #expect(retained.from == wakeAt.addingTimeInterval(-1.50))
    #expect(retained.to == triggerReceived)
    let chunks = live.retainedChunks(since: wakeAt.addingTimeInterval(-1.50))
    #expect(chunks.count == 1 && chunks[0].packets.count == 97)
}

@Test func packetTrimmingUsesActualPacketBoundsAndNeverRoundsAwayOverlap() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    // Page starts at wakeAt - 2.000 s (50 packets, 20 ms each).
    // Wake starts at wakeAt + 0.010 s -> cutoff is wakeAt - 1.490 s, landing mid-packet [wakeAt - 1.500, wakeAt - 1.480).
    let wakeMidPacket = wakeAt.addingTimeInterval(0.010)
    let pageStart = wakeAt.addingTimeInterval(-2.000)
    let pageReceived = wakeAt.addingTimeInterval(0.000)
    live.observe(
        packets: packets(count: 50),
        deviceTimeMillis: Int64((pageStart.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: pageReceived,
        pageIndex: 20)
    live.follow(listening: ask, since: wakeMidPacket, hear: hearings.hear, words: hearings.said)
    await hearings.reach(1)
    let first = try #require(hearings.heard.withLock { $0.first })
    // Packet 25 ([wakeAt - 1.500, wakeAt - 1.480)) is kept; `from` MUST be wakeAt - 1.500 (actual start),
    // never rounded forward to cutoff wakeAt - 1.490 (which would hide dictation overlapping [-1.500, -1.490)).
    #expect(first.from == wakeAt.addingTimeInterval(-1.500))
    #expect(first.to == pageReceived)
    let retained = try #require(live.retainedAudio(for: ask))
    #expect(retained.packets.count == 25)
    #expect(retained.audioStart == wakeAt.addingTimeInterval(-1.500))
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func delayedDetectionSeedsMultiplePreRollPagesAndDeduplicatesConcurrentDelivery() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    // Three live pages arrive before delayed wake detection fires.
    page(live, at: 0.0, pageIndex: 30)  // [-1.0, 0.0) -> kept (50 packets)
    page(live, at: 1.0, pageIndex: 31)  // [0.0, 1.0) -> kept (50 packets)
    page(live, at: 2.0, pageIndex: 32)  // [1.0, 2.0) -> kept (50 packets)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    // Concurrent duplicate delivery of already-seeded pages (both with and without pageIndex).
    page(live, at: 1.0, pageIndex: 31)
    page(live, at: 2.0, pageIndex: nil)
    await hearings.reach(1)
    try await Task.sleep(for: .milliseconds(35))
    #expect(hearings.count == 1)
    let retained = try #require(live.retainedAudio(for: ask))
    #expect(retained.packets.count == 150)
    #expect(retained.from == wakeAt.addingTimeInterval(-1))
    #expect(retained.to == wakeAt.addingTimeInterval(2.0))
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func overlappingPagesAreDeduplicatedWithoutDuplicatingPackets() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    // Page 40 covers [wakeAt, wakeAt + 1.0), Page 41 overlaps [wakeAt + 0.6, wakeAt + 1.6).
    live.observe(
        packets: packets(count: 50),
        deviceTimeMillis: Int64((wakeAt.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(1.0),
        pageIndex: 40)
    live.observe(
        packets: packets(count: 50),
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(0.6).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(1.6),
        pageIndex: 41)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    await hearings.reach(1)
    let retained = try #require(live.retainedAudio(for: ask))
    // 50 + 30 non-overlapping packets = 80 packets (1.6 s), never 100 packets (2.0 s).
    #expect(retained.packets.count == 80)
    #expect(retained.audioStart == wakeAt)
    #expect(abs(retained.audioEnd.timeIntervalSince(wakeAt.addingTimeInterval(1.6))) < 0.0001)
    #expect(retained.from == wakeAt)
    #expect(retained.to == wakeAt.addingTimeInterval(1.6))
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func volatilePreRollIsBoundedToFourSecondsAndExcludesHistoricalCatchUpAndUnboundedTimestamps() {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    // 1. Missing / implausible timestamp (before 2020-01-01): rejected.
    live.observe(packets: second, deviceTimeMillis: 0, receivedAt: wakeAt, pageIndex: 1)
    live.observe(packets: second, deviceTimeMillis: 1_000_000, receivedAt: wakeAt, pageIndex: 2)
    // 2. Overflow timestamp: rejected.
    live.observe(packets: second, deviceTimeMillis: Int64.max - 10, receivedAt: wakeAt, pageIndex: 3)
    // 3. Unbounded future device clock (10 s ahead of receivedAt): rejected.
    live.observe(
        packets: second,
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(10).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt,
        pageIndex: 4)
    // 4. Historical catch-up page (20 s stale when received): excluded from pre-roll.
    page(live, at: 0, lag: 20, pageIndex: 5)
    #expect(live.preRollPacketCount() == 0)

    // 5. Feed 8 seconds of live pages -> RAM buffer stays strictly capped at 4 s (200 packets).
    for secondOffset in 1...8 {
        page(live, at: Double(secondOffset), pageIndex: UInt64(10 + secondOffset))
    }
    #expect(live.preRollPacketCount() == 200)
    let chunks = live.retainedChunks(since: wakeAt)
    #expect(chunks.count == 1)
    #expect(chunks[0].start == wakeAt.addingTimeInterval(4))
    #expect(chunks[0].packets.count == 200)
}

@Test func resetAndDisableClearVolatilePreRollAndActiveAsk() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    page(live, at: 0.5, pageIndex: 50)
    #expect(live.preRollPacketCount() == 50)

    // Reset clears pre-roll across pairing/source/permission/capture changes.
    live.reset()
    #expect(live.preRollPacketCount() == 0)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    try await Task.sleep(for: .milliseconds(35))
    let noHearings = hearings.heard.withLock { $0.isEmpty }
    #expect(noHearings)
    #expect(live.retainedAudio(for: ask) == nil)

    // Disabling clears both pre-roll and active ask and stops retaining new pages.
    page(live, at: 1.0, pageIndex: 51)
    await hearings.reach(1)
    #expect(live.retainedAudio(for: ask) != nil)
    live.setEnabled(false)
    #expect(live.preRollPacketCount() == 0)
    #expect(live.retainedAudio(for: ask) == nil)
    page(live, at: 2.0, pageIndex: 52)
    #expect(live.preRollPacketCount() == 0)
    live.setEnabled(true)
    page(live, at: 3.0, pageIndex: 53)
    #expect(live.preRollPacketCount() == 50)
}

@Test func theSameAskListeningAgainKeepsWhatItHeardAndFollowUpPageDuringTranscribing() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 60)
    await hearings.reach(1)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
    // A follow-up page arrives while the ask is transcribing (before onLevel re-arms listening).
    page(live, at: 19, pageIndex: 61)
    // Re-arming the same ask merges that follow-up page from pre-roll and keeps the opening words.
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    await hearings.reach(2)
    let again = try #require(hearings.heard.withLock { $0.last })
    #expect(again.from == wakeAt && again.to == wakeAt.addingTimeInterval(19))
    #expect(again.bytes > hearings.heard.withLock { $0[0].bytes })
    let retained = try #require(live.retainedAudio(for: ask))
    #expect(retained.packets.count == 100)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func aNewerAskDropsTheOlderOnesFramesAndWords() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let (older, newer) = (UUID(), UUID())
    live.follow(listening: older, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 70)
    await hearings.reach(1)
    let later = wakeAt.addingTimeInterval(60)
    live.follow(listening: newer, since: later, hear: hearings.hear, words: hearings.said)
    page(live, at: 61, pageIndex: 71)
    await hearings.reach(2)
    let heard = try #require(hearings.heard.withLock { $0.last })
    #expect(heard.from == later && heard.bytes == hearings.heard.withLock { $0[0].bytes })
    #expect(hearings.words.withLock { $0.map(\.1) } == [older, newer])
    #expect(live.retainedAudio(for: older) == nil)
    #expect(live.retainedAudio(for: newer) != nil)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func offOrNoSpeechServiceStopsTheAskHeldTriesAgain() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    hearings.answer.withLock { $0 = .held }
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 80)
    await hearings.reach(1)
    page(live, at: 2, pageIndex: 81)
    await hearings.reach(2)
    #expect(hearings.count == 2 && hearings.words.withLock { $0.isEmpty })
    hearings.answer.withLock { $0 = .stop }
    page(live, at: 3, pageIndex: 82)
    await live.settled()
    #expect(hearings.count == 3)
    // Stopped: more frames, and even listening again, bring no more hearings.
    page(live, at: 4, pageIndex: 83)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 5, pageIndex: 84)
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 3)
}

@Test func theStretchHoldsEveryFrameByThePendantsOwnClock() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    live.follow(listening: UUID(), since: wakeAt, hear: hearings.hear, words: hearings.said)
    // A catch-up burst: pages received together, captured earlier; one from before the wake is not this ask's.
    page(live, at: 10, lag: 30, pageIndex: 90)
    page(live, at: 10, lag: 8, pageIndex: 91)
    page(live, at: 10, lag: 7, pageIndex: 92)
    await hearings.reach(1)
    let heard = try #require(hearings.heard.withLock { $0.first })
    // `from` is the pendant's stamp (1 s after the wake), not the receipt less its length (9 s after); `to` the receipt.
    #expect(heard.from == wakeAt.addingTimeInterval(1) && heard.to == wakeAt.addingTimeInterval(10))
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

// hey-life-verified: at his speech end, one precise retained snapshot with conservative Mac bounds goes once to the
// paired computer's verdict, waited for at most its bound; only its words come back.
@Test func atHisSpeechEndEverythingKeptIsVerifiedOnceAndOnlyTheVerdictsWordsComeBack() async throws {
    // A slow beat: no preview hearing runs meanwhile.
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 100)
    page(live, at: 2, pageIndex: 101)
    let verdicts = Verdicts(" Hey Life, book a table for two ")
    let verified = await live.verifiedWords(ask: ask, within: .seconds(30), verify: verdicts.verify)
    #expect(verified?.text == "Hey Life, book a table for two")
    #expect(verified?.audioStart == wakeAt)
    #expect(verified?.audioEnd == wakeAt.addingTimeInterval(2))
    let request = try #require(verdicts.asked.withLock { $0.first })
    #expect(verdicts.asked.withLock { $0.count } == 1)
    #expect(request.from == wakeAt && request.to == wakeAt.addingTimeInterval(2))
    // The preview's words are never what comes back, and it no longer listens: later pages bring no hearing.
    #expect(hearings.words.withLock { $0.isEmpty })
    page(live, at: 3, pageIndex: 102)
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 0)
}

@Test func verifiedSpeechRequiresTheMissingMiddlePageEvenWhenItArrivesLast() async {
    for filled in [false, true] {
        let live = HeyLifeLiveWords(every: .seconds(60))
        let hearings = Hearings()
        let ask = UUID()
        live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
        page(live, at: 1, pageIndex: 100)
        page(live, at: 3, pageIndex: 102)
        if filled { page(live, at: 3, lag: 1, pageIndex: 101) }
        let verdicts = Verdicts("Hey Life, check the list")
        let verified = await live.verifiedWords(ask: ask, within: .seconds(30), verify: verdicts.verify)
        #expect(verified?.text == (filled ? "Hey Life, check the list" : nil))
        #expect(verdicts.asked.withLock { $0.count } == (filled ? 1 : 0))
        live.reset()
    }
}

@Test func initialShortQuestionInTriggeringPageReachesVerifierWithExactTrimmedBounds() async throws {
    // Preview never resolves: the seeded triggering page alone must reach verification with conservative bounds.
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    hearings.answer.withLock { $0 = .held }
    let ask = UUID()
    // Triggering page spans [wakeAt - 2.20 s, wakeAt + 0.44 s] (132 packets), received at wakeAt + 0.64 s.
    let triggerStart = wakeAt.addingTimeInterval(-2.20)
    let triggerReceived = wakeAt.addingTimeInterval(0.64)
    live.observe(
        packets: packets(count: 132),
        deviceTimeMillis: Int64((triggerStart.timeIntervalSince1970 * 1000).rounded()),
        receivedAt: triggerReceived,
        pageIndex: 110)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    let retained = try #require(live.retainedAudio(for: ask))
    let expectedOgg = try #require(try DictationRecording.oggOpus(pendantPackets: retained.packets))
    let verdicts = Verdicts("Hey Life, check my flights")
    let verified = await live.verifiedWords(ask: ask, within: .seconds(10), verify: verdicts.verify)
    #expect(verified?.text == "Hey Life, check my flights")
    #expect(verified?.audioStart == retained.audioStart)
    #expect(verified?.audioEnd == retained.audioEnd)
    let request = try #require(verdicts.asked.withLock { $0.first })
    #expect(verdicts.asked.withLock { $0.count } == 1)
    #expect(request.bytes == expectedOgg.count)
    #expect(request.from == wakeAt.addingTimeInterval(-1.50))
    #expect(request.to == triggerReceived)
    // Retained audio and chunks stay available after verification.
    #expect(live.retainedAudio(for: ask) == retained)
    #expect(live.retainedChunks(since: wakeAt.addingTimeInterval(-1.50)).first?.packets.count == 97)
}

@Test func notHisOrNoVerdictWithinItsBoundBringsNoWords() async throws {
    let live = HeyLifeLiveWords(every: .seconds(10))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 120)
    #expect(await live.verifiedWords(ask: ask, within: .seconds(30)) { _, _, _ in nil } == nil)
    let late = UUID()
    live.follow(listening: late, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 2, pageIndex: 121)
    let clock = ContinuousClock()
    var text: HeyLifeLiveWords.VerifiedWords? = .init(text: "unset", audioStart: wakeAt, audioEnd: wakeAt)
    // The paired computer never answers in time: the bound, never the 30 s verdict, even while it is still busy.
    let took = await clock.measure {
        text = await live.verifiedWords(ask: late, within: .milliseconds(100)) { _, _, _ in
            do { try await Task.sleep(for: .seconds(30)) } catch { /* cancelled when the bound fires */  }
            return "Too late"
        }
    }
    #expect(took < .seconds(10))
    #expect(text == nil)
}

@Test func lateVerdictAfterResetDisableOrResumedSpeechIsDropped() async throws {
    // 1. Reset during an in-flight verification drops the late verdict immediately.
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 130)
    let resetGate = VerifyGate()
    let resetTask = Task { await live.verifiedWords(ask: ask, within: .seconds(10), verify: resetGate.verify) }
    await resetGate.waitUntilStarted()
    live.reset()
    resetGate.finish(with: "Hey Life, late after reset")
    #expect(await resetTask.value == nil)

    // 2. Disabling (even if re-enabled before the network call completes) drops the late verdict.
    let disabledAsk = UUID()
    live.follow(listening: disabledAsk, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 2, pageIndex: 131)
    let disableGate = VerifyGate()
    let disableTask = Task {
        await live.verifiedWords(ask: disabledAsk, within: .seconds(10), verify: disableGate.verify)
    }
    await disableGate.waitUntilStarted()
    live.setEnabled(false)
    live.setEnabled(true)
    disableGate.finish(with: "Hey Life, late after disable")
    #expect(await disableTask.value == nil)

    // 3. Resumed speech (re-arming the same ask) drops the earlier speech end's late verdict, while a newer speech end
    // verifies cleanly with the combined audio.
    let resumedAsk = UUID()
    live.follow(listening: resumedAsk, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 132)
    let resumedGate = VerifyGate()
    let firstVerify = Task {
        await live.verifiedWords(ask: resumedAsk, within: .seconds(10), verify: resumedGate.verify)
    }
    await resumedGate.waitUntilStarted()
    // User speaks again and re-arms the same ask.
    page(live, at: 2, pageIndex: 133)
    live.follow(listening: resumedAsk, since: wakeAt, hear: hearings.hear, words: hearings.said)
    resumedGate.finish(with: "Hey Life, stale first half")
    #expect(await firstVerify.value == nil)
    // Next speech end verifies the combined packets cleanly.
    let verdicts = Verdicts("Hey Life, full resumed question")
    let secondVerify = await live.verifiedWords(ask: resumedAsk, within: .seconds(10), verify: verdicts.verify)
    #expect(secondVerify?.text == "Hey Life, full resumed question")
    let request = try #require(verdicts.asked.withLock { $0.first })
    #expect(request.from == wakeAt && request.to == wakeAt.addingTimeInterval(2))
}

@Test func freshPreviewAndStraddlingRehearHearAndVerifyOnlyUncoveredContinuationAudio() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 200)
    page(live, at: 2, pageIndex: 201)
    await hearings.reach(1)
    // Straddling snapshot: packets up to 3 s arrive, then Entry 1 settles [0, 2 s].
    page(live, at: 3, pageIndex: 202)
    hearings.answer.withLock { $0 = .words("and book a taxi") }
    let beforeCount = hearings.count
    // Re-hear only uncovered audio (> 2 s) once while transcribing.
    live.follow(
        listening: ask, since: wakeAt.addingTimeInterval(2), isContinuation: true, rehearOnce: true,
        hear: hearings.hear, words: hearings.said)
    await hearings.reach(beforeCount + 1)
    await live.settled()
    let lastHearing = try #require(hearings.heard.withLock { $0.last })
    #expect(lastHearing.isContinuation == true)
    #expect(lastHearing.from == wakeAt.addingTimeInterval(2))
    #expect(lastHearing.to == wakeAt.addingTimeInterval(3))
    let lastPreview = try #require(hearings.previews.withLock { $0.last })
    #expect(lastPreview.words == "and book a taxi")
    #expect(lastPreview.audioStart == wakeAt.addingTimeInterval(2))
    #expect(lastPreview.audioEnd == wakeAt.addingTimeInterval(3))
    // Continuations verify only their uncovered audio for fast owner-voice steering (#4519).
    let verdicts = Verdicts("and book a taxi")
    let verified = await live.verifiedWords(ask: ask, within: .seconds(5), verify: verdicts.verify)
    #expect(verified?.text == "and book a taxi")
    #expect(verified?.audioStart == wakeAt.addingTimeInterval(2))
    #expect(verified?.audioEnd == wakeAt.addingTimeInterval(3))
    let asked = verdicts.asked.withLock { $0 }
    #expect(asked.count == 1)
    let request = try #require(asked.first)
    #expect(request.from == wakeAt.addingTimeInterval(2))
    #expect(request.to == wakeAt.addingTimeInterval(3))
}

@Test func silentRehearNotifiesEmptyWhileRealWordsDoNotAndSecondWakeReseedsFromPreRoll() async throws {
    // 1. Silent re-hear (empty words returned) calls onEmptyRehear once; real words do not.
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let emptyRehears = Mutex<[(UUID, Date)]>([])
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 210)
    page(live, at: 3, pageIndex: 211)
    await hearings.reach(1)
    hearings.answer.withLock { $0 = .words("   ") }
    let cutoff = wakeAt.addingTimeInterval(2)
    live.follow(
        listening: ask, since: cutoff, isContinuation: true, rehearOnce: true,
        hear: hearings.hear, words: hearings.said,
        onEmptyRehear: { id, since in emptyRehears.withLock { $0.append((id, since)) } })
    await live.settled()
    #expect(emptyRehears.withLock { $0.count } == 1)
    #expect(emptyRehears.withLock { $0.first?.0 } == ask)
    #expect(emptyRehears.withLock { $0.first?.1 } == cutoff)

    // 2. Re-hear with no retained packets past cutoff also reports empty immediately.
    let cutoffPastAll = wakeAt.addingTimeInterval(10)
    live.follow(
        listening: ask, since: cutoffPastAll, isContinuation: true, rehearOnce: true,
        hear: hearings.hear, words: hearings.said,
        onEmptyRehear: { id, since in emptyRehears.withLock { $0.append((id, since)) } })
    await live.settled()
    #expect(emptyRehears.withLock { $0.count } == 2)
    #expect(emptyRehears.withLock { $0.last?.1 } == cutoffPastAll)

    // 3. Advancing to a second joined wake at t=5 (isContinuation: false) re-seeds from t=3.5 (1.5 s pre-roll),
    // dropping earlier wake audio while allowing verified submission for the second wake.
    let joinedLive = HeyLifeLiveWords(every: .seconds(60))
    let joinedHearings = Hearings()
    let joinedAsk = UUID()
    joinedLive.follow(listening: joinedAsk, since: wakeAt, hear: joinedHearings.hear, words: joinedHearings.said)
    for sec in 1...7 {
        page(joinedLive, at: Double(sec), pageIndex: UInt64(300 + sec))
    }
    let wake2Start = wakeAt.addingTimeInterval(5)
    joinedLive.follow(
        listening: joinedAsk, since: wake2Start, isContinuation: false,
        hear: joinedHearings.hear, words: joinedHearings.said)
    let retained = try #require(joinedLive.retainedAudio(for: joinedAsk))
    #expect(retained.audioStart == wakeAt.addingTimeInterval(3.5))
    #expect(retained.audioEnd == wakeAt.addingTimeInterval(7))
    let verdicts = Verdicts("Hey Life, check the hotel")
    let verified = await joinedLive.verifiedWords(ask: joinedAsk, within: .seconds(5), verify: verdicts.verify)
    #expect(verified?.text == "Hey Life, check the hotel")
    #expect(verified?.audioStart == wakeAt.addingTimeInterval(3.5))
    #expect(verified?.audioEnd == wakeAt.addingTimeInterval(7))
}

@Test func withNothingKeptNothingIsVerified() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    let verdicts = Verdicts("Hey Life, anything")
    let verify = verdicts.verify
    // No ask followed, another ask's end, and an ask the speech service stopped: nothing to verify.
    #expect(await live.verifiedWords(ask: ask, within: .seconds(30), verify: verify) == nil)
    hearings.answer.withLock { $0 = .stop }
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    #expect(await live.verifiedWords(ask: UUID(), within: .seconds(30), verify: verify) == nil)
    page(live, at: 1, pageIndex: 140)
    await hearings.reach(1)
    await live.settled()
    page(live, at: 2, pageIndex: 141)
    #expect(await live.verifiedWords(ask: ask, within: .seconds(30), verify: verify) == nil)
    #expect(verdicts.asked.withLock { $0.isEmpty })
}

@Test func verifiedWordsReportsExactSingleSkipReasonAcrossGuardsTimeoutAndCancel() async throws {
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let ask = UUID()

    // 1. Packet gap reports exact gap duration once real loss passes 200 ms.
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1.0, pageIndex: 500)
    page(live, at: 2.22, pageIndex: 501)  // 220 ms gap between pages
    let gapReasons = Mutex<[String]>([])
    let gapResult = await live.verifiedWords(
        ask: ask, within: .seconds(5),
        onSkip: { reason in gapReasons.withLock { $0.append(reason) } },
        verify: Verdicts("never").verify)
    #expect(gapResult == nil)
    #expect(gapReasons.withLock { $0 } == ["packet_gap_220ms"])

    // 2. Deadline timeout reports exactly one "timeout" reason without racing.
    let live2 = HeyLifeLiveWords(every: .seconds(60))
    let ask2 = UUID()
    live2.follow(listening: ask2, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live2, at: 1.0, pageIndex: 510)
    let timeoutReasons = Mutex<[String]>([])
    let timeoutResult = await live2.verifiedWords(
        ask: ask2, within: .milliseconds(30),
        onSkip: { reason in timeoutReasons.withLock { $0.append(reason) } }
    ) { _, _, _ in
        try? await Task.sleep(for: .seconds(5))
        return "too late"
    }
    #expect(timeoutResult == nil)
    #expect(timeoutReasons.withLock { $0 } == ["timeout"])

    // 3. External cancellation during verification reports exactly one "cancelled" reason.
    let live3 = HeyLifeLiveWords(every: .seconds(60))
    let ask3 = UUID()
    live3.follow(listening: ask3, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live3, at: 1.0, pageIndex: 520)
    let cancelReasons = Mutex<[String]>([])
    let (startedStream, startedCont) = AsyncStream<Void>.makeStream()
    let verifyTask = Task {
        await live3.verifiedWords(
            ask: ask3, within: .seconds(5),
            onSkip: { reason in cancelReasons.withLock { $0.append(reason) } }
        ) { _, _, _ in
            startedCont.yield()
            startedCont.finish()
            try? await Task.sleep(for: .seconds(5))
            return nil
        }
    }
    for await _ in startedStream { break }
    live3.reset()
    #expect(await verifyTask.value == nil)
    #expect(cancelReasons.withLock { $0 } == ["cancelled"])
}

// The gap check starts at the wake: audio lost before it cuts the pre-roll there, never the request.
@Test func aGapBeforeTheWakeCutsThePreRollAndOneAfterItStillRefuses() async throws {
    /// Verifies stretches of 20 ms packets, each `[from, from + count * 20 ms)` in seconds around the wake.
    func verify(_ stretches: [(from: TimeInterval, count: Int)]) async -> (HeyLifeLiveWords.VerifiedWords?, String?) {
        let live = HeyLifeLiveWords(every: .seconds(60))
        let hearings = Hearings()
        let ask = UUID()
        let why = Mutex<String?>(nil)
        live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
        for (index, stretch) in stretches.enumerated() {
            let start = wakeAt.addingTimeInterval(stretch.from)
            live.observe(
                packets: packets(count: stretch.count),
                deviceTimeMillis: Int64((start.timeIntervalSince1970 * 1000).rounded()),
                receivedAt: start.addingTimeInterval(Double(stretch.count) * 0.02), pageIndex: UInt64(600 + index))
        }
        let verified = await live.verifiedWords(
            ask: ask, within: .seconds(10), onSkip: { reason in why.withLock { $0 = reason } },
            verify: Verdicts("Hey Life, call the bank").verify)
        return (verified, why.withLock { $0 })
    }
    // Lost over 200 ms before the wake: what is left starts after the last gap, contiguous pre-roll kept.
    let cut = await verify([(-0.5, 5), (-0.125, 100)])  // 275 ms gap before the wake
    #expect(cut.0?.audioStart == wakeAt.addingTimeInterval(-0.125))
    #expect(cut.0?.audioEnd == wakeAt.addingTimeInterval(1.875))
    // An 83 ms gap before the wake no longer clips "Hey": the whole pre-roll stays.
    let smallBefore = await verify([(-0.5, 5), (-0.317, 100)])
    #expect(smallBefore.0?.audioStart == wakeAt.addingTimeInterval(-0.5))
    // The first packet back starts within one packet of the wake after a >200 ms pre-roll gap.
    #expect(await verify([(-0.5, 10), (0.02, 100)]).0?.audioStart == wakeAt.addingTimeInterval(0.02))
    // No gap: the whole pre-roll stays.
    #expect(await verify([(-0.5, 125)]).0?.audioStart == wakeAt.addingTimeInterval(-0.5))
    // Lost over the wake itself, or after it: up to 200 ms passes, over 200 ms refuses.
    #expect(await verify([(-0.5, 10), (0.1, 100)]).1 == "packet_gap_400ms")
    #expect(await verify([(-0.5, 5), (-0.1, 55), (1.083, 50)]).0 != nil)  // 83 ms gap passes
    #expect(await verify([(-0.5, 5), (-0.1, 55), (1.2, 50)]).0 != nil)  // 200 ms gap passes
    #expect(await verify([(-0.5, 5), (-0.1, 55), (1.22, 50)]).1 == "packet_gap_220ms")  // 220 ms gap refuses
    // Four 180 ms gaps add up past 200 ms and refuse.
    #expect(
        await verify([(-0.5, 50), (0.68, 25), (1.36, 25), (2.04, 25), (2.72, 25)]).1 == "packet_gap_360ms")
    // Normal single-packet jitter (<= 20 ms) is not summed into the 200 ms loss budget.
    var jittery: [(from: TimeInterval, count: Int)] = []
    var cursor = -0.5
    for _ in 0..<15 {
        jittery.append((cursor, 10))
        cursor += 0.22  // 200 ms of packets + 20 ms jitter (15 * 20 ms = 300 ms if mistakenly summed)
    }
    #expect(await verify(jittery).0 != nil)

    // Trailing-silence packet gap past `speechEnd` trims trailing silence instead of aborting, while an in-speech gap still refuses.
    let liveTrailing = HeyLifeLiveWords(every: .seconds(60))
    let hearingsTrailing = Hearings()
    let askTrailing = UUID()
    liveTrailing.follow(
        listening: askTrailing, since: wakeAt, hear: hearingsTrailing.hear, words: hearingsTrailing.said)
    let speechEnd = wakeAt.addingTimeInterval(1.0)
    // Intact speech [-0.2, 1.0], then 300 ms gap in trailing silence [1.3, 1.8].
    liveTrailing.observe(
        packets: packets(count: 60),
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(-0.2).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(1.0), pageIndex: 901)
    liveTrailing.observe(
        packets: packets(count: 25),
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(1.3).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(1.8), pageIndex: 902)
    let skipTrailing = Mutex<String?>(nil)
    let trimmed = await liveTrailing.verifiedWords(
        ask: askTrailing, through: wakeAt.addingTimeInterval(2.0), speechEnd: speechEnd, within: .seconds(5),
        onSkip: { reason in skipTrailing.withLock { $0 = $0 ?? reason } },
        verify: Verdicts("Hey Life, call the bank").verify)
    #expect(trimmed?.text == "Hey Life, call the bank")
    #expect(trimmed?.audioEnd == speechEnd)
    #expect(skipTrailing.withLock { $0 } == nil)

    // In-speech >200 ms gap with `speechEnd` set still refuses via `trimTrailingSilenceGaps`.
    let liveInSpeech = HeyLifeLiveWords(every: .seconds(60))
    let hearingsInSpeech = Hearings()
    let askInSpeech = UUID()
    liveInSpeech.follow(
        listening: askInSpeech, since: wakeAt, hear: hearingsInSpeech.hear, words: hearingsInSpeech.said)
    // [-0.2, 0.3], 300 ms gap inside speech, then [0.6, 1.0].
    liveInSpeech.observe(
        packets: packets(count: 25),
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(-0.2).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(0.3), pageIndex: 903)
    liveInSpeech.observe(
        packets: packets(count: 20),
        deviceTimeMillis: Int64((wakeAt.addingTimeInterval(0.6).timeIntervalSince1970 * 1000).rounded()),
        receivedAt: wakeAt.addingTimeInterval(1.0), pageIndex: 904)
    let skipInSpeech = Mutex<String?>(nil)
    let refusedInSpeech = await liveInSpeech.verifiedWords(
        ask: askInSpeech, through: wakeAt.addingTimeInterval(2.0), speechEnd: speechEnd, within: .seconds(5),
        onSkip: { reason in skipInSpeech.withLock { $0 = $0 ?? reason } },
        verify: Verdicts("Hey Life, call the bank").verify)
    #expect(refusedInSpeech == nil)
    #expect(skipInSpeech.withLock { $0 } == "packet_gap_300ms")
}

// MARK: Checked up to where his speech ended

@Test func onlyWhatHeSaidUpToTheCutIsCheckedAndTheRestStaysForHisFollowUp() async throws {
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    for second in 1...4 { page(live, at: Double(second), pageIndex: UInt64(700 + second)) }
    // A page lost after the cut is no gap in his request.
    page(live, at: 6, pageIndex: 706)
    let verdicts = Verdicts("Hey Life, call the bank")
    let cut = wakeAt.addingTimeInterval(2.5)
    let verified = await live.verifiedWords(ask: ask, through: cut, within: .seconds(10), verify: verdicts.verify)
    #expect(verified?.audioStart == wakeAt && verified?.audioEnd == cut)
    #expect(verdicts.asked.withLock { $0.count } == 1)
    let kept = live.retainedChunks(since: cut)
    #expect(kept.map(\.start) == [cut, wakeAt.addingTimeInterval(5)])
    // The hole after the cut still counts against a follow-up that would run over it.
    live.follow(
        listening: ask, since: cut, isContinuation: true, hear: hearings.hear, words: hearings.said)
    #expect(await live.verifiedWords(ask: ask, within: .seconds(10), verify: verdicts.verify) == nil)
}

@Test(arguments: [(1.2, "quiet_drop"), (3.2, nil)] as [(TimeInterval, String?)])
func aDictationAfterTheCutRefusesNothingAndOneBeforeItStillDoes(dictatedAt: TimeInterval, why: String?) async {
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let dictated = Mutex(false)
    live.setQuietGuard(.init(isActiveDictation: { _ in dictated.withLock { $0 } }, quietRanges: { _ in [] }))
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    for second in 1...5 {
        dictated.withLock { $0 = Double(second) == dictatedAt.rounded(.up) }
        page(live, at: Double(second), pageIndex: UInt64(720 + second))
    }
    let reason = Mutex<String?>(nil)
    let verified = await live.verifiedWords(
        ask: ask, through: wakeAt.addingTimeInterval(2.5), within: .seconds(10),
        onSkip: { why in reason.withLock { $0 = why } }, verify: Verdicts("Hey Life, call the bank").verify)
    #expect(reason.withLock { $0 } == why)
    #expect((verified != nil) == (why == nil))
    // His follow-up from the cut on runs over the dictation: never joined across it.
    guard why == nil else { return }
    live.follow(
        listening: ask, since: wakeAt.addingTimeInterval(2.5), isContinuation: true, hear: hearings.hear,
        words: hearings.said)
    _ = await live.verifiedWords(
        ask: ask, within: .seconds(10), onSkip: { why in reason.withLock { $0 = why } },
        verify: Verdicts("and the notary").verify)
    #expect(reason.withLock { $0 } == "quiet_drop")
}

@Test func aQuietRangePutOverWhatCameAfterTheCutRefusesNothing() async {
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    for second in 1...4 { page(live, at: Double(second), pageIndex: UInt64(740 + second)) }
    let range = CaptureInstant(wakeAt.addingTimeInterval(3))..<CaptureInstant(wakeAt.addingTimeInterval(4))
    live.setQuietGuard(
        .init(isActiveDictation: { _ in false }, quietRanges: { span in span.overlaps(range) ? [range] : [] }))
    let verdicts = Verdicts("Hey Life, call the bank")
    let verified = await live.verifiedWords(
        ask: ask, through: wakeAt.addingTimeInterval(2.5), within: .seconds(10), verify: verdicts.verify)
    #expect(verified?.audioEnd == wakeAt.addingTimeInterval(2.5))
}

@Test func eachWordIsPlacedOnThePendantsClockEvenPastAGapTheAudioJoined() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    // Heard as 2 s of audio: 1 s from the wake, then, after 3 s the pendant never sent, 1 s more.
    hearings.answer.withLock {
        $0 = .words(
            "Hey Life stop",
            timed: [
                .init(text: "Hey", start: 0.1, end: 0.4), .init(text: "Life", start: 0.5, end: 1),
                .init(text: "stop", start: 1.25, end: 1.75),
            ])
    }
    live.follow(listening: UUID(), since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 760)
    page(live, at: 5, pageIndex: 764)
    let both = { hearings.previews.withLock { $0.first { $0.audioEnd == wakeAt.addingTimeInterval(5) } } }
    for _ in 0..<1000 where both() == nil { try await Task.sleep(for: .milliseconds(5)) }
    let timed = try #require(both()).timed
    let seconds = timed.map { word in
        [word.start, word.end].map { (($0.timeIntervalSince(wakeAt)) * 100).rounded() / 100 }
    }
    #expect(seconds == [[0.1, 0.4], [0.5, 1], [4.25, 4.75]])
    live.reset()
}

@Test func speculativeVerifiedWordsLeavesListeningOpenSoResumedSpeechStillAppendsPackets() async {
    let live = HeyLifeLiveWords(every: .seconds(60))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1, pageIndex: 770)
    page(live, at: 2, pageIndex: 771)

    let verdicts = Verdicts("Hey Life, call the bank")
    let spec = await live.speculativeVerifiedWords(
        ask: ask, through: wakeAt.addingTimeInterval(2), within: .seconds(5), verify: verdicts.verify)
    #expect(spec?.text == "Hey Life, call the bank")
    #expect(spec?.audioEnd == wakeAt.addingTimeInterval(2))

    // Resumed speech arrives AFTER speculative verify: packets MUST still append because isListening stayed true.
    page(live, at: 3, pageIndex: 772)
    let full = await live.verifiedWords(
        ask: ask, through: wakeAt.addingTimeInterval(3), within: .seconds(5), verify: verdicts.verify)
    #expect(full?.audioEnd == wakeAt.addingTimeInterval(3))
    #expect(verdicts.asked.withLock { $0.count } == 2)
}
