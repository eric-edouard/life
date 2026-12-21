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

    public init() throws {
        guard let url = Self.url else { throw CocoaError(.fileNoSuchFile) }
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
