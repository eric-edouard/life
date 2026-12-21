import Foundation

/// The owner's words from this phone's microphone while dictating, encoded as they come in memory: 16 kHz mono PCM in,
/// either Ogg Opus (for the paired host / remote pipeline, through the same encoder and muxer as an upload) or 16 kHz
/// mono little-endian Int16 PCM (for on-device Apple Speech). When `journalURL` is provided, raw 16 kHz mono Int16 PCM
/// is also appended progressively to disk so audio is never lost on crash or transcription failure.
public final class DictationRecording {
    public enum Encoding: Sendable, Equatable {
        case oggOpus
        case pcm16kMono
    }

    /// A dictation stops taking sound before this: the server takes at most 10 minutes of audio.
    public static let capMillis: Int64 = 600_000

    private let capMillis: Int64
    private let ogg: (encoder: OpusPacketEncoder, writer: OggOpusWriter)?
    // Already encoded audio only. A preview never flushes the live encoder or advances the final file.
    private var allPackets: [Data] = []
    private var pcmData: Data
    private var journal: FileHandle?
    private var samples: Int = 0
    /// What was heard since the stream last took a level, and that level.
    private var heard: (squares: Float, count: Int) = (0, 0)
    private var level: Float = 0

    /// How long it holds, in ms.
    public var millis: Int64 { Int64(samples / PendantAudio.samplesPerMilli) }

    /// Creates a new recording with the default maximum duration cap.
    public convenience init(encoding: Encoding = .oggOpus, journalURL: URL? = nil) throws {
        try self.init(encoding: encoding, capMillis: Self.capMillis, journalURL: journalURL)
    }

    internal init(encoding: Encoding, capMillis: Int64, journalURL: URL? = nil) throws {
        self.capMillis = capMillis
        switch encoding {
        case .oggOpus:
            let encoder: OpusPacketEncoder = try OpusPacketEncoder(bitRate: PreparedAudio.bitRate)
            let writer: OggOpusWriter = try OggOpusWriter(url: nil, preSkip: encoder.leadingSamples)
            ogg = (encoder: encoder, writer: writer)
            pcmData = Data()
        case .pcm16kMono:
            ogg = nil
            pcmData = Data()
        }
        if let journalURL {
            let fileManager = FileManager()
            if !fileManager.fileExists(atPath: journalURL.path) {
                fileManager.createFile(atPath: journalURL.path, contents: nil)
            }
            let handle = try FileHandle(forWritingTo: journalURL)
            try handle.seekToEnd()
            journal = handle
        }
    }

    deinit {
        if let journal {
            do { try journal.close() } catch { /* ignore close error in deinit */  }
        }
    }

    /// Takes 16 kHz mono samples; past the cap they're left out.
    public func append(_ new: [Float]) throws {
        let room: Int = Int(capMillis) * PendantAudio.samplesPerMilli - samples
        let taken: [Float] = Array(new.prefix(max(0, room)))
        guard !taken.isEmpty else { return }
        if let journal {
            let chunk: Data = Self.pcmBytes(from: taken)
            try journal.write(contentsOf: chunk)
        }
        if let ogg {
            let packets: [Data] = try ogg.encoder.encode(taken)
            try ogg.writer.append(packets)
            allPackets.append(contentsOf: packets)
        } else {
            pcmData.append(Self.pcmBytes(from: taken))
        }
        // Counted only once encoded.
        samples += taken.count
        heard = (heard.squares + taken.reduce(0) { $0 + $1 * $1 }, heard.count + taken.count)
    }

    /// The loudness of everything appended since the last take, 0 to 1 (root mean square), so each of the field's
    /// bars is its whole moment, not only the buffer that came last; the last level again when nothing came since.
    public func takeLevel() -> Float {
        if heard.count > 0 { (level, heard) = ((heard.squares / Float(heard.count)).squareRoot(), (0, 0)) }
        return level
    }

    /// Full accumulated recording so far in this run's format (never truncates earlier words during local streaming).
    /// Only complete Opus packets enter a preview.
    public func previewAudio() throws -> Data? {
        guard let ogg else {
            return pcmData.isEmpty ? nil : pcmData
        }
        return try Self.muxPackets(allPackets, preSkip: ogg.encoder.leadingSamples)
    }

    /// The whole stream, trimmed to the samples taken.
    public func finish() throws -> Data {
        if let journal {
            do { try journal.synchronize() } catch { /* ignore sync error */  }
            do { try journal.close() } catch { /* ignore close error */  }
            self.journal = nil
        }
        if let ogg {
            try ogg.writer.append(ogg.encoder.encode(nil))
            _ = try ogg.writer.finish(totalSamples: samples)
            return ogg.writer.data
        }
        return pcmData
    }

    /// Encodes a recovered 16 kHz mono Int16 little-endian PCM recording into Ogg Opus on demand.
    public static func encodeOggOpus(pcm16kMono: Data) throws -> Data {
        let count = pcm16kMono.count / MemoryLayout<Int16>.size
        guard count > 0 else { return Data() }
        var floats = [Float](repeating: 0, count: count)
        pcm16kMono.withUnsafeBytes { raw in
            guard let base = raw.bindMemory(to: Int16.self).baseAddress else { return }
            let scale = 1.0 / Float(Int16.max)
            for i in 0..<count {
                floats[i] = Float(Int16(littleEndian: base[i])) * scale
            }
        }
        let rec = try DictationRecording(encoding: .oggOpus)
        try rec.append(floats)
        return try rec.finish()
    }

    private static func pcmBytes(from samples: [Float]) -> Data {
        var data = Data(count: samples.count * MemoryLayout<Int16>.size)
        data.withUnsafeMutableBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: Int16.self) else { return }
            for (index, sample) in samples.enumerated() {
                let clamped: Float = max(-1, min(1, sample))
                base[index] = Int16((clamped * Float(Int16.max)).rounded()).littleEndian
            }
        }
        return data
    }

    /// The pendant's own Opus packets (16 kHz mono, 20 ms each) as one Ogg Opus stream, unencoded again; nil for none.
    public static func oggOpus(pendantPackets packets: [Data]) throws -> Data? {
        try muxPackets(packets, preSkip: 0)
    }

    private static func muxPackets(_ packets: [Data], preSkip: Int) throws -> Data? {
        let count = packets.count * PendantAudio.samplesPerPacket - preSkip
        guard count > 0 else { return nil }
        let copy = try OggOpusWriter(url: nil, preSkip: preSkip)
        try copy.append(packets)
        _ = try copy.finish(totalSamples: count)
        return copy.data
    }
}
