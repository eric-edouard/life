@testable import AudioPipeline
import Foundation
import Synchronization
import Testing

// A "Hey Life" ask's live words, with made-up pages: one second of 20 ms packets each.

private let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
private let second = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 50)

private final class Hearings: Sendable {
    struct Hearing: Equatable { var bytes: Int, from: Date, to: Date }
    let heard = Mutex<[Hearing]>([])
    let words = Mutex<[(String, UUID)]>([])
    let answer = Mutex<HeyLifeLiveWords.Heard>(.words("Book a table"))

    var hear: HeyLifeLiveWords.Hear {
        { [self] ogg, from, to in
            heard.withLock { $0.append(.init(bytes: ogg.count, from: from, to: to)) }
            return answer.withLock { $0 }
        }
    }

    var said: @Sendable (String, UUID) async -> Void {
        { [self] text, ask in words.withLock { $0.append((text, ask)) } }
    }

    var count: Int { heard.withLock { $0.count } }

    /// Waits (briefly) until at least `n` hearings ran.
    func reach(_ n: Int) async {
        for _ in 0..<1000 where count < n { try? await Task.sleep(for: .milliseconds(5)) }
    }
}

/// A page received `at` seconds after the wake, its pendant stamp `lag` seconds before its receipt less its length.
private func page(_ words: HeyLifeLiveWords, at: TimeInterval, lag: TimeInterval = 0) {
    let received = wakeAt.addingTimeInterval(at)
    let stamped = received.addingTimeInterval(-1 - lag)
    words.observe(
        packets: second, deviceTimeMillis: Int64(stamped.timeIntervalSince1970 * 1000), receivedAt: received)
}

@Test func anAskIsHeardWhileItListensThenOnceMoreThenNever() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    page(live, at: 0.5)  // before any ask: not kept
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1)
    await hearings.reach(1)
    let first = try #require(hearings.heard.withLock { $0.first })
    #expect(first.from == wakeAt && first.to == wakeAt.addingTimeInterval(1))
    #expect(hearings.words.withLock { $0.map(\.0) } == ["Book a table"])
    #expect(hearings.words.withLock { $0.map(\.1) } == [ask])
    // No new frames, no new hearing.
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 1)
    // Listening ends with frames not heard yet: one last hearing of all of them, then nothing.
    page(live, at: 2)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
    #expect(hearings.count == 2)
    let last = try #require(hearings.heard.withLock { $0.last })
    #expect(last.bytes > first.bytes && last.to == wakeAt.addingTimeInterval(2))
    page(live, at: 3)
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 2)
}

@Test func theSameAskListeningAgainKeepsWhatItHeard() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1)
    await hearings.reach(1)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
    // A later wake joined the ask: its words go on from all it heard, never from the new frames alone.
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 20)
    await hearings.reach(2)
    let again = try #require(hearings.heard.withLock { $0.last })
    #expect(again.from == wakeAt && again.to == wakeAt.addingTimeInterval(20))
    #expect(again.bytes > hearings.heard.withLock { $0[0].bytes })
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func aNewerAskDropsTheOlderOnesFramesAndWords() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    let (older, newer) = (UUID(), UUID())
    live.follow(listening: older, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1)
    await hearings.reach(1)
    let later = wakeAt.addingTimeInterval(60)
    live.follow(listening: newer, since: later, hear: hearings.hear, words: hearings.said)
    page(live, at: 61)
    await hearings.reach(2)
    let heard = try #require(hearings.heard.withLock { $0.last })
    #expect(heard.from == later && heard.bytes == hearings.heard.withLock { $0[0].bytes })
    #expect(hearings.words.withLock { $0.map(\.1) } == [older, newer])
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}

@Test func offOrNoSpeechServiceStopsTheAskHeldTriesAgain() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    hearings.answer.withLock { $0 = .held }
    let ask = UUID()
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 1)
    await hearings.reach(1)
    page(live, at: 2)
    await hearings.reach(2)
    #expect(hearings.count == 2 && hearings.words.withLock { $0.isEmpty })
    hearings.answer.withLock { $0 = .stop }
    page(live, at: 3)
    await live.settled()
    #expect(hearings.count == 3)
    // Stopped: more frames, and even listening again, bring no more hearings.
    page(live, at: 4)
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    live.follow(listening: ask, since: wakeAt, hear: hearings.hear, words: hearings.said)
    page(live, at: 5)
    try await Task.sleep(for: .milliseconds(40))
    #expect(hearings.count == 3)
}

@Test func theStretchHoldsEveryFrameByThePendantsOwnClock() async throws {
    let live = HeyLifeLiveWords(every: .milliseconds(10))
    let hearings = Hearings()
    live.follow(listening: UUID(), since: wakeAt, hear: hearings.hear, words: hearings.said)
    // A catch-up burst: pages received together, captured earlier; one from before the wake is not this ask's.
    page(live, at: 10, lag: 30)
    page(live, at: 10, lag: 8)
    page(live, at: 10, lag: 7)
    await hearings.reach(1)
    let heard = try #require(hearings.heard.withLock { $0.first })
    // `from` is the pendant's stamp (1 s after the wake), not the receipt less its length (9 s after); `to` the receipt.
    #expect(heard.from == wakeAt.addingTimeInterval(1) && heard.to == wakeAt.addingTimeInterval(10))
    live.follow(listening: nil, since: nil, hear: hearings.hear, words: hearings.said)
    await live.settled()
}
