import CoreML
import Foundation

/// Pipecat's Smart Turn v3.2 (Core ML, see Resources/SMART_TURN.md): the chance a speaker has finished his turn, from
/// the prosody of his last 8 s of 16 kHz speech, never his words. Loaded once; not thread-safe: one caller at a time.
public final class SmartTurn {
    public static let name = "smart-turn-3.2"
    public static let sampleRate = 16_000
    /// The model's window: 8 s at 16 kHz, most recent last, zeros in front of a shorter turn.
    public static let window = 128_000
    /// The bundled model's files and their SHA-256, as fetched (`SMART_TURN.md`).
    public static let pinned: [String: String] = [
        "analytics/coremldata.bin": "1646746d0029e78d26be065e62602d4f89e51013ec238b653adf7d7d21057f89",
        "coremldata.bin": "9245ac99889c9d738cba6c89da9e851fd16488bf8effbc15a109d06b401c9383",
        "model.mil": "41a6d9ac0f7d01d738e56ecdf4435e55f139591541b7cf1a4dba6b9ce2f1c9ef",
        "weights/weight.bin": "b6295316741a0149e1fcab7cdf030e1b9bfb0eef778207accee91a2a9703a39c",
    ]

    /// The bundled model's folder.
    public static var url: URL? { Bundle.module.url(forResource: "smart-turn-v3.2", withExtension: "mlmodelc") }

    private let model: MLModel
    private let input: MLMultiArray

    public init(url: URL? = SmartTurn.url) throws {
        guard let url else { throw CocoaError(.fileNoSuchFile) }
        let configuration = MLModelConfiguration()
        // CPU only: the pendant's pages arrive in the background, where iOS refuses GPU and Neural Engine work.
        configuration.computeUnits = .cpuOnly
        model = try MLModel(contentsOf: url, configuration: configuration)
        input = try MLMultiArray(shape: [1, NSNumber(value: Self.window)], dataType: .float32)
    }

    /// The chance (0 to 1) that the turn ending with `pcm`'s last sample is complete; only the last `window` count.
    public func probability(of pcm: some Collection<Int16>) throws -> Float {
        let pointer = input.dataPointer.assumingMemoryBound(to: Float.self)
        let tail = pcm.suffix(Self.window)
        let offset = Self.window - tail.count
        pointer.update(repeating: 0, count: offset)
        for (index, sample) in tail.enumerated() { pointer[offset + index] = Float(sample) / 32768 }
        let output = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: ["audio": input]))
        guard let probability = output.featureValue(for: "probability")?.multiArrayValue else {
            throw CocoaError(.coderReadCorrupt)
        }
        return probability[0].floatValue
    }
}

/// Deduplicated 8 s rolling 16 kHz PCM window for Smart Turn: seeded from `HeyLifeLiveWords.retainedChunks(since:)`
/// and extended by live pages. Overlapping or already-covered pages are trimmed/skipped, and gaps are zero-filled.
public struct SmartTurnAudio: Sendable, Equatable {
    private static let gapThreshold: TimeInterval = 0.005

    /// The newest audio kept, at most `SmartTurn.window` samples, ending at `end`.
    public private(set) var samples: [Int16] = []
    public private(set) var end: Date?

    public init() {}

    /// Appends 16 kHz `pcm` starting at `start`, deduplicating any prefix already covered and zero-filling gaps.
    public mutating func keep(_ pcm: [Int16], from start: Date) {
        guard !pcm.isEmpty else { return }
        let rate = Double(SmartTurn.sampleRate)
        let chunkEnd = start.addingTimeInterval(Double(pcm.count) / rate)
        if let end {
            let gap = start.timeIntervalSince(end)
            if gap < 0 {
                let overlap = Int((end.timeIntervalSince(start) * rate).rounded())
                guard overlap < pcm.count else { return }
                samples += pcm.dropFirst(overlap)
            } else {
                if gap > Self.gapThreshold {
                    samples += repeatElement(0, count: min(Int((gap * rate).rounded()), SmartTurn.window))
                }
                samples += pcm
            }
        } else {
            samples = pcm
        }
        if samples.count > SmartTurn.window {
            samples.removeFirst(samples.count - SmartTurn.window)
        }
        self.end = chunkEnd
    }

    /// The turn's audio from `from` to `to`, at most `SmartTurn.window`; nil when no audio covers that range.
    public func slice(from: Date, to: Date) -> ArraySlice<Int16>? {
        guard let end, !samples.isEmpty, to > from else { return nil }
        let rate = Double(SmartTurn.sampleRate)
        let after = max(0, Int((end.timeIntervalSince(to) * rate).rounded()))
        let turn = max(0, Int((to.timeIntervalSince(from) * rate).rounded()))
        guard turn > 0 else { return nil }
        let slice = samples.dropLast(min(after, samples.count)).suffix(turn)
        return slice.isEmpty ? nil : slice
    }

    public mutating func forget() {
        samples.removeAll()
        end = nil
    }
}
