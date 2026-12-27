import AVFoundation
import CoreAudio

/// This phone's microphone into a `DictationRecording`: the input node's taps are resampled to 16 kHz mono and handed
/// over in order. The audio session is the caller's (`AudioSessionOwner`). The recording ends on its own, its error
/// kept for `stop`, when the engine's set-up changes (the microphone's route lost), the queue overflows, or a buffer
/// can't be converted or encoded: a recording with a hole is never handed over as whole.
@preconcurrency
@MainActor
public final class MicCapture {
    /// Stream of audio tap buffers delivered from the input node.
    public typealias Buffers = AsyncThrowingStream<TapBuffer, any Error>
    /// About 2 s of tap buffers at 1024 frames (~21 ms at 48 kHz) waiting for the main actor.
    private static let queued: Int = 100
    /// Tap buffer size (AVAudioEngine default-scale chunks).
    nonisolated private static let tapBufferSize: AVAudioFrameCount = 1024

    /// Encoded audio accumulator for this capture run.
    public let recording: DictationRecording
    private let engine = AVAudioEngine()
    private var feed: Task<Void, Never>?
    private var sink: Buffers.Continuation?
    private var configChange: (any NSObjectProtocol)?
    private var failure: (any Error)?

    /// Creates a microphone capture writing into `encoding` and optional crash-safe `journalURL`.
    public init(
        encoding: DictationRecording.Encoding = .oggOpus, journalURL: URL? = nil,
        capMillis: Int64 = DictationRecording.capMillis
    ) throws {
        recording = try DictationRecording(encoding: encoding, capMillis: capMillis, journalURL: journalURL)
    }

    /// Opens the microphone. `ended` is told once if the recording ends on its own.
    @preconcurrency
    public func start(ended: @escaping @MainActor () -> Void) throws {
        let input = engine.inputNode
        let resampler = try Resampler(from: input.outputFormat(forBus: 0))
        let (buffers, sink) = Buffers.makeStream(bufferingPolicy: .bufferingOldest(Self.queued))
        #if os(iOS)
            // iOS 26.5 has no `installAudioTap`: the classic tap, copied out of the engine's reused buffer. Its block
            // runs on the engine's audio thread, so it is made outside the main actor (`tapBlock`).
            input.installTap(
                onBus: 0, bufferSize: Self.tapBufferSize, format: resampler.source, block: Self.tapBlock(into: sink))
        #else
            try input.installAudioTap(onBus: 0, bufferSize: Self.tapBufferSize, format: resampler.source) { buffer, _ in
                Self.offer(TapBuffer(AVAudioPCMBuffer(copying: buffer)), to: sink)
            }
        #endif
        self.sink = sink
        let recording = recording
        feed = Task { [weak self] in
            do {
                try await Self.take(buffers, with: resampler, into: recording)
            } catch {
                self?.failure = error
                ended()
            }
        }
        configChange = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { _ in MainActor.assumeIsolated { ended() } }
        engine.prepare()
        try engine.start()
    }

