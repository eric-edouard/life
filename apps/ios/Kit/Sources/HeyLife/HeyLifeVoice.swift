import AudioPipeline
import Foundation
import Glance
import Synchronization

/// What `HeyLifeVoice` asks of its model: `SileroDetector`, or a test's own that fails.
protocol HeyLifeVoiceModel {
    var probabilities: [Float] { get }
    func append(_ samples: [Float]) throws
    func reset() throws
}

extension SileroDetector: HeyLifeVoiceModel {}

/// The one place that decides which of the Pendant's live frames are speech while an ask is heard: Silero, the recorder's
/// own voice check, never loudness, since a room can be louder than he is. Everything downstream still compares a level
/// with `SpokenAskState.speechLevel` (`HeyLifeSpeechEnd`, `HeyLifeTurnRecord`, the reopen rule, `SpokenAsks`): this puts
/// each level on its true side of it, and the meter still moves with the sound. Anyone's voice counts, not his alone.
///
/// Its state carries on over audio that follows on, and starts over at a gap or an older instant (a new wake's kept
/// audio). While Silero can't be loaded or fails, the loudness decides as it did.
public final class HeyLifeVoice: Sendable {
    /// One live page: its level and each `HeyLifeSpeechEnd.frame`'s.
    public struct Heard: Sendable, Equatable {
        public let level: Double
        public let frames: [Double]
    }

    /// The audio heard in one go so far.
    private struct Stretch {
        var silero: (any HeyLifeVoiceModel)?
        var end: Date?
        var samples = 0
        var hasFailed = false

        mutating func voiced(
            _ pcm: [Int16], start: Date?, frames: Int, load: () throws -> any HeyLifeVoiceModel
        ) throws -> [Bool] {
            let silero = try self.silero ?? load()
            self.silero = silero
            let follows =
                if let start, let end { abs(start.timeIntervalSince(end)) <= HeyLifeSpeechEnd.joinTolerance } else {
                    false
                }
            if !follows {
                try silero.reset()
                samples = 0
            }
            let first = samples
            try silero.append(pcm.map { Float($0) / 32_768 })
            samples += pcm.count
            end = start?.addingTimeInterval(Double(pcm.count) / Double(PendantAudio.sampleRate))
            let size = Int(Double(PendantAudio.sampleRate) * HeyLifeSpeechEnd.frame)
            let heard = silero.probabilities
            return (0..<frames).map { index in
                // Every whole Silero frame touching this one; what is left of the last waits for the next page.
                let from = (first + index * size) / SileroDetector.frame
                let to = (first + min((index + 1) * size, pcm.count) - 1) / SileroDetector.frame
                return heard.dropFirst(from).prefix(to - from + 1).contains { $0 >= HeyLifeSpeechEnd.voice }
            }
        }
    }

    private let stretch = Mutex(Stretch())
    private let load: @Sendable () throws -> any HeyLifeVoiceModel
    private let failed: @Sendable (_ error: any Error) -> Void

    /// `failed` hears the first failure only.
    @preconcurrency
    public convenience init(failed: @escaping @Sendable (_ error: any Error) -> Void) {
        self.init(load: { try SileroDetector() }, failed: failed)
    }

    init(
        load: @escaping @Sendable () throws -> any HeyLifeVoiceModel,
        failed: @escaping @Sendable (_ error: any Error) -> Void
    ) {
        self.load = load
        self.failed = failed
    }

    /// Loads and warms the model, so no wake waits for it.
    public func prepare() { _ = hear([Int16](repeating: 0, count: SileroDetector.frame), start: nil) }

    /// 16 kHz audio starting at `start` on the capture clock; nil when that is unknown, so it follows nothing.
    public func hear(_ pcm: [Int16], start: Date?) -> Heard {
        let level = HeyLifeSpeechEnd.level(of: pcm)
        let frames = HeyLifeSpeechEnd.levels(of: pcm, sampleRate: PendantAudio.sampleRate)
        guard let voiced = voiced(pcm, start: start, frames: frames.count) else {
            return Heard(level: level, frames: frames)
        }
        func side(_ level: Double, _ isVoice: Bool) -> Double {
            isVoice ? max(level, SpokenAskState.speechLevel) : min(level, SpokenAskState.speechLevel - 0.01)
        }
        // Two frames make the page speech, as they reopen an ask (`HeyLifeRun.heardPage`).
        return Heard(level: side(level, voiced.count { $0 } >= 2), frames: zip(frames, voiced).map(side))
    }

    /// Whether each of `frames` frames holds a voice; nil when Silero can't say.
    private func voiced(_ pcm: [Int16], start: Date?, frames: Int) -> [Bool]? {
        let (voiced, error) = stretch.withLock { state -> ([Bool]?, (any Error)?) in
            do {
                return (try state.voiced(pcm, start: start, frames: frames, load: load), nil)
            } catch {
                let isFirst = !state.hasFailed
                state = Stretch(hasFailed: true)
                return (nil, isFirst ? error : nil)
            }
        }
        if let error { failed(error) }
        return voiced
    }
}
