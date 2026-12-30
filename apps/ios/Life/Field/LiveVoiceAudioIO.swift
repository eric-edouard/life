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
    private var rebuildTask: Task<Void, Never>?
    private var isRunning = false
    private var isStopped = false
    private var leaseEnded = false
    private var isCaptureStopped = false
    private var isRebuilding = false
    private var playbackFormat: AVAudioFormat?
    private var targetInputFormat: AVAudioFormat?
    private var isAttached = false
    private var onPCM: (@Sendable (Data, Float) -> Void)?
    private var onEnded: (@MainActor () -> Void)?

    func start(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) async throws {
        isStopped = false
        leaseEnded = false
        isCaptureStopped = false
        self.onPCM = onPCM
        self.onEnded = onEnded

        guard await AVAudioApplication.requestRecordPermission() else {
            throw LiveVoiceAudioError.permissionDenied
        }
        guard !isStopped, !Task.isCancelled else {
            throw LiveVoiceAudioError.endedBySystem
        }

        let lease: AudioSessionOwner.Lease
        do {
            lease = try await AudioSessionOwner.shared.takeAsync(.conversation) { [weak self] in
                self?.leaseEnded = true
                onEnded()
            }
        } catch {
            throw LiveVoiceAudioError.failed
        }

        if isStopped || leaseEnded || Task.isCancelled {
            await AudioSessionOwner.shared.releaseAsync(lease)
            throw LiveVoiceAudioError.endedBySystem
        }
        self.lease = lease

        do {
            try setupAndStartEngine(onPCM: onPCM)
            if isStopped || leaseEnded || Task.isCancelled {
                await stop()
                throw LiveVoiceAudioError.endedBySystem
            }
            isRunning = true
        } catch let error as LiveVoiceAudioError {
            await stop()
            throw error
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
        isCaptureStopped = true
        engine.inputNode.removeTap(onBus: 0)
    }

    func stop() async {
        isStopped = true
        isRunning = false
        rebuildTask?.cancel()
        rebuildTask = nil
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
        onPCM = nil
        onEnded = nil
    }

    private func setupAndStartEngine(
        onPCM: @escaping @Sendable (Data, Float) -> Void
    ) throws {
        let input = engine.inputNode
        if !input.isVoiceProcessingEnabled {
            try input.setVoiceProcessingEnabled(true)
        }

        guard
            let playFormat = AVAudioFormat(
                commonFormat: .pcmFormatFloat32, sampleRate: Self.outputRate, channels: 1, interleaved: false),
            let targetFormat = AVAudioFormat(
                commonFormat: .pcmFormatInt16, sampleRate: Self.inputRate, channels: 1, interleaved: true)
        else { throw LiveVoiceAudioError.failed }
        self.playbackFormat = playFormat
        self.targetInputFormat = targetFormat

        connectPlaybackGraph(playFormat: playFormat)
        try installCaptureTap(on: input, targetFormat: targetFormat, onPCM: onPCM)

        if configChange == nil {
            configChange = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.scheduleConfigRebuild() }
            }
        }

        engine.prepare()
        try engine.start()
        playerNode.play()
    }

    private func connectPlaybackGraph(playFormat: AVAudioFormat) {
        if !isAttached {
            engine.attach(playerNode)
            engine.attach(timePitch)
            isAttached = true
        }
        engine.connect(playerNode, to: timePitch, format: playFormat)
        engine.connect(timePitch, to: engine.mainMixerNode, format: playFormat)
    }

    private func installCaptureTap(
        on input: AVAudioInputNode,
        targetFormat: AVAudioFormat,
        onPCM: @escaping @Sendable (Data, Float) -> Void
    ) throws {
        let sourceFormat = input.outputFormat(forBus: 0)
        guard sourceFormat.sampleRate > 0, sourceFormat.channelCount > 0,
            let converter = AVAudioConverter(from: sourceFormat, to: targetFormat)
        else {
            throw LiveVoiceAudioError.failed
        }
        if sourceFormat.channelCount > 1 {
            converter.channelMap = [0]
        }
        let tapBlock = Self.makeTapBlock(
            converter: converter, sourceFormat: sourceFormat, targetFormat: targetFormat, onPCM: onPCM)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: Self.tapBufferSize, format: sourceFormat, block: tapBlock)
    }

    /// Coalesces rapid `.AVAudioEngineConfigurationChange` bursts (e.g. AirPods HFP switch) and rebuilds the graph.
    private func scheduleConfigRebuild() {
        guard isRunning, !isStopped, !leaseEnded, !isRebuilding else { return }
        rebuildTask?.cancel()
        rebuildTask = Task { @MainActor [weak self] in
            await Task.yield()
            guard !Task.isCancelled else { return }
            self?.rebuildAfterConfigChange()
        }
    }

    private func rebuildAfterConfigChange() {
        guard isRunning, !isStopped, !leaseEnded, !isRebuilding, let playFormat = playbackFormat else { return }
        isRebuilding = true
        defer { isRebuilding = false }
        do {
            // Stop player (so scheduled completions drain) and stop the engine before reconfiguring voice processing
            // and the graph so enabling voice processing never re-triggers a config-change loop.
            playerNode.stop()
            let input = engine.inputNode
            input.removeTap(onBus: 0)
            engine.stop()
            if !isCaptureStopped, !input.isVoiceProcessingEnabled {
                try input.setVoiceProcessingEnabled(true)
            }
            connectPlaybackGraph(playFormat: playFormat)
            if !isCaptureStopped, let targetFormat = targetInputFormat, let onPCM {
                try installCaptureTap(on: input, targetFormat: targetFormat, onPCM: onPCM)
            }
            engine.prepare()
            try engine.start()
            playerNode.play()
        } catch {
            let end = onEnded
            end?()
        }
    }

    /// Built outside `@MainActor` so the real-time audio thread never trips Swift 6 actor-isolation checks.
    nonisolated private static func makeTapBlock(
        converter: AVAudioConverter,
        sourceFormat: AVAudioFormat,
        targetFormat: AVAudioFormat,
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
