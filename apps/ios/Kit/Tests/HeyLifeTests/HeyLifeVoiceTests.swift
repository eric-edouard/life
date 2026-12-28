import AVFoundation
import AudioPipeline
import Foundation
import Glance
import Synchronization
import Testing
@testable import HeyLife

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

/// Synthetic speech, and a room louder than the level that counts as speech.
enum Sound {
    /// Where the fixture's speech ends.
    static let speechSeconds = 3.0

    static func speech() throws -> [Int16] {
        let url = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "AudioPipelineTests/Fixtures/vad-fixture.wav")
        let file = try AVAudioFile(forReading: url)
        let buffer = try #require(
            AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
        try file.read(into: buffer)
        let samples = UnsafeBufferPointer(start: buffer.floatChannelData?[0], count: Int(buffer.frameLength))
        return samples.prefix(Int(speechSeconds * 16_000)).map { Int16(max(-1, min(1, $0)) * 32_767) }
    }

    /// `seconds` of steady noise, each time the same.
    static func noise(_ seconds: Double) -> [Int16] {
        var seed: UInt64 = 1
        return (0..<Int(seconds * 16_000)).map { _ in
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int16(truncatingIfNeeded: Int(seed >> 48) - 32_768) / 32
        }
    }

    /// `speech` in the noise, which goes on for `noise` seconds after it.
    static func over(_ speech: [Int16], noise seconds: Double) -> [Int16] {
        let room = noise(Double(speech.count) / 16_000 + seconds)
        return room.enumerated().map { index, sample in
            index < speech.count ? Int16(clamping: Int(sample) + Int(speech[index])) : sample
        }
    }
}

/// Silero, failing at its second page.
private final class FailingModel: HeyLifeVoiceModel {
    private let silero: SileroDetector
    private var pages = 0
    var probabilities: [Float] { silero.probabilities }

    init() throws { silero = try SileroDetector() }

    func append(_ samples: [Float]) throws {
        pages += 1
        if pages == 2 { throw CocoaError(.featureUnsupported) }
        try silero.append(samples)
    }

    func reset() throws { try silero.reset() }
}

private func isSpeech(_ level: Double) -> Bool { level >= SpokenAskState.speechLevel }

@Suite struct HeyLifeVoiceTests {
    @Test func aLoudRoomIsNoSpeechAndTheMeterStillMoves() {
        let voice = HeyLifeVoice { Issue.record($0) }
        let room = Sound.noise(1.5)
        #expect(isSpeech(HeyLifeSpeechEnd.level(of: room)), "louder than the level that counted")
        let heard = voice.hear(room, start: t0)
        #expect(heard.frames.count == 15)
        #expect(!isSpeech(heard.level) && !heard.frames.contains(where: isSpeech))
        #expect(heard.level > 0.3)
    }

    @Test func pagesThatFollowOnAreHeardAsOneAndAGapOrAnOlderInstantStartsOver() throws {
        let speech = try Sound.speech()
        func pages(_ voice: HeyLifeVoice, from: Date, size: Int) -> [Double] {
            stride(from: 0, to: speech.count, by: size).flatMap { at in
                voice.hear(
                    Array(speech[at..<min(at + size, speech.count)]),
                    start: from.addingTimeInterval(Double(at) / 16_000)
                ).frames
            }
        }
        let whole = HeyLifeVoice { Issue.record($0) }.hear(speech, start: t0).frames
        let voice = HeyLifeVoice { Issue.record($0) }
        let paged = pages(voice, from: t0, size: 24_000)
        // Only the frame a page ends in may differ: its last 32 ms are whole with the next page.
        #expect(zip(whole, paged).count { isSpeech($0) != isSpeech($1) } <= 1)
        // Heard again from the same instant (a new wake's kept audio) and after a gap: as if for the first time.
        #expect(pages(voice, from: t0, size: 24_000) == paged)
        #expect(pages(voice, from: t0.addingTimeInterval(60), size: 24_000) == paged)
    }

    @Test func aVoiceCutOffByAGapSaysNothingOfWhatComesAfterIt() throws {
        let (speech, silence) = (try Sound.speech(), [Int16](repeating: 0, count: 1_600))
        let end = t0.addingTimeInterval(Sound.speechSeconds)
        let voice = HeyLifeVoice { Issue.record($0) }
        _ = voice.hear(speech, start: t0)
        #expect(voice.hear(silence, start: end).frames.contains(where: isSpeech), "its last sound carries over")
        _ = voice.hear(speech, start: t0)
        #expect(!voice.hear(silence, start: end.addingTimeInterval(5)).frames.contains(where: isSpeech))
    }

    @Test func withoutSileroTheLoudnessDecidesAndItSaysSoOnce() {
        let told = Mutex(0)
        let voice = HeyLifeVoice(
            load: { throw CocoaError(.fileNoSuchFile) }, failed: { _ in told.withLock { $0 += 1 } })
        let room = Sound.noise(1.5)
        for page in 0..<3 {
            let heard = voice.hear(room, start: t0.addingTimeInterval(Double(page) * 1.5))
            #expect(heard.level == HeyLifeSpeechEnd.level(of: room))
            #expect(heard.frames == HeyLifeSpeechEnd.levels(of: room, sampleRate: 16_000))
        }
        #expect(told.withLock { $0 } == 1)
    }

    @Test func aFailureAfterItWorkedLeavesThatPageToTheLoudnessAndTheNextToSileroAgain() {
        let told = Mutex(0)
        let loads = Mutex(0)
        let voice = HeyLifeVoice(
            load: {
                let isFirst = loads.withLock { count in
                    count += 1
                    return count == 1
                }
                return try isFirst ? FailingModel() : SileroDetector()
            }, failed: { _ in told.withLock { $0 += 1 } })
        let room = Sound.noise(1.5)
        let isHeard = (0..<3).map { isSpeech(voice.hear(room, start: t0.addingTimeInterval(Double($0) * 1.5)).level) }
        #expect(isHeard == [false, true, false])
        #expect(told.withLock { $0 } == 1)
        #expect(loads.withLock { $0 } == 2)
    }

    @Test func aPageCostsFarLessThanItLasts() {
        let voice = HeyLifeVoice { Issue.record($0) }
        let room = Sound.noise(1.5)
        let load = ContinuousClock().measure { voice.prepare() }
        let pages = ContinuousClock().measure {
            for page in 0..<20 { _ = voice.hear(room, start: t0.addingTimeInterval(Double(page) * 1.5)) }
        }
        print("hey-life-voice load \(load), per 1.5 s page \(pages / 20)")
        #expect(pages / 20 < .milliseconds(500))
    }
}
