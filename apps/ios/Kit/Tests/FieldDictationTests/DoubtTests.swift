import Foundation
@testable import FieldDictation
import Testing

/// 16 kHz mono PCM of made-up loudness: a level in dBFS for each stretch of seconds.
internal func pcm(_ stretches: [(seconds: Double, level: Double)]) -> Data {
    var data = Data()
    for (seconds, level) in stretches {
        let peak = Int16(pow(10, level / 20) * Double(Int16.max))
        for index in 0..<Int(seconds * 16_000) {
            withUnsafeBytes(of: (index.isMultiple(of: 2) ? peak : -peak).littleEndian) { data.append(contentsOf: $0) }
        }
    }
    return data
}

/// One word a half second long after another, from `start` to `end`, all as sure.
internal func words(_ start: Double, _ end: Double, sure confidence: Double) -> [AppleSpeechDictation.Word] {
    stride(from: start, to: end, by: 0.5).map { .init(start: $0, end: $0 + 0.5, confidence: confidence) }
}

@Suite
internal struct DoubtTests {
    private static let voice: Double = -20
    private static let room: Double = -60

    private func doubt(_ words: [AppleSpeechDictation.Word], in audio: Data) -> Doubt {
        .of(.init(text: "made up", words: words), pcm16kMono: audio)
    }

    @Test
    internal func surelyHeardVoiceIsSureAndALowMeanIsNot() {
        let audio: Data = pcm([(6, Self.voice)])
        #expect(doubt(words(0, 6, sure: 0.95), in: audio) == .sure)
        #expect(doubt(words(0, 6, sure: 0.7), in: audio) == .mild)
        #expect(doubt(words(0, 6, sure: 0.44), in: audio) == .strong, "another language's sound-alikes")
    }

    /// Measured 23 Dec 2026: a recording turning from English to French is 0.98 sure in English and loses its half.
    @Test
    internal func aLostStretchIsDoubtfulHoweverSureTheRest() {
        let audio: Data = pcm([(12, Self.voice)])
        #expect(doubt(words(0, 6, sure: 0.98), in: audio) == .strong)
        #expect(doubt(words(0, 4, sure: 0.98) + words(7, 12, sure: 0.98), in: audio) == .mild, "2.5 s in the middle")
        #expect(
            doubt(words(0, 4, sure: 0.98) + words(4, 8, sure: 0.3) + words(8, 12, sure: 0.98), in: audio) == .strong)
    }

    @Test
    internal func pausesAndRoomNoiseAreNoVoice() {
        #expect(doubt(words(0, 3, sure: 0.9), in: pcm([(3, Self.voice), (5, Self.room)])) == .sure)
        #expect(doubt(words(0, 3, sure: 0.9), in: pcm([(3, Self.voice), (5, -40)])) == .sure, "a louder room")
        #expect(doubt(words(0, 0.5, sure: 0.9), in: pcm([(0.5, Self.voice), (5, Self.room)])) == .sure)
        #expect(doubt([], in: pcm([(5, Self.room)])) == .sure)
        #expect(doubt([], in: Data()) == .sure)
        #expect(!Doubt.hasVoice(pcm([(5, Self.room)])) && Doubt.hasVoice(pcm([(5, Self.voice)])))
    }

    @Test
    internal func voiceWithNoWordAtAllIsStronglyDoubtful() {
        #expect(doubt([], in: pcm([(5, Self.voice)])) == .strong)
    }
}
