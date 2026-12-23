import AVFoundation
import Foundation
import Testing
import Timeline

@testable import AudioPipeline

/// The app's player waits on `Observations` of `AVPlayerItem.status` and `AVPlayer.timeControlStatus`. Those only
/// update once `AVPlayer.isObservationEnabled` is on (before any player exists); without it playback stayed
/// "Loading audio" forever. This checks the whole path on a real derived file: ready, playing, ticking.
@MainActor
@Test(.timeLimit(.minutes(1))) func observedPlayerBecomesReadyPlaysAndTicks() async throws {
    if !AVPlayer.isObservationEnabled { AVPlayer.isObservationEnabled = true }
    let directory = DerivedAudioDirectory(
        url: FileManager.default.temporaryDirectory.appending(path: "player-observation-\(UUID().uuidString)"))
    defer { try? FileManager.default.removeItem(at: directory.url) }
    // Longer than the time limit: a busy main thread can hold the test past a short clip's end, and `.playing` is then
    // never seen.
    let segment = try directory.writePlayback(
        deviceID: "limitless-pendant", pages: 0...1, start: CaptureInstant(millis: 0), millis: 120_000
    ) { range in range.map { Float(sin(Double($0) * 0.1) * 0.2) } }
    let item = AVPlayerItem.precise(url: directory.audioURL(file: segment.file, deviceID: "limitless-pendant"))
    let player = AVPlayer(playerItem: item)
    player.isMuted = true

    for await status in Observations({ item.status }) {
        if status == .readyToPlay { break }
        try #require(status != .failed, "\(String(describing: item.error))")
    }
    player.play()
    for await status in Observations({ player.timeControlStatus }) where status == .playing { break }
    for await time in item.integratedTimeline.periodicTimes(forInterval: CMTime(value: 100, timescale: 1000))
    where time.seconds > 0.2 {
        break
    }
    player.pause()
}

/// VBR Ogg Opus files vary widely in bitrate between silence and speech. Without
/// `AVURLAssetPreferPreciseDurationAndTimingKey`, AVFoundation estimates duration and seek offsets from average
/// bitrate and lands several seconds off. `AVPlayerItem.precise(url:end:)` must report the exact Ogg duration, seek
/// to the exact signal boundary, and stop at `forwardPlaybackEndTime`.
@MainActor
@Test(.timeLimit(.minutes(1))) func precisePlayerItemSeeksVBROggOpusAccuratelyAndStopsAtEnd() async throws {
    if !AVPlayer.isObservationEnabled { AVPlayer.isObservationEnabled = true }
    let url = FileManager.default.temporaryDirectory.appending(path: "vbr-ogg-\(UUID().uuidString).ogg")
    defer { try? FileManager.default.removeItem(at: url) }

    // 15 s of silence (low Opus bitrate) followed by 15 s of dense broadband signal (high Opus bitrate).
    struct SilenceThenSignal: CaptureAudio {
        let splitMillis: Int64
        func pcm(_ interval: Range<CaptureInstant>) async throws -> [Float] {
            let startSample = Int(interval.lowerBound.millis) * PendantAudio.samplesPerMilli
            let count = Int(interval.millis) * PendantAudio.samplesPerMilli
            let splitSample = Int(splitMillis) * PendantAudio.samplesPerMilli
            return (0..<count).map { offset in
                let i = startSample + offset
                guard i >= splitSample else { return 0 }
                // Multi-frequency broadband mix so Opus spends full bitrate after the boundary.
                let t = Double(i) / Double(PendantAudio.sampleRate)
                return Float(
                    0.25 * sin(2 * .pi * 440 * t) + 0.2 * sin(2 * .pi * 1130 * t) + 0.15 * sin(2 * .pi * 2710 * t))
            }
        }
    }

    let map = try #require(TimeMap(segments: [CaptureInstant(millis: 0)..<CaptureInstant(millis: 30_000)]))
    let rendered = try await PreparedAudio.render(map, from: SilenceThenSignal(splitMillis: 15_000), to: url)
    #expect(rendered.durationMillis == 30_000)

    let item = AVPlayerItem.precise(url: url, end: 15.6)
    let duration = try await item.asset.load(.duration).seconds
    #expect(abs(duration - 30.0) < 0.05, "expected exact 30.0 s Ogg duration, got \(duration)")

    // Verify decoded PCM around the 15.0 s silence -> signal boundary via AVAssetReader on the precise asset.
    func rms(at start: Double, for seconds: Double) async throws -> Float {
        let tracks = try await item.asset.loadTracks(withMediaType: .audio)
        guard let track = tracks.first else {
            Issue.record("missing audio track")
            return 0
        }
        let reader = try AVAssetReader(asset: item.asset)
        reader.timeRange = CMTimeRange(
            start: CMTime(seconds: start, preferredTimescale: 48_000),
            duration: CMTime(seconds: seconds, preferredTimescale: 48_000))
        let output = AVAssetReaderTrackOutput(
            track: track,
            outputSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false,
            ])
        let provider = reader.outputProvider(for: output)
        try reader.start()
        var sumSq: Double = 0
        var count = 0
        while let buffer = try await provider.next() {
            buffer.withUnsafeSampleBuffer { sb in
                guard let block = CMSampleBufferGetDataBuffer(sb) else { return }
                var length = 0
                var pointer: UnsafeMutablePointer<Int8>?
                CMBlockBufferGetDataPointer(
                    block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &pointer)
                guard let pointer else { return }
                let floats = UnsafeBufferPointer(
                    start: UnsafeRawPointer(pointer).assumingMemoryBound(to: Float.self),
                    count: length / MemoryLayout<Float>.size)
                for s in floats { sumSq += Double(s * s) }
                count += floats.count
            }
        }
        return count > 0 ? Float(sqrt(sumSq / Double(count))) : 0
    }

    let beforeBoundary = try await rms(at: 14.2, for: 0.5)
    let afterBoundary = try await rms(at: 15.1, for: 0.5)
    #expect(beforeBoundary < 0.01, "14.2..14.7 s should still be silence, got RMS \(beforeBoundary)")
    #expect(afterBoundary > 0.1, "15.1..15.6 s should be the signal, got RMS \(afterBoundary)")

    // Verify AVPlayer stops at forwardPlaybackEndTime (15.6 s) and posts didPlayToEndTimeNotification.
    let player = AVPlayer(playerItem: item)
    player.isMuted = true
    var ended = false
    let endedTask = Task {
        for await _ in NotificationCenter.default.notifications(
            named: AVPlayerItem.didPlayToEndTimeNotification, object: item)
        {
            ended = true
            break
        }
    }
    await player.seek(to: CMTime(seconds: 15.0, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    player.play()
    await endedTask.value
    #expect(ended)
    #expect(abs(player.currentTime().seconds - 15.6) < 0.15)
    player.pause()
}