    /// Opens the microphone off the main thread so `AVAudioEngine.prepare()` / `start()` never hitches UI animations.
    @preconcurrency
    public func startAsync(ended: @escaping @MainActor () -> Void) async throws {
        let input = engine.inputNode
        let resampler = try Resampler(from: input.outputFormat(forBus: 0))
        let (buffers, sink) = Buffers.makeStream(bufferingPolicy: .bufferingOldest(Self.queued))
        #if os(iOS)
            input.installTap(
                onBus: 0, bufferSize: Self.tapBufferSize, format: resampler.source, block: Self.tapBlock(into: sink))
        #else
            try input.installAudioTap(onBus: 0, bufferSize: Self.tapBufferSize, format: resampler.source) { buffer, _ in
                Self.offer(TapBuffer(AVAudioPCMBuffer(copying: buffer)), to: sink)
            }
        #endif
        self.sink = sink
        let recording = recording
        feed = Task { [weak self] in
            do {
                try await Self.take(buffers, with: resampler, into: recording)
            } catch {
                self?.failure = error
                ended()
            }
        }
        configChange = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { _ in MainActor.assumeIsolated { ended() } }
        let engine = self.engine
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, any Error>) in
            DispatchQueue.global(qos: .userInitiated).async {
                do {
                    engine.prepare()
                    try engine.start()
                    cont.resume()
                } catch {
                    cont.resume(throwing: error)
                }
            }
        }
    }

    /// Closes the microphone at once: nothing more is heard. `stop` then takes what was.
    public func halt() {
        configChange.map(NotificationCenter.default.removeObserver)
        configChange = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        sink?.finish()  // what the tap handed over is still taken
    }

    /// Closes the microphone off the main thread and returns the encoded stream, or why it isn't whole.
    public func stop() async throws -> Data {
        configChange.map(NotificationCenter.default.removeObserver)
        configChange = nil
        let engine = self.engine
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            DispatchQueue.global(qos: .userInitiated).async {
                engine.inputNode.removeTap(onBus: 0)
                engine.stop()
                cont.resume()
            }
        }
        sink?.finish()
        await feed?.value
        if let failure { throw failure }
        return try recording.finish()
    }

    /// The classic tap's block, made here so it is not main-actor isolated: written inside `start` it would inherit the
    /// main actor, and the audio thread calling it trips Swift's isolation check (signal 5 on the first buffer, every
    /// dictation, 19 Dec 2026 builds).
    nonisolated static func tapBlock(into sink: Buffers.Continuation) -> AVAudioNodeTapBlock {
        { buffer, _ in offer(TapBuffer(copying: buffer), to: sink) }
    }

    /// The tap's side: a buffer the queue has no room for ends the stream with an overrun.
    nonisolated static func offer(_ buffer: TapBuffer, to sink: Buffers.Continuation) {
        if case .dropped = sink.yield(buffer) { sink.finish(throwing: AudioPipelineError.microphoneOverrun) }
    }

    /// The buffers in order into `recording`; the first that fails ends it, and its error is thrown.
    static func take(
        _ buffers: some AsyncSequence<TapBuffer, any Error>, with resampler: Resampler,
        into recording: DictationRecording
    ) async throws {
        for try await buffer in buffers {
            guard let pcm = buffer.pcm(as: resampler.source) else { throw AudioPipelineError.unsupportedInput }
            let samples = try resampler.samples(of: pcm)
            try recording.append(samples)
        }
    }
}

/// A tap's buffer copied out of the engine's reused one into plain bytes, so it is `Sendable` by construction and
/// crosses to the main actor; the consumer rebuilds the PCM buffer in the format it asked the tap for.
public struct TapBuffer: Sendable {
    let sampleRate: Double
    let channelCount: UInt32
    let frameLength: AVAudioFrameCount
    /// One entry per `AudioBuffer` of the source's list (one per channel when not interleaved).
    let planes: [Data]

    nonisolated init(_ owned: AVAudioPCMBuffer) {
        self.init(copying: owned)
    }

    nonisolated init(copying source: AVAudioPCMBuffer) {
        sampleRate = source.format.sampleRate
        channelCount = source.format.channelCount
        frameLength = source.frameLength
        planes = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: source.audioBufferList)).map {
            audio in
            guard let bytes = audio.mData else { return Data() }
            return Data(bytes: bytes, count: Int(audio.mDataByteSize))
        }
    }

    /// The samples as a buffer in `format`, or nil when the tap's format isn't that one.
    nonisolated func pcm(as format: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard
            format.sampleRate == sampleRate, format.channelCount == channelCount,
            let copy = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameLength)
        else { return nil }
        copy.frameLength = frameLength
        let to = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
        guard to.count == planes.count else { return nil }
        for (into, plane) in zip(to, planes) {
            guard let target = into.mData else { return nil }
            plane.withUnsafeBytes { raw in
                if let origin = raw.baseAddress {
                    target.copyMemory(from: origin, byteCount: min(Int(into.mDataByteSize), raw.count))
                }
            }
        }
        return copy
    }
}

/// One input format to 16 kHz mono float. The converter keeps its filter's state between buffers, so a stream
/// resampled in pieces matches one resampled whole.
final class Resampler {
    let source: AVAudioFormat
    private let target: AVAudioFormat
    private let converter: AVAudioConverter

    init(from source: AVAudioFormat) throws {
        guard
            let target = AVAudioFormat(
                commonFormat: .pcmFormatFloat32, sampleRate: Double(PendantAudio.sampleRate), channels: 1,
                interleaved: false),
            let converter = AVAudioConverter(from: source, to: target)
        else { throw AudioPipelineError.unsupportedInput }
        self.source = source
        self.target = target
        self.converter = converter
    }

    func samples(of buffer: AVAudioPCMBuffer) throws -> [Float] {
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * target.sampleRate / source.sampleRate) + 32
        guard buffer.format == source, let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else {
            throw AudioPipelineError.unsupportedInput
        }
        var given = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if given {
                status.pointee = .noDataNow
                return nil
            }
            given = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, let channel = out.floatChannelData else { throw AudioPipelineError.unsupportedInput }
        return Array(UnsafeBufferPointer(start: channel[0], count: Int(out.frameLength)))
    }
}
