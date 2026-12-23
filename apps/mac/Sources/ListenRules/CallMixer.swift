/// The two sides of a call as one mono track: what the computer plays and what the microphone hears, each placed by
/// when it was captured, so a side that starts late or drops out never shifts the other.
public struct CallMixer: Sendable {
    public enum Side: Sendable { case computer, microphone }

    public static let sampleRate = 16_000
    /// One 20 ms packet.
    public static let packetSamples = 320
    /// A buffer this close to where its side stopped goes on from there: two clocks never agree to the sample.
    private static let tolerance = sampleRate / 25
    /// How long a side is waited for before the other goes on without it.
    private static let patience = 0.5

    /// One side: its samples not given out yet, and where its last buffer ended.
    private struct Track: Sendable {
        var samples: [Float] = []
        var end: Int?

        func sample(_ index: Int) -> Float { index < samples.count ? samples[index] : 0 }
    }

    private let start: Double
    /// Samples given out so far; both sides' waiting samples begin here.
    private var given = 0
    private var computer = Track()
    private var microphone = Track()

    /// A track that begins at `start`, in seconds of the clock the buffers are stamped with.
    public init(start: Double) { self.start = start }

    /// `samples` of `side`, captured from `time` on.
    public mutating func add(_ samples: [Float], from side: Side, at time: Double) {
        switch side {
        case .computer: Self.place(samples, in: &computer, at: position(time), after: given)
        case .microphone: Self.place(samples, in: &microphone, at: position(time), after: given)
        }
    }

    /// The whole packets both sides have reached by `now`, or that a silent side was waited for long enough.
    public mutating func take(now: Double) -> [Float] {
        let reached = min(computer.samples.count, microphone.samples.count)
        let waited = position(now - Self.patience) - given
        return give(max(reached, waited) / Self.packetSamples)
    }

    /// Everything left, its last packet filled with silence: the call is over.
    public mutating func finish() -> [Float] {
        let left = max(computer.samples.count, microphone.samples.count)
        return give((left + Self.packetSamples - 1) / Self.packetSamples)
    }

    private func position(_ time: Double) -> Int { Int(((time - start) * Double(Self.sampleRate)).rounded()) }

    private static func place(_ samples: [Float], in track: inout Track, at position: Int, after given: Int) {
        let goesOn = track.end.flatMap { abs(position - $0) <= tolerance ? $0 : nil }
        let start = goesOn ?? position
        let next = given + track.samples.count
        if start > next { track.samples.append(contentsOf: repeatElement(0, count: start - next)) }
        // What is there already, or was given out without it, is never heard twice.
        track.samples.append(contentsOf: samples.dropFirst(max(0, next - start)))
        track.end = max(track.end ?? start, start + samples.count)
    }

    private mutating func give(_ packets: Int) -> [Float] {
        guard packets > 0 else { return [] }
        let count = packets * Self.packetSamples
        let mixed = (0..<count).map { index in
            max(-1, min(1, computer.sample(index) + microphone.sample(index)))
        }
        computer.samples.removeFirst(min(count, computer.samples.count))
        microphone.samples.removeFirst(min(count, microphone.samples.count))
        given += count
        return mixed
    }
}
