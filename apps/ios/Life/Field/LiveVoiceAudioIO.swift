import AVFAudio
import AudioPipeline
import Foundation
import LifeTransport

/// One-engine duplex audio driver for live voice: system voice processing on for echo cancellation,
/// 16 kHz mono Int16 LE capture up, 24 kHz mono Int16 LE playback down through `AVAudioUnitTimePitch`.
@MainActor
final class LiveVoiceAudioIO: LiveVoiceAudio {
    private static let tapBufferSize: AVAudioFrameCount = 1024
    private static let inputRate: Double = 16_000
    private static let outputRate: Double = 24_000

    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private let timePitch = AVAudioUnitTimePitch()
    private var lease: AudioSessionOwner.Lease?
    private var configChange: (any NSObjectProtocol)?
    private var isMuted = false
    private var isRunning = false
    private var playbackFormat: AVAudioFormat?
    private var isAttached = false

    func start(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) async throws {
        guard await AVAudioApplication.requestRecordPermission() else {
            throw LiveVoiceAudioError.permissionDenied
        }
        let lease: AudioSessionOwner.Lease
        do {
            lease = try await AudioSessionOwner.shared.takeAsync(.conversation) {
                onEnded()
            }
        } catch {
            throw LiveVoiceAudioError.failed
        }
        self.lease = lease

        do {
            try setupAndStartEngine(onPCM: onPCM, onEnded: onEnded)
            isRunning = true
        } catch {
            await stop()
            throw LiveVoiceAudioError.failed
        }
    }

    func play(pcm24k: Data, speed: Double, onFinished: @escaping @MainActor () -> Void) {
        guard isRunning, let format = playbackFormat, !pcm24k.isEmpty else {
            onFinished()
            return
        }
        let frameCount = pcm24k.count / 2
        guard frameCount > 0,
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount)),
            let channel = buffer.floatChannelData?[0]
        else {
            onFinished()
            return
        }
        buffer.frameLength = AVAudioFrameCount(frameCount)
        pcm24k.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: Int16.self)
            for i in 0..<frameCount {
                channel[i] = Float(Int16(littleEndian: samples[i])) / 32768.0
            }
        }
        timePitch.rate = Float(min(max(speed, 0.7), 1.5))
        if !playerNode.isPlaying {
            playerNode.play()
        }
        playerNode.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in
            Task { @MainActor in onFinished() }
        }
    }

    func interruptPlayback() {
        guard isRunning else { return }
        playerNode.stop()
        playerNode.reset()
        playerNode.play()
    }

    func stopCapture() {
        engine.inputNode.removeTap(onBus: 0)
    }

    func setMuted(_ muted: Bool) {
        isMuted = muted
    }

    func stop() async {
        isRunning = false
        if let configChange {
            NotificationCenter.default.removeObserver(configChange)
            self.configChange = nil
        }
        let engine = self.engine
        let player = self.playerNode
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            DispatchQueue.global(qos: .userInitiated).async {
                engine.inputNode.removeTap(onBus: 0)
                player.stop()
                engine.stop()
                cont.resume()
            }
        }
        if let activeLease = lease {
            lease = nil
            await AudioSessionOwner.shared.releaseAsync(activeLease)
        }
    }

    private func setupAndStartEngine(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) throws {
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(true)

        guard
            let playFormat = AVAudioFormat(
                commonFormat: .pcmFormatFloat32, sampleRate: Self.outputRate, channels: 1, interleaved: false),
            let targetInputFormat = AVAudioFormat(
                commonFormat: .pcmFormatInt16, sampleRate: Self.inputRate, channels: 1, interleaved: true)
        else { throw LiveVoiceAudioError.failed }
        self.playbackFormat = playFormat

        if !isAttached {
            engine.attach(playerNode)
            engine.attach(timePitch)
            engine.connect(playerNode, to: timePitch, format: playFormat)
            engine.connect(timePitch, to: engine.mainMixerNode, format: playFormat)
            isAttached = true
        }

        let sourceFormat = input.outputFormat(forBus: 0)
        guard let converter = AVAudioConverter(from: sourceFormat, to: targetInputFormat) else {
            throw LiveVoiceAudioError.failed
        }
        let mutedBox = MuteFlag()
        let tapBlock = Self.makeTapBlock(
            converter: converter, sourceFormat: sourceFormat, targetFormat: targetInputFormat,
            mutedFlag: mutedBox, onPCM: onPCM)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: Self.tapBufferSize, format: sourceFormat, block: tapBlock)

        configChange = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { _ in
            MainActor.assumeIsolated { onEnded() }
        }

        engine.prepare()
        try engine.start()
        playerNode.play()
    }

    /// Built outside `@MainActor` so the real-time audio thread never trips Swift 6 actor-isolation checks.
    nonisolated private static func makeTapBlock(
        converter: AVAudioConverter,
        sourceFormat: AVAudioFormat,
        targetFormat: AVAudioFormat,
        mutedFlag: MuteFlag,
        onPCM: @escaping @Sendable (Data, Float) -> Void
    ) -> AVAudioNodeTapBlock {
        { buffer, _ in
            guard buffer.frameLength > 0 else { return }
            let ratio = targetFormat.sampleRate / max(sourceFormat.sampleRate, 1)
            let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
            guard let out = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            converter.convert(to: out, error: &error) { _, status in
                if supplied {
                    status.pointee = .noDataNow
                    return nil
                }
                supplied = true
                status.pointee = .haveData
                return buffer
            }
            guard error == nil, out.frameLength > 0, let int16Ptr = out.int16ChannelData?[0] else { return }
            let byteCount = Int(out.frameLength) * MemoryLayout<Int16>.size
            let data = Data(bytes: int16Ptr, count: byteCount)
            let level = LiveVoiceSession.pcmLevel(data)
            onPCM(data, level)
        }
    }
}

private final class MuteFlag: @unchecked Sendable {}
