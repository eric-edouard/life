import Foundation

/// How far Apple's words can be trusted. In a language it wasn't asked to hear, Apple writes sound-alikes it isn't sure
/// of, or writes nothing for that stretch and stays sure of the rest: so both the words' confidence and the voice left
/// without sure words count (measured in `plan/2026-12-23-dictation-without-a-choice.md`).
internal enum Doubt: Equatable {
    case sure, mild, strong

    private static let frameSamples: Int = 800
    private static let frameSeconds: Double = 0.05
    /// Voice is within this of the recording's loud end, and over a quiet room's own noise (near -60 dBFS).
    private static let voiceRange: Double = 18
    private static let voiceFloor: Double = -45
    /// A word vouches for the voice around it too: its times are tighter than its sound.
    private static let wordMargin: Double = 0.25
    private static let sureWord: Double = 0.6
    private static let mildBelow: (mean: Double, uncovered: Double) = (0.75, 2)
    private static let strongBelow: (mean: Double, uncovered: Double) = (0.5, 3)

    internal static func of(_ heard: AppleSpeechDictation.Heard, pcm16kMono: Data) -> Self {
        let voice: [Double] = voiceTimes(in: pcm16kMono)
        guard !voice.isEmpty else { return .sure }
        let sure: [AppleSpeechDictation.Word] = heard.words.filter { $0.confidence >= sureWord }
        let uncovered: Double =
            Double(
                voice.count { time in
                    !sure.contains { $0.start - wordMargin <= time && time <= $0.end + wordMargin }
                }) * frameSeconds
        let mean: Double = heard.confidence ?? 1
        if mean < strongBelow.mean || uncovered > strongBelow.uncovered { return .strong }
        return mean < mildBelow.mean || uncovered > mildBelow.uncovered ? .mild : .sure
    }

    /// Whether anyone speaks in it at all, as far as loudness tells.
    internal static func hasVoice(_ pcm16kMono: Data) -> Bool { !voiceTimes(in: pcm16kMono).isEmpty }

    /// When each 50 ms frame of voice starts, in seconds.
    private static func voiceTimes(in pcm: Data) -> [Double] {
        let levels: [Double] = pcm.withUnsafeBytes { raw in
            let samples: UnsafeBufferPointer<Int16> = raw.bindMemory(to: Int16.self)
            return stride(from: 0, to: samples.count - samples.count % frameSamples, by: frameSamples).map { start in
                let power: Double = samples[start..<start + frameSamples].reduce(0) { sum, sample in
                    let value = Double(Int16(littleEndian: sample)) / Double(Int16.max)
                    return sum + value * value
                }
                return 10 * log10(max(power / Double(frameSamples), 1e-12))
            }
        }
        guard !levels.isEmpty else { return [] }
        let loud: Double = levels.sorted()[Int(Double(levels.count) * 0.95)]
        let floor: Double = max(loud - voiceRange, voiceFloor)
        return levels.indices.filter { levels[$0] > floor }.map { Double($0) * frameSeconds }
    }
}
