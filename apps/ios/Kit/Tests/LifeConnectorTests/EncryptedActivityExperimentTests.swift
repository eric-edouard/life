import Compression
import CryptoKit
import Foundation
import Glance
import Testing

/// Offline interoperability only. The key and nonce belong to one public test vector.
struct EncryptedActivityExperimentTests {
    @Test func typedAnswerReachesPresentation() throws {
        let url = LifeActivityPushContractTests.fixture.deletingLastPathComponent()
            .appending(path: "activity-test-vector.txt")
        let bytes = try #require(
            Data(
                base64Encoded: String(contentsOf: url, encoding: .utf8)
                    .trimmingCharacters(in: .whitespacesAndNewlines)))
        let box = try AES.GCM.SealedBox(combined: bytes)
        let key = SymmetricKey(data: Data(repeating: 2, count: 32))
        let clear = try AES.GCM.open(box, using: key, authenticating: Data("1|7|end|3".utf8))
        let state = try JSONDecoder().decode(LifeActivityState.self, from: clear)
        #expect(state.id == UUID(uuidString: "0B8F6A52-5D0E-4C1A-9E1F-1C3A2B4D5E6F"))
        #expect(LifeActivityPresentation(state).answer == "Booked for Friday.")
        #expect(throws: (any Error).self) {
            try AES.GCM.open(box, using: key, authenticating: Data("1|7|start|3".utf8))
        }
    }

    private enum Invalid: Error { case payload }

    private func decode(_ encoded: String) throws -> LifeActivityState {
        guard encoded.utf8.count <= 4096, let bytes = Data(base64Encoded: encoded) else { throw Invalid.payload }
        let clear = try AES.GCM.open(
            AES.GCM.SealedBox(combined: bytes), using: SymmetricKey(data: Data(repeating: 2, count: 32)),
            authenticating: Data("2|7|end|3".utf8))
        var output = [UInt8](repeating: 0, count: 4097)
        let count = try clear.withUnsafeBytes { source in
            try output.withUnsafeMutableBufferPointer { destination -> Int in
                guard let src = source.bindMemory(to: UInt8.self).baseAddress, let dst = destination.baseAddress else {
                    throw Invalid.payload
                }
                var stream = compression_stream(
                    dst_ptr: dst, dst_size: destination.count, src_ptr: src, src_size: source.count, state: nil)
                guard
                    compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB)
                        == COMPRESSION_STATUS_OK
                else { throw Invalid.payload }
                defer { compression_stream_destroy(&stream) }
                stream.src_ptr = src
                stream.src_size = source.count
                stream.dst_ptr = dst
                stream.dst_size = destination.count
                guard
                    compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                        == COMPRESSION_STATUS_END,
                    stream.src_size == 0, stream.dst_size > 0
                else { throw Invalid.payload }
                return destination.count - stream.dst_size
            }
        }
        return try JSONDecoder().decode(LifeActivityState.self, from: Data(output.prefix(count)))
    }

    @Test func compressedAnswerMatchesExistingPresentation() throws {
        let url = LifeActivityPushContractTests.fixture.deletingLastPathComponent()
            .appending(path: "activity-deflate-vectors.json")
        let vectors = try JSONDecoder().decode([String].self, from: Data(contentsOf: url))
        let encoded = try #require(vectors.first)
        let state = try decode(encoded)
        let expected = try LifeActivityPushContractTests().pushed("liveActivity.typed")
        #expect(state == expected)
        #expect(LifeActivityPresentation(state) == LifeActivityPresentation(expected))
        let atLimit = try decode(vectors[1])
        #expect(atLimit == expected)
        for bad in Array(vectors.dropFirst(2)) + [
            String(repeating: "A", count: 4100), "AABB" + String(encoded.dropFirst(4)),
        ] {
            #expect(throws: (any Error).self) { try decode(bad) }
        }
    }
}
