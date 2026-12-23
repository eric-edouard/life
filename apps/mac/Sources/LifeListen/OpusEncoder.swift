import AVFAudio
import CoreAudioTypes
import Foundation
import ListenRules
import os

/// The call's track as Opus: 16 kHz mono, one 20 ms packet at a time (as `OpusPacketEncoder` in the phone's
/// AudioPipeline, which needs a later macOS than the app does).
final class OpusEncoder {
    /// Clear for two voices at once and what plays behind them: about 11 MB an hour.
    private static let bitRate = 24_000

    enum Failure: Error { case unavailable, failed(String) }

    private let converter: AVAudioConverter
    private let pcm: AVAudioFormat
    private let opus: AVAudioFormat

    init() throws {
        var packet = AudioStreamBasicDescription(
            mSampleRate: Double(CallMixer.sampleRate), mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
            mFramesPerPacket: UInt32(CallMixer.packetSamples), mBytesPerFrame: 0, mChannelsPerFrame: 1,
            mBitsPerChannel: 0, mReserved: 0)
        guard
            let pcm = AVAudioFormat(
                commonFormat: .pcmFormatFloat32, sampleRate: Double(CallMixer.sampleRate), channels: 1,
                interleaved: false),
            let opus = AVAudioFormat(streamDescription: &packet), let converter = AVAudioConverter(from: pcm, to: opus)
        else { throw Failure.unavailable }
        converter.bitRate = Self.bitRate
        self.converter = converter
        self.pcm = pcm
        self.opus = opus
    }

    /// The packets `samples` completes; nil ends the track and gives what is left.
    func encode(_ samples: [Float]?) throws -> [Data] {
        // Read once, inside `convert`, on this thread: the lock only says so to the compiler.
        let input = OSAllocatedUnfairLock<AVAudioBuffer?>(uncheckedState: try samples.map(buffer))
        let isEnding = samples == nil
        var packets: [Data] = []
        while true {
            let output = AVAudioCompressedBuffer(
                format: opus, packetCapacity: 64, maximumPacketSize: converter.maximumOutputPacketSize)
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, status in
                let next = input.withLockUnchecked { waiting in
                    defer { waiting = nil }
                    return waiting
                }
                status.pointee = next != nil ? .haveData : isEnding ? .endOfStream : .noDataNow
                return next
            }
            for index in 0..<Int(output.packetCount) {
                guard let packet = output.packetDescriptions?[index] else { break }
                packets.append(Data(bytes: output.data + Int(packet.mStartOffset), count: Int(packet.mDataByteSize)))
            }
            switch status {
            case .haveData: continue
            case .error: throw Failure.failed(error?.localizedDescription ?? "unknown")
            default: return packets
            }
        }
    }

    private func buffer(_ samples: [Float]) throws -> AVAudioBuffer {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: AVAudioFrameCount(max(samples.count, 1))),
            let channel = buffer.floatChannelData?[0]
        else { throw Failure.unavailable }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { source in
            if let base = source.baseAddress { channel.update(from: base, count: samples.count) }
        }
        return buffer
    }
}
