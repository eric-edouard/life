@testable import AudioPipeline
import CryptoKit
import Foundation
import PendantProtocol
import Testing

@Test func theBundledSmartTurnIsTheFilePinnedByItsHash() throws {
    let url = try #require(SmartTurn.url)
    for (file, sha256) in SmartTurn.pinned {
        let data = try Data(contentsOf: url.appendingPathComponent(file))
        let actual = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        #expect(actual == sha256, "\(file)")
    }
}

@Test func smartTurnLoadsAndAnswersAProbabilityForAShortOrALongTurn() throws {
    let model = try SmartTurn()
    // A made-up tone, 2 s (zeros in front) and 10 s (only the last 8 s count).
    let tone = (0..<160_000).map { Int16(8_000 * sin(Double($0) * 2 * .pi * 220 / 16_000)) }
    for samples in [tone.suffix(32_000), tone[...]] {
        let probability = try model.probability(of: samples)
        #expect(probability.isFinite && (0...1).contains(probability))
    }
}

@Test func missingSmartTurnModelThrowsCleanly() {
    #expect(throws: (any Error).self) { _ = try SmartTurn(url: nil) }
    let missing = FileManager.default.temporaryDirectory.appendingPathComponent("missing-\(UUID()).mlmodelc")
    #expect(throws: (any Error).self) { _ = try SmartTurn(url: missing) }
}

@Test func smartTurnAudioSeedsFromRetainedChunksAndDeduplicatesOverlappingLivePages() throws {
    let wakeStart = Date(timeIntervalSince1970: 1_800_000_000)
    let encoder = try OpusPacketEncoder(bitRate: 24_000)
    // Two 1.0 s pages of real Opus packets: trigger page [0..1 s] and live page [1..2 s].
    let tone = (0..<16_000).map { Float(0.35 * sin(Double($0) * 2 * .pi * 330 / 16_000)) }
    let allPackets = try encoder.encode(tone + tone) + encoder.encode(nil)
    let page1 = Array(allPackets.prefix(50))
    let page2 = Array(allPackets.dropFirst(50).prefix(50))
    #expect(page1.count == 50 && page2.count == 50)

    let live = HeyLifeLiveWords(every: .seconds(60))
    let startMs = Int64((wakeStart.timeIntervalSince1970 * 1000).rounded())
    live.observe(packets: page1, deviceTimeMillis: startMs, receivedAt: wakeStart.addingTimeInterval(1.0), pageIndex: 1)
    live.observe(
        packets: page2, deviceTimeMillis: startMs + 1_000, receivedAt: wakeStart.addingTimeInterval(2.0), pageIndex: 2)

    // Seed once from retainedChunks(since: wake.start) including the triggering page.
    let chunks = live.retainedChunks(since: wakeStart)
    #expect(chunks.count == 1)
    let decoded = HeyLifeLiveWords.decode(chunks)
    #expect(decoded.count == 1)
    #expect(decoded[0].pcm.count == 32_000)

    var audio = SmartTurnAudio()
    for (start, pcm) in decoded { audio.keep(pcm, from: start) }
    #expect(audio.samples.count == 32_000)
    #expect(audio.end == wakeStart.addingTimeInterval(2.0))

    // Concurrent duplicate live delivery of page 2 [1..2 s] must not duplicate samples.
    let liveDecoder = try LiveOpusDecoder()
    let page2Pcm = liveDecoder.decodeInt16(page2)
    audio.keep(page2Pcm, from: wakeStart.addingTimeInterval(1.0))
    #expect(audio.samples.count == 32_000)
    #expect(audio.end == wakeStart.addingTimeInterval(2.0))

    // Partially overlapping live page [1.5..2.5 s]: only the uncovered 0.5 s (8,000 samples) is appended.
    let halfOverlap = [Int16](repeating: 4_000, count: 16_000)
    audio.keep(halfOverlap, from: wakeStart.addingTimeInterval(1.5))
    #expect(audio.samples.count == 40_000)
    #expect(audio.end == wakeStart.addingTimeInterval(2.5))

    // Gap [2.5..3.0 s] is zero-filled before page [3.0..3.5 s].
    audio.keep([Int16](repeating: 2_000, count: 8_000), from: wakeStart.addingTimeInterval(3.0))
    #expect(audio.samples.count == 56_000)
    #expect(audio.samples[40_000..<48_000].allSatisfy { $0 == 0 })

    // Slicing from wakeStart to +2.0 s returns 32,000 samples; forget clears buffer.
    let slice = try #require(audio.slice(from: wakeStart, to: wakeStart.addingTimeInterval(2.0)))
    #expect(slice.count == 32_000)
    audio.forget()
    #expect(audio.samples.isEmpty && audio.end == nil)
    #expect(audio.slice(from: wakeStart, to: wakeStart.addingTimeInterval(2.0)) == nil)
}
