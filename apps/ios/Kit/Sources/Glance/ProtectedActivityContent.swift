import Compression
import CryptoKit
import Foundation

/// A separate local key lets ActivityKit persist app-initiated starts and edits without accepting clear remote state.
struct ActivityPacket: Codable, Hashable, Sendable {
    let v: Int
    let generation: Int64
    let event: String
    let sequence: Int64
    let box: String

    private var aad: Data { Data("\(v)|\(generation)|\(event)|\(sequence)".utf8) }

    static func local(_ state: LifeActivityState, keys: ActivityKeys) throws -> Self {
        let binding = try keys.binding(owner: "phone", enabled: true, account: "local")
        guard let key = binding.key else { throw ActivityFailure.unavailable }
        let json = try JSONEncoder().encode(state)
        guard json.count <= 65_536 else { throw ActivityFailure.invalid }
        var compressed = [UInt8](repeating: 0, count: 4096)
        let count = json.withUnsafeBytes { source in
            compressed.withUnsafeMutableBufferPointer { destination -> Int in
                guard let src = source.bindMemory(to: UInt8.self).baseAddress, let dst = destination.baseAddress else {
                    return 0
                }
                return compression_encode_buffer(dst, destination.count, src, source.count, nil, COMPRESSION_ZLIB)
            }
        }
        guard count > 0 else { throw ActivityFailure.invalid }
        let clear = Data(compressed.prefix(count))
        let header = Self(v: 2, generation: binding.generation, event: "local", sequence: 0, box: "")
        guard let bytes = try AES.GCM.seal(clear, using: SymmetricKey(data: key), authenticating: header.aad).combined
        else { throw ActivityFailure.invalid }
        let packet = Self(
            v: 2, generation: binding.generation, event: "local", sequence: 0, box: bytes.base64EncodedString())
        guard try JSONEncoder().encode(packet).count <= 4096 else { throw ActivityFailure.invalid }
        return packet
    }

    func open(keys: ActivityKeys, now: Date) throws -> LifeActivityState {
        let local = event == "local"
        guard v == 2, generation > 0, box.utf8.count <= 4096,
            local ? sequence == 0 : ["start", "update", "end"].contains(event),
            let bytes = Data(base64Encoded: box)
        else { throw ActivityFailure.invalid }
        var result: LifeActivityState?
        try keys.transaction(local ? "local" : "remote") { held in
            guard held?.generation == generation, let key = held?.key, key.count == 32 else {
                throw ActivityFailure.unavailable
            }
            let clear = try AES.GCM.open(
                AES.GCM.SealedBox(combined: bytes), using: SymmetricKey(data: key), authenticating: aad)
            let json = try Self.inflate(clear)
            let state = try JSONDecoder().decode(LifeActivityState.self, from: json)
            if !local {
                // A fresh seal may use a different nonce, compression level or object key order.
                let canonical = JSONEncoder()
                canonical.outputFormatting = .sortedKeys
                let digest = Data(SHA256.hash(data: try canonical.encode(state)))
                try held?.accept(self, state: state, digest: digest, now: now)
            }
            result = state
        }
        guard let result else { throw ActivityFailure.invalid }
        return result
    }

    private static func inflate(_ clear: Data) throws -> Data {
        var output = [UInt8](repeating: 0, count: 65_537)
        let count = try clear.withUnsafeBytes { source in
            try output.withUnsafeMutableBufferPointer { destination -> Int in
                guard let src = source.bindMemory(to: UInt8.self).baseAddress, let dst = destination.baseAddress else {
                    throw ActivityFailure.invalid
                }
                var stream = compression_stream(
                    dst_ptr: dst, dst_size: destination.count, src_ptr: src, src_size: source.count, state: nil)
                guard
                    compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB)
                        == COMPRESSION_STATUS_OK
                else { throw ActivityFailure.invalid }
                defer { compression_stream_destroy(&stream) }
                stream.src_ptr = src
                stream.src_size = source.count
                stream.dst_ptr = dst
                stream.dst_size = destination.count
                guard
                    compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                        == COMPRESSION_STATUS_END,
                    stream.src_size == 0, stream.dst_size > 0
                else { throw ActivityFailure.invalid }
                return destination.count - stream.dst_size
            }
        }
        return Data(output.prefix(count))
    }
}

public protocol ActivityKeyDirectory {
    static var container: URL? { get }
}

/// ActivityKit always encodes a sealed packet. Both readers use the same authenticated state and presentation.
public struct ProtectedActivityContent<Directory: ActivityKeyDirectory>: Codable, Hashable, Sendable {
    public let value: LifeActivityState
    private let received: ActivityPacket?

    public init(local: LifeActivityState) {
        value = local
        received = nil
    }

    public init(from decoder: any Decoder) throws {
        let packet = try ActivityPacket(from: decoder)
        value = try packet.open(keys: .device(directory: Directory.container), now: .now)
        received = packet
    }

    public func encode(to encoder: any Encoder) throws {
        let packet = try received ?? ActivityPacket.local(value, keys: .device(directory: Directory.container))
        try packet.encode(to: encoder)
    }
}
