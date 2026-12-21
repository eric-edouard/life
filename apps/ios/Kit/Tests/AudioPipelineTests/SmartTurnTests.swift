import AudioPipeline
import CryptoKit
import Foundation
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
